import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { leadership } from '../instances/leadership.js';
import { instanceRegistry } from '../instances/registry.js';
import { log } from '../log.js';
import { seedWorksessionDeps } from '../previews/deps.js';
import { projectService } from '../projects/service.js';
import type { Project } from '../projects/types.js';
import { workspacePath } from '../projects/workspace.js';
import { LOCAL_CHECK_FILE, parseLocalCheckConfig, type LocalCheckConfig, type LocalCheckResult } from '../pullRequests/localCheck.js';
import { runner } from '../runners/index.js';
import { worksessionsRoot } from '../worksessions/service.js';
import { attestedCheckRepository, type AttestedCheck, type CheckTrigger, type EnqueueResult } from './attestedCheckRepository.js';

/**
 * Contrôles des tâches (livraison autonome lot 1, tâche 31c8dc14 ; objet suivi depuis la tâche 3ca788ed) : Skipper lance
 * lui-même le contrôle déclaré par le dépôt sur un commit exact, dans un dossier propre extrait à ce commit (git worktree
 * détaché sous `<slug>.worktrees/.skipper-checks/`, dépendances liées depuis l'instantané le plus proche), dans
 * l'environnement Docker du projet. Chaque exécution est une ligne d'attested_checks (historique, rattachée à la tâche
 * et à la PR), passée par une file d'attente : un contrôle à la fois par projet (les commandes partagent souvent une base
 * de test), lancés par l'instance meneuse.
 *
 * Déclencheurs : chaque commit poussé sur la branche d'une PR ouverte d'une tâche (`scanPushes`), la politique de
 * livraison, l'outil `tasks.check_run` d'une session, le bouton « Relancer » d'une personne, `pr_open` (son propre contrôle
 * compte quand le dossier est propre) et la mise en production d'un commit sans CI (`ensure`).
 *
 * La commande vient de `.skipper/ci.json` **de la branche de base** (origin/<base>), jamais de la branche contrôlée : une
 * PR ne peut pas affaiblir son propre contrôle.
 */

const execFileAsync = promisify(execFile);
/** Fin de la sortie gardée : échec (on y cherche la cause) et réussite (trace). */
const FAILED_LOG_CHARS = 20_000;
const PASSED_LOG_CHARS = 3_000;
/** Dossier des extractions, caché (les dossiers en « . » ne sont pas des work sessions). */
const CHECKS_DIR = '.skipper-checks';
/** Contrôles simultanés sur une instance (projets différents : un seul par projet). */
const MAX_PARALLEL = 3;
const PUMP_MS = 10_000;
const SCAN_MS = 60_000;
/** Un contrôle « en cours » au-delà de ce délai est réputé interrompu. */
const STALE_MINUTES = 90;

/** Contrôles qui tournent sur cette instance (identifiant → projet). */
const running = new Map<string, string>();
type Listener = (check: AttestedCheck) => Promise<void> | void;
const listeners = new Map<string, Listener>();
let pumpTimer: NodeJS.Timeout | null = null;
let scanTimer: NodeJS.Timeout | null = null;
let pumping = false;
let scanning = false;

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

const tail = (text: string, max: number) => (text.length > max ? `…${text.slice(-max)}` : text);

/** Lit `.skipper/ci.json` à une révision ; null si le fichier n'y est pas. Lève Error si son contenu est invalide. */
export async function checkConfigAt(repoDir: string, rev: string): Promise<LocalCheckConfig | null> {
  let text: string;
  try {
    text = await git(['show', `${rev}:${LOCAL_CHECK_FILE}`], repoDir);
  } catch {
    return null;
  }
  return parseLocalCheckConfig(text);
}

/** Libellé court d'un déclencheur (messages, outils). */
export const TRIGGER_LABELS: Record<CheckTrigger, string> = {
  push: 'commit poussé',
  policy: 'politique de livraison',
  agent: "demandé par l'agent",
  manual: 'relancé par une personne',
  pr_open: 'contrôle de pr_open',
  deploy: 'mise en production',
};

export const STATUS_LABELS: Record<AttestedCheck['status'], string> = {
  queued: 'en file',
  running: 'en cours',
  passed: 'vert',
  failed: 'rouge',
  error: "n'a pas pu s'exécuter",
  cancelled: 'annulé',
};

export interface EnqueueCheckInput {
  sha: string;
  branch: string | null;
  baseBranch: string;
  taskId: string | null;
  pullRequestId: string | null;
  worksessionId: string | null;
  trigger: CheckTrigger;
  requestedByUserId?: string | null;
  requestedBySessionId?: string | null;
  force?: boolean;
  /** Configuration déjà lue sur la base (évite une seconde lecture). */
  config?: LocalCheckConfig;
}

