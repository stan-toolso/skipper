import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { instanceRegistry } from '../instances/registry.js';
import { log } from '../log.js';
import { seedWorksessionDeps } from '../previews/deps.js';
import type { Project } from '../projects/types.js';
import { LOCAL_CHECK_FILE, parseLocalCheckConfig, type LocalCheckConfig, type LocalCheckResult } from '../pullRequests/localCheck.js';
import { runner } from '../runners/index.js';
import { worksessionsRoot } from '../worksessions/service.js';
import { attestedCheckRepository, type AttestedCheck } from './attestedCheckRepository.js';

/**
 * Contrôle attesté (lot 1 de la livraison autonome, tâche 31c8dc14) : Skipper lance lui-même le contrôle déclaré par le
 * dépôt sur le commit exact d'une PR, dans un dossier propre extrait à ce commit (git worktree détaché sous
 * `<slug>.worktrees/.skipper-checks/`, dépendances liées depuis l'instantané le plus proche), dans l'environnement Docker
 * du projet. Le résultat est rangé par commit (attested_checks) et sert de CI à la politique de livraison quand la forge
 * n'a pas de check (Curso depuis le 20/11/2026) : l'auteur ne peut plus annoncer « vert » sans preuve.
 *
 * La commande vient de `.skipper/ci.json` **de la branche de base** (origin/<base>), jamais de la branche relue : une PR ne
 * peut pas affaiblir son propre contrôle. Un contrôle à la fois par projet (les commandes partagent souvent une base de
 * test), lancé en arrière-plan par le passage de la politique (instance meneuse).
 */

const execFileAsync = promisify(execFile);
/** Fin de la sortie gardée. */
const LOG_TAIL_CHARS = 8000;
/** Dossier des extractions, caché (les dossiers en « . » ne sont pas des work sessions). */
const CHECKS_DIR = '.skipper-checks';

/** Projets dont un contrôle tourne sur cette instance. */
const runningProjects = new Set<string>();

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

const tail = (text: string) => (text.length > LOG_TAIL_CHARS ? `…${text.slice(-LOG_TAIL_CHARS)}` : text);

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