export const attestedChecks = {
  find: (projectId: string, sha: string) => attestedCheckRepository.find(projectId, sha),
  get: (id: string) => attestedCheckRepository.findById(id),
  latestForPullRequest: (pullRequestId: string) => attestedCheckRepository.latestForPullRequest(pullRequestId),
  listForTask: (taskId: string, limit?: number) => attestedCheckRepository.listForTask(taskId, limit),
  queuePosition: (check: AttestedCheck) => attestedCheckRepository.queuePosition(check),
  failedCount: (pullRequestId: string) => attestedCheckRepository.failedCount(pullRequestId),
  attachToPullRequest: (projectId: string, sha: string, pullRequestId: string, taskId?: string | null) => attestedCheckRepository.attachToPullRequest(projectId, sha, pullRequestId, taskId ?? null),

  /** Écoute la fin de chaque contrôle (vert, rouge ou en erreur) : politique de livraison, retour aux sessions. */
  onFinished(name: string, listener: Listener): void {
    listeners.set(name, listener);
  },

  /**
   * Commande du contrôle déclarée par la branche de base (`origin/<base>`, à défaut `<base>`), lue depuis un dossier du
   * dépôt. Null : le dépôt n'en déclare pas (pas de contrôle). Lève Error : fichier invalide.
   */
  async configFor(repoDir: string, baseBranch: string): Promise<LocalCheckConfig | null> {
    const base = baseBranch.replace(/^origin\//, '');
    const remote = await checkConfigAt(repoDir, `origin/${base}`);
    return remote ?? (await checkConfigAt(repoDir, base));
  },

  /**
   * Met en file le contrôle d'un commit. Renvoie null si le dépôt ne déclare pas de contrôle sur la base ; sinon le
   * contrôle actif du commit, son dernier résultat (sauf `force`), ou la nouvelle exécution en file.
   */
  async enqueue(project: Project, input: EnqueueCheckInput): Promise<EnqueueResult | null> {
    const config = input.config ?? (await this.configFor(workspacePath(project), input.baseBranch));
    if (!config) return null;
    const result = await attestedCheckRepository.enqueue({
      projectId: project.id,
      sha: input.sha,
      branch: input.branch,
      taskId: input.taskId,
      pullRequestId: input.pullRequestId,
      worksessionId: input.worksessionId,
      trigger: input.trigger,
      command: config.command,
      timeoutSeconds: config.timeoutSeconds,
      requestedByUserId: input.requestedByUserId,
      requestedBySessionId: input.requestedBySessionId,
      force: input.force,
    });
    if (result.created) {
      log.info(`[checks] contrôle de ${input.sha.slice(0, 7)} en file (${project.name}, ${TRIGGER_LABELS[input.trigger]})`);
      // Seule l'instance meneuse lance les contrôles ; les autres laissent son prochain passage le prendre.
      if (leadership.isLeader) void this.pump();
    }
    return result;
  },

  /** Annule un contrôle en file. */
  cancel: (id: string, userId: string | null) => attestedCheckRepository.cancel(id, userId),

  /** Lance les contrôles en file, un par projet, jusqu'à MAX_PARALLEL sur cette instance. */
  async pump(): Promise<void> {
    if (pumping || instanceRegistry.draining) return;
    pumping = true;
    try {
      while (running.size < MAX_PARALLEL) {
        const check = await attestedCheckRepository.claimNext(instanceRegistry.id, [...new Set(running.values())]);
        if (!check) break;
        running.set(check.id, check.projectId);
        void this.runClaimed(check).finally(() => {
          running.delete(check.id);
          void this.pump();
        });
      }
    } catch (err) {
      log.warn('[checks] file des contrôles', err);
    } finally {
      pumping = false;
    }
  },

  /** Exécute un contrôle réservé puis prévient les écouteurs. */
  async runClaimed(check: AttestedCheck): Promise<AttestedCheck | null> {
    let done: AttestedCheck | null = null;
    try {
      const project = await projectService.get(check.projectId);
      done = await this.execute(project, check);
    } catch (err) {
      log.warn(`[checks] contrôle ${check.sha.slice(0, 7)} non exécuté`, err);
      done = await attestedCheckRepository.finish(check.id, { status: 'error', error: (err as Error).message.slice(0, 2000) }).catch(() => null);
    }
    if (done) await notify(done);
    return done;
  },

  /** Extrait le commit, lance la commande, range le résultat, nettoie. Ne lève pas : une panne devient `error`. */
  async execute(project: Project, check: AttestedCheck): Promise<AttestedCheck | null> {
    const repoDir = workspacePath(project);
    const root = worksessionsRoot(project);
    const dir = path.join(root, CHECKS_DIR, `${check.sha.slice(0, 12)}-${check.attempts}`);
    const command = check.command ?? '';
    const timeoutSeconds = check.timeoutSeconds ?? 600;
    const started = Date.now();
    let added = false;
    try {
      if (!command) throw new Error('commande du contrôle inconnue');
      await mkdir(path.dirname(dir), { recursive: true });
      await rm(dir, { recursive: true, force: true });
      await git(['worktree', 'add', '--detach', dir, check.sha], repoDir);
      added = true;
      await seedWorksessionDeps(root, dir);
      await runner.ensureReady(project);
      log.info(`[checks] contrôle de ${check.sha.slice(0, 7)} (${project.name}) : ${command}`);
      const { stdout, code } = await runner.exec(project, ['sh', '-c', command], { cwd: dir, timeoutSeconds, output: true });
      const seconds = Math.round((Date.now() - started) / 1000);
      const status = code === 0 ? 'passed' : 'failed';
      log.info(`[checks] contrôle de ${check.sha.slice(0, 7)} (${project.name}) : ${status} en ${seconds} s`);
      const timedOut = code === 124 ? `\n(délai de ${timeoutSeconds} s dépassé)` : '';
      return await attestedCheckRepository.finish(check.id, { status, seconds, exitCode: code, log: status === 'failed' ? `${tail(stdout, FAILED_LOG_CHARS)}${timedOut}` : tail(stdout, PASSED_LOG_CHARS) });
    } catch (err) {
      const message = (err as Error).message.slice(0, 2000);
      log.warn(`[checks] contrôle de ${check.sha.slice(0, 7)} (${project.name}) non exécuté : ${message}`);
      return await attestedCheckRepository.finish(check.id, { status: 'error', seconds: Math.round((Date.now() - started) / 1000), error: message }).catch(() => null);
    } finally {
      if (added) await git(['worktree', 'remove', '--force', dir], repoDir).catch(() => undefined);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      await git(['worktree', 'prune'], repoDir).catch(() => undefined);
    }
  },

  /**
   * Résultat du contrôle de `pr_open` : il compte comme contrôle du commit quand Skipper l'a lancé dans un dossier sans
   * aucune modification (rien d'autre que le commit), avec la commande de la branche de base.
   */
  async recordPrOpenResult(project: Project, input: { repoDir: string; baseBranch: string; branch: string | null; taskId?: string | null; worksessionId?: string | null; sessionId?: string | null; result: LocalCheckResult }): Promise<void> {
    const r = input.result;
    if (r.status !== 'passed' && r.status !== 'failed') return;
    try {
      const dirty = (await git(['status', '--porcelain'], input.repoDir)).trim();
      if (dirty) return;
      const sha = (await git(['rev-parse', 'HEAD'], input.repoDir)).trim();
      const base = await this.configFor(input.repoDir, input.baseBranch).catch(() => null);
      if (!sha || !base || base.command !== r.command) return;
      await attestedCheckRepository.recordFromPrOpen({
        projectId: project.id,
        sha,
        branch: input.branch,
        taskId: input.taskId ?? null,
        worksessionId: input.worksessionId ?? null,
        sessionId: input.sessionId ?? null,
        command: r.command,
        passed: r.status === 'passed',
        seconds: r.seconds,
        log: r.status === 'failed' ? tail(r.log, FAILED_LOG_CHARS) : null,
      });
    } catch (err) {
      log.warn(`[checks] contrôle de pr_open non enregistré (${project.name})`, err);
    }
  },

  /**
   * Résultat du contrôle de `sha`, lancé ici et attendu s'il n'existe pas (déploiement d'un commit sans CI sur la forge) :
   * un résultat déjà rangé est repris tel quel ; un contrôle en file ou en cours est attendu jusqu'à `maxWaitMs`.
   */
  async ensure(project: Project, input: { repoDir: string; sha: string; branch: string | null; config: LocalCheckConfig }, opts: { pollMs?: number; maxWaitMs?: number } = {}): Promise<AttestedCheck | null> {
    const started = Date.now();
    const maxWait = opts.maxWaitMs ?? (input.config.timeoutSeconds + 300) * 1000;
    for (;;) {
      const found = await attestedCheckRepository.find(project.id, input.sha);
      if (found && (found.status === 'passed' || found.status === 'failed')) return found;
      if (!found || found.status === 'error') {
        if (found?.status === 'error' && found.attempts >= 2) return found;
        const claimed = await attestedCheckRepository.claimNow({ projectId: project.id, sha: input.sha, branch: input.branch, taskId: null, pullRequestId: null, worksessionId: null, trigger: 'deploy', command: input.config.command, timeoutSeconds: input.config.timeoutSeconds, instanceId: instanceRegistry.id });
        if (claimed) {
          running.set(claimed.id, project.id);
          try {
            const done = await this.execute(project, claimed);
            if (done) await notify(done);
            return done;
          } finally {
            running.delete(claimed.id);
          }
        }
      }
      if (Date.now() - started > maxWait) return found;
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 15_000));
    }
  },

  /**
   * Chaque commit poussé d'une PR ouverte rattachée à une tâche est contrôlé : le dernier commit poussé de sa branche
   * (origin/<branche>, mis à jour par le push depuis n'importe quel dossier du dépôt) est mis en file s'il n'a encore
   * aucun contrôle ; les contrôles `push` en file d'un commit plus ancien de la même PR sont annulés.
   */
  async scanPushes(): Promise<void> {
    if (scanning) return;
    scanning = true;
    try {
      const { trackedPullRequestService, projectRepoName, foreignRepoOf } = await import('../pullRequests/service.js');
      const { worksessionRepository } = await import('../worksessions/repository.js');
      const prs = await trackedPullRequestService.list({ status: ['open'], limit: 500 });
      const byProject = new Map<string, typeof prs>();
      for (const pr of prs) {
        if (!pr.taskId || !pr.headBranch) continue;
        byProject.set(pr.projectId, [...(byProject.get(pr.projectId) ?? []), pr]);
      }
      for (const [projectId, list] of byProject) {
        let project: Project;
        try {
          project = await projectService.get(projectId);
        } catch {
          continue;
        }
        if (!project.gitUrl) continue;
        const repoDir = workspacePath(project);
        const repo = projectRepoName(project);
        const configs = new Map<string, LocalCheckConfig | null>();
        for (const pr of list) {
          if (foreignRepoOf(pr, repo)) continue;
          try {
            const base = pr.baseBranch || project.gitBranch || 'main';
            if (!configs.has(base)) configs.set(base, await this.configFor(repoDir, base).catch(() => null));
            const config = configs.get(base);
            if (!config) continue;
            const sha = (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${pr.headBranch}^{commit}`], repoDir).catch(() => '')).trim();
            if (!sha) continue;
            if (await attestedCheckRepository.find(project.id, sha)) continue;
            const ws = pr.worksessionId ? await worksessionRepository.findById(pr.worksessionId) : await worksessionRepository.findByBranch(project.id, pr.headBranch);
            await attestedCheckRepository.cancelSupersededPushes(pr.id, sha);
            await this.enqueue(project, { sha, branch: pr.headBranch, baseBranch: base, taskId: pr.taskId, pullRequestId: pr.id, worksessionId: ws?.id ?? null, trigger: 'push', config });
          } catch (err) {
            log.warn(`[checks] commit poussé de la PR #${pr.number ?? '?'} (${project.name})`, err);
          }
        }
      }
    } finally {
      scanning = false;
    }
  },

  /** Balayage : contrôles d'une instance disparue, ou au-delà d'une heure et demie, passés en erreur (et annoncés). */
  async recover(): Promise<void> {
    const failed = await attestedCheckRepository.failStale(await instanceRegistry.liveIds(), STALE_MINUTES);
    if (failed.length) log.warn(`[checks] ${failed.length} contrôle(s) interrompu(s) passé(s) en erreur`);
    for (const c of failed) await notify(c);
  },

  /** Instance meneuse : file des contrôles et commits poussés des PR. */
  start(): void {
    if (pumpTimer) return;
    void this.recover().catch((err) => log.warn('[checks] balayage des contrôles', err));
    pumpTimer = setInterval(() => void this.pump(), PUMP_MS);
    pumpTimer.unref?.();
    scanTimer = setInterval(() => {
      void this.recover().catch((err) => log.warn('[checks] balayage des contrôles', err));
      void this.scanPushes().catch((err) => log.warn('[checks] commits poussés des PR', err));
    }, SCAN_MS);
    scanTimer.unref?.();
  },

  stop(): void {
    if (pumpTimer) clearInterval(pumpTimer);
    if (scanTimer) clearInterval(scanTimer);
    pumpTimer = scanTimer = null;
  },
};

async function notify(check: AttestedCheck): Promise<void> {
  for (const [name, listener] of listeners) {
    try {
      await listener(check);
    } catch (err) {
      log.warn(`[checks] écouteur « ${name} » de la fin d'un contrôle`, err);
    }
  }
}