export const attestedChecks = {
  find: (projectId: string, sha: string) => attestedCheckRepository.find(projectId, sha),
  latestForPullRequest: (pullRequestId: string) => attestedCheckRepository.latestForPullRequest(pullRequestId),
  failedCount: (pullRequestId: string) => attestedCheckRepository.failedCount(pullRequestId),
  /** Un contrôle tourne-t-il déjà pour ce projet sur cette instance ? */
  busy: (projectId: string) => runningProjects.has(projectId),

  /**
   * Commande du contrôle déclarée par la branche de base (`origin/<base>`, à défaut `<base>`), lue depuis un dossier du
   * dépôt. Null : le dépôt n'en déclare pas (pas de contrôle attesté). Lève Error : fichier invalide.
   */
  async configFor(repoDir: string, baseBranch: string): Promise<LocalCheckConfig | null> {
    const base = baseBranch.replace(/^origin\//, '');
    const remote = await checkConfigAt(repoDir, `origin/${base}`);
    return remote ?? (await checkConfigAt(repoDir, base));
  },

  /**
   * Réserve puis lance en arrière-plan le contrôle de `sha` (extrait depuis le dépôt de `repoDir`). Renvoie la ligne
   * réservée, ou null si le commit est déjà contrôlé / en cours, ou si un contrôle du projet tourne déjà ici.
   */
  async start(project: Project, input: { repoDir: string; sha: string; branch: string | null; pullRequestId: string | null; config: LocalCheckConfig }, onDone?: (check: AttestedCheck) => void): Promise<AttestedCheck | null> {
    if (runningProjects.has(project.id)) return null;
    const claimed = await attestedCheckRepository.claim({ projectId: project.id, sha: input.sha, branch: input.branch, pullRequestId: input.pullRequestId, command: input.config.command, instanceId: instanceRegistry.id });
    if (!claimed) return null;
    runningProjects.add(project.id);
    void this.execute(project, claimed, input)
      .then((done) => done && onDone?.(done))
      .catch((err) => log.error(`[deliveries] contrôle attesté ${input.sha.slice(0, 7)} (${project.name})`, err))
      .finally(() => runningProjects.delete(project.id));
    return claimed;
  },

  /** Extrait le commit, lance la commande, range le résultat, nettoie. Ne lève pas : une panne devient `error`. */
  async execute(project: Project, check: AttestedCheck, input: { repoDir: string; sha: string; config: LocalCheckConfig }): Promise<AttestedCheck | null> {
    const root = worksessionsRoot(project);
    const dir = path.join(root, CHECKS_DIR, `${input.sha.slice(0, 12)}-${check.attempts}`);
    const started = Date.now();
    let added = false;
    try {
      await mkdir(path.dirname(dir), { recursive: true });
      await rm(dir, { recursive: true, force: true });
      await git(['worktree', 'add', '--detach', dir, input.sha], input.repoDir);
      added = true;
      await seedWorksessionDeps(root, dir);
      await runner.ensureReady(project);
      log.info(`[deliveries] contrôle attesté de ${input.sha.slice(0, 7)} (${project.name}) : ${input.config.command}`);
      const { stdout, code } = await runner.exec(project, ['sh', '-c', input.config.command], { cwd: dir, timeoutSeconds: input.config.timeoutSeconds, output: true });
      const seconds = Math.round((Date.now() - started) / 1000);
      const status = code === 0 ? 'passed' : 'failed';
      log.info(`[deliveries] contrôle attesté de ${input.sha.slice(0, 7)} (${project.name}) : ${status} en ${seconds} s`);
      const timedOut = code === 124 ? `\n(délai de ${input.config.timeoutSeconds} s dépassé)` : '';
      return await attestedCheckRepository.finish(check.id, { status, seconds, log: status === 'failed' ? `${tail(stdout)}${timedOut}` : tail(stdout).slice(-1500) });
    } catch (err) {
      const message = (err as Error).message.slice(0, 2000);
      log.warn(`[deliveries] contrôle attesté de ${input.sha.slice(0, 7)} (${project.name}) non exécuté : ${message}`);
      return await attestedCheckRepository.finish(check.id, { status: 'error', seconds: Math.round((Date.now() - started) / 1000), error: message }).catch(() => null);
    } finally {
      if (added) await git(['worktree', 'remove', '--force', dir], input.repoDir).catch(() => undefined);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      await git(['worktree', 'prune'], input.repoDir).catch(() => undefined);
    }
  },

  /**
   * Résultat du contrôle de `pr_open` : il compte comme contrôle attesté du commit quand Skipper l'a lancé dans un
   * dossier sans aucune modification (rien d'autre que le commit), avec la commande de la branche de base.
   */
  async recordPrOpenResult(project: Project, input: { repoDir: string; baseBranch: string; branch: string | null; result: LocalCheckResult }): Promise<void> {
    const r = input.result;
    if (r.status !== 'passed' && r.status !== 'failed') return;
    try {
      const dirty = (await git(['status', '--porcelain'], input.repoDir)).trim();
      if (dirty) return;
      const sha = (await git(['rev-parse', 'HEAD'], input.repoDir)).trim();
      const base = await this.configFor(input.repoDir, input.baseBranch).catch(() => null);
      if (!sha || !base || base.command !== r.command) return;
      await attestedCheckRepository.recordFromPrOpen({ projectId: project.id, sha, branch: input.branch, command: r.command, passed: r.status === 'passed', seconds: r.seconds, log: r.status === 'failed' ? tail(r.log) : null });
    } catch (err) {
      log.warn(`[deliveries] contrôle de pr_open non enregistré (${project.name})`, err);
    }
  },

  /**
   * Résultat du contrôle de `sha`, lancé ici et attendu s'il n'existe pas (déploiement d'un commit sans CI sur la forge) :
   * un contrôle déjà rangé est repris tel quel ; un contrôle en cours ailleurs est attendu jusqu'à `maxWaitMs`.
   */
  async ensure(project: Project, input: { repoDir: string; sha: string; branch: string | null; config: LocalCheckConfig }, opts: { pollMs?: number; maxWaitMs?: number } = {}): Promise<AttestedCheck | null> {
    const started = Date.now();
    const maxWait = opts.maxWaitMs ?? (input.config.timeoutSeconds + 300) * 1000;
    for (;;) {
      const found = await attestedCheckRepository.find(project.id, input.sha);
      if (found && (found.status === 'passed' || found.status === 'failed')) return found;
      if (!found || found.status === 'error') {
        const claimed = await attestedCheckRepository.claim({ projectId: project.id, sha: input.sha, branch: input.branch, pullRequestId: null, command: input.config.command, instanceId: instanceRegistry.id });
        if (claimed) {
          runningProjects.add(project.id);
          try {
            return await this.execute(project, claimed, input);
          } finally {
            runningProjects.delete(project.id);
          }
        }
        if (found?.status === 'error' && found.attempts >= 2) return found;
      }
      if (Date.now() - started > maxWait) return found;
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 15_000));
    }
  },

  attachToPullRequest: (projectId: string, sha: string, pullRequestId: string) => attestedCheckRepository.attachToPullRequest(projectId, sha, pullRequestId),

  /** Balayage (instance meneuse) : contrôles d'une instance disparue, ou au-delà d'une heure et demie, passés en erreur. */
  async recover(): Promise<void> {
    const n = await attestedCheckRepository.failStale(await instanceRegistry.liveIds(), 90);
    if (n) log.warn(`[deliveries] ${n} contrôle(s) attesté(s) interrompu(s) passé(s) en erreur`);
  },
};
