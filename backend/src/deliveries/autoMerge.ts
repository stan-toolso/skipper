import { AppError } from '../errors.js';
import { headCommitOf } from '../git/service.js';
import { log } from '../log.js';
import { notificationService } from '../notifications/service.js';
import { projectService } from '../projects/service.js';
import { foreignRepoOf, projectRepoName, trackedPullRequestService } from '../pullRequests/service.js';
import type { TrackedPullRequest } from '../pullRequests/types.js';
import { reviewService } from '../reviews/service.js';
import { reviewOf, type SessionReview } from '../reviews/types.js';
import { pullRequestSession } from '../pullRequests/conflicts.js';
import { systemAuthor } from '../sessions/instructionAuthor.js';
import { sessionRepository } from '../sessions/repository.js';
import { sessionService } from '../sessions/service.js';
import type { Session } from '../sessions/types.js';
import { taskRepository } from '../tasks/repository.js';
import { taskService } from '../tasks/service.js';
import { userService } from '../users/service.js';
import { worksessionRepository } from '../worksessions/repository.js';
import { worksessionPath } from '../worksessions/service.js';
import type { AttestedCheck } from './attestedCheckRepository.js';
import { attestedChecks } from './attestedChecks.js';
import { autoMergeDecision, MAX_AUTO_REVIEWS, MAX_CHECK_FAILURES, normalizePolicyRules, policyActive, policyFor, type AutoMergeDecision, type CheckState, type DeliveryPolicy, type DeliveryPolicyMode, type ReviewState } from './policy.js';
import { deliveryRepository } from './repository.js';
import { combineRisk, RISK_LABELS, reviewRiskLevel, type RiskLevel } from './risk.js';
import { riskService, type PullRequestRisk } from './riskService.js';
import { deliveryService } from './service.js';

/**
 * Politique de livraison par étiquette (tâche 30510a65) : pour les tâches dont une étiquette est en « fusion
 * automatique » (ou toutes, avec le mode par défaut), Skipper lance le contrôle attesté du commit courant de la branche
 * (attestedChecks.ts, si le dépôt en déclare un), puis une relecture par un agent de ce commit, puis « Livrer » (sans
 * déploiement) avec le compte de l'administrateur qui a enregistré la politique, quand la relecture est favorable et la
 * CI verte. Un contrôle rouge ou une relecture défavorable lancés par la politique reviennent d'office comme instruction à
 * la session qui travaille sur la branche (tâche 31c8dc14) : elle corrige, pousse, et le cycle reprend sur le nouveau
 * commit, au plus MAX_AUTO_REVIEWS relectures. Avec `reviewAll`, les PR des tâches manuelles suivent le même cycle sans
 * être fusionnées. Tourne sur l'instance meneuse : un passage par minute, et un passage dès qu'un rapport de relecture est
 * publié ou qu'un contrôle se termine. Les décisions (pures) sont dans policy.ts.
 */

/** Auteur des instructions envoyées au développeur. */
const POLICY_AUTHOR = systemAuthor('Skipper (politique de livraison)');

/** Fréquence du passage sur les projets qui ont une règle de fusion automatique. */
const TICK_MS = 60_000;

let timer: NodeJS.Timeout | null = null;
let ticking = false;
/** PR en cours d'examen (pas deux examens à la fois). */
const inFlight = new Set<string>();
/** Dernière décision par PR : seuls les changements sont journalisés. */
const lastDecision = new Map<string, string>();

/** Relectures par un agent du dossier de travail (archivées comprises), les plus récentes d'abord. */
async function reviewsOf(projectId: string, worksessionId: string): Promise<{ reviews: ReviewState[]; authorBusy: boolean }> {
  const sessions = await sessionRepository.list({ projectId, worksessionId, archived: 'all', limit: 100 });
  const reviews: ReviewState[] = [];
  let authorBusy = false;
  for (const s of sessions) {
    const review = reviewOf(s);
    if (!review) {
      if (!s.archivedAt && s.status === 'running' && s.activity === 'busy') authorBusy = true;
      continue;
    }
    reviews.push({ sessionId: s.id, headSha: review.headSha ?? null, done: Boolean(review.reportedAt), verdict: review.verdict ?? null, error: review.error ?? null, auto: Boolean(review.auto), report: review.report ?? null });
  }
  return { reviews, authorBusy };
}

export const deliveryPolicyService = {
  get: (projectId: string) => deliveryRepository.getPolicy(projectId),

  /**
   * Enregistre la politique d'un projet (administrateur du projet, vérifié par l'appelant). La personne qui enregistre
   * devient le compte de fusion : c'est elle qui accepte que Skipper fusionne en son nom. Sans règle : politique retirée.
   */
  async set(projectId: string, rules: { tag: string; mode: string }[], userId: string, opts: { defaultMode?: string | null; reviewAll?: boolean | null; maxAutoLevel?: number | null; autoDeploy?: boolean | null } = {}): Promise<DeliveryPolicy | null> {
    let normalized;
    try {
      normalized = normalizePolicyRules(rules);
    } catch (err) {
      throw new AppError((err as Error).message);
    }
    const defaultMode = (opts.defaultMode ?? 'manual').toLowerCase();
    if (defaultMode !== 'manual' && defaultMode !== 'auto_merge') throw new AppError(`Politique inconnue : ${opts.defaultMode}`);
    const reviewAll = Boolean(opts.reviewAll);
    if (!normalized.length && defaultMode === 'manual' && !reviewAll) {
      await deliveryRepository.deletePolicy(projectId);
      return null;
    }
    const maxAutoLevel = opts.maxAutoLevel ?? null;
    if (maxAutoLevel !== null && (!Number.isInteger(maxAutoLevel) || maxAutoLevel < 0 || maxAutoLevel > 3)) throw new AppError('Le niveau de risque maximal va de 0 à 3');
    return deliveryRepository.setPolicy(projectId, normalized, userId, { defaultMode: defaultMode as DeliveryPolicyMode, reviewAll, maxAutoLevel, autoDeploy: Boolean(opts.autoDeploy) });
  },

  /** Examine les PR ouvertes d'un projet dont la tâche relève de la fusion automatique. */
  async evaluateProject(projectId: string, policy?: DeliveryPolicy | null): Promise<void> {
    policy ??= await deliveryRepository.getPolicy(projectId);
    if (!policy || !policyActive(policy)) return;
    const project = await projectService.get(projectId);
    if (!project.gitUrl) return;
    const repo = projectRepoName(project);
    const prs = await trackedPullRequestService.list({ projectId, status: ['open'], limit: 100 });
    for (const pr of prs) {
      if (!pr.taskId || foreignRepoOf(pr, repo) || inFlight.has(pr.id)) continue;
      inFlight.add(pr.id);
      try {
        await this.evaluate(project, pr, policy);
      } catch (err) {
        log.warn(`[deliveries] fusion automatique de la PR #${pr.number ?? '?'} (${projectId})`, err);
      } finally {
        inFlight.delete(pr.id);
      }
    }
  },

  /** Une PR : contrôle ou relecture à demander, fusion à lancer, ou attente. Renvoie la décision prise. */
  async evaluate(project: Awaited<ReturnType<typeof projectService.get>>, pr: TrackedPullRequest, policy: DeliveryPolicy): Promise<AutoMergeDecision> {
    const task = pr.taskId ? await taskRepository.findById(pr.taskId) : null;
    const applied = policyFor(policy.rules, task?.tags ?? [], policy.defaultMode);
    if (!task) return { action: 'skip', reason: 'pull request sans tâche' };
    const merge = applied.mode === 'auto_merge';
    if (!merge && !policy.reviewAll) return { action: 'skip', reason: 'tâche en livraison manuelle' };
    const ws = pr.worksessionId ? await worksessionRepository.findById(pr.worksessionId) : await worksessionRepository.findByBranch(project.id, pr.headBranch);
    if (!ws || ws.archivedAt) return note(pr, { action: 'wait', reason: 'pas de dossier de travail actif sur la branche' });
    const dir = worksessionPath(project, ws);
    const headSha = await headCommitOf(dir).catch(() => null);
    const { reviews, authorBusy } = await reviewsOf(project.id, ws.id);
    const deliveryActive = (await deliveryRepository.list({ worksessionId: ws.id, kind: 'merge', limit: 1 })).some((d) => d.status === 'running' || d.status === 'queued');

    // Contrôle attesté : déclaré par la branche de base du dépôt ; un fichier invalide bloque (une personne corrige).
    let checkConfig: Awaited<ReturnType<typeof attestedChecks.configFor>> = null;
    try {
      checkConfig = await attestedChecks.configFor(dir, pr.baseBranch || project.gitBranch || 'main');
    } catch (err) {
      return note(pr, { action: 'wait', reason: `contrôle attesté mal déclaré : ${(err as Error).message}` });
    }
    let check: CheckState | null = null;
    if (checkConfig && headSha) {
      const found = await attestedChecks.find(project.id, headSha);
      if (found && !found.pullRequestId) await attestedChecks.attachToPullRequest(project.id, headSha, pr.id).catch(() => undefined);
      check = { status: found ? found.status : 'missing', attempts: found?.attempts ?? 0, failures: await attestedChecks.failedCount(pr.id) };
    }
    // Niveau de risque : évalué une fois par commit, dès qu'une relecture favorable de ce commit existe.
    const approvedReview = headSha ? reviews.find((r) => r.headSha === headSha && r.done && !r.error && r.verdict === 'approved') : undefined;
    const risk = approvedReview && headSha ? await assessRisk(project, pr, dir, headSha, approvedReview.report ?? null) : null;
    const decision = autoMergeDecision({ pr, headSha, reviews, authorBusy, deliveryActive, merge, check, maxAutoLevel: policy.maxAutoLevel, riskLevel: risk?.level ?? null });
    if (decision.action === 'skip' || decision.action === 'wait') {
      if (decision.action === 'wait' && decision.reason.startsWith(`${MAX_AUTO_REVIEWS} relectures`)) await handOver(project, pr, task.id, policy, decision.reason);
      return note(pr, decision);
    }

    // Compte de fusion : l'administrateur qui a enregistré la politique, s'il l'est encore.
    const mergeUserId = policy.mergeUserId;
    const role = mergeUserId ? await userService.memberRoleFor(mergeUserId, project.id) : null;
    if (!mergeUserId || role !== 'admin') {
      const reason = "le compte de fusion de la politique n'est plus administrateur du projet : réenregistrez la politique";
      if (lastDecision.get(pr.id) !== `wait : ${reason}`) {
        void notificationService.notify({ type: 'delivery.failed', title: 'Fusion automatique impossible', message: reason, link: `/projects/${project.id}/deliveries`, projectId: project.id });
      }
      return note(pr, { action: 'wait', reason });
    }

    if (decision.action === 'check') {
      if (!checkConfig || !headSha) return note(pr, { action: 'wait', reason: 'contrôle attesté indisponible' });
      if (attestedChecks.busy(project.id)) return note(pr, { action: 'wait', reason: 'un autre contrôle attesté du projet est en cours' });
      const started = await attestedChecks.start(project, { repoDir: dir, sha: headSha, branch: ws.branch, pullRequestId: pr.id, config: checkConfig }, (done) => void this.afterCheck(project.id, pr.id, done));
      if (!started) return note(pr, { action: 'wait', reason: 'contrôle attesté déjà lancé' });
      note(pr, decision);
      return decision;
    }

    if (decision.action === 'approval') {
      await askApproval(project, pr, task.id, policy, headSha!, risk);
      return note(pr, { action: 'wait', reason: `niveau de risque ${decision.level ?? 'inconnu'} au-dessus du plafond ${policy.maxAutoLevel} : accord d'une personne (Livrer)` });
    }

    if (decision.action === 'review') {
      try {
        await reviewService.request({ projectId: project.id, pullRequestId: pr.id }, mergeUserId, { auto: true });
      } catch (err) {
        return note(pr, { action: 'wait', reason: `relecture non lancée : ${(err as Error).message}` });
      }
      note(pr, decision);
      log.info(`[deliveries] relecture automatique demandée pour la PR #${pr.number} (${project.name}, ${applied.tag ? `étiquette « ${applied.tag} »` : merge ? 'mode par défaut' : 'relecture de toutes les PR'})`);
      return decision;
    }
    try {
      // Mise en production enchaînée si la politique le prévoit, que le déploiement est configuré et qu'aucun retour arrière ne l'a suspendue.
      const deploy = policy.autoDeploy && !policy.autoDeploySuspendedAt && Boolean(await deliveryRepository.getConfig(project.id));
      await deliveryService.deliver({ worksessionId: ws.id, taskId: task.id, userId: mergeUserId, deploy, auto: { tag: applied.tag ?? '', reviewSessionId: decision.reviewSessionId, prNumber: pr.number, riskLevel: risk?.level ?? null } });
    } catch (err) {
      // Refus immédiat (fichiers non commités, opération git en cours…) : nouvel essai au prochain passage.
      return note(pr, { action: 'wait', reason: `livraison refusée : ${(err as Error).message}` });
    }
    note(pr, decision);
    log.info(`[deliveries] fusion automatique lancée pour la PR #${pr.number} (${project.name})`);
    return decision;
  },

  /** Fin d'un contrôle attesté : un échec revient au développeur ; puis nouveau passage sur le projet. */
  async afterCheck(projectId: string, pullRequestId: string, check: AttestedCheck): Promise<void> {
    try {
      if (check.status === 'failed') {
        const pr = await trackedPullRequestService.get(pullRequestId);
        if (pr.status === 'open') await sendToDeveloper(pr, checkFailurePrompt(pr, check));
      }
    } catch (err) {
      log.warn('[deliveries] retour du contrôle attesté au développeur', err);
    }
    await this.evaluateProject(projectId).catch((err) => log.warn('[deliveries] politique de livraison après un contrôle', err));
  },

  /** Rapport d'une relecture lancée par la politique : une demande de corrections revient au développeur. */
  async afterReview(session: Session, review: SessionReview): Promise<void> {
    if (!review.auto || !review.pullRequestId || review.error || !review.report) return;
    if (review.verdict !== 'changes' && review.verdict !== 'blocking') return;
    const pr = await trackedPullRequestService.get(review.pullRequestId);
    if (pr.status !== 'open') return;
    await sendToDeveloper(pr, reviewFeedbackPrompt(pr, review, session.id));
  },

  /** Un passage sur tous les projets qui ont une règle de fusion automatique. */
  async tick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      for (const policy of await deliveryRepository.autoMergeProjects()) {
        await this.evaluateProject(policy.projectId, policy).catch((err) => log.warn(`[deliveries] politique de livraison du projet ${policy.projectId}`, err));
      }
    } finally {
      ticking = false;
    }
  },

  /** Instance meneuse : passage périodique, et dès qu'une relecture est publiée. */
  start(): void {
    if (timer) return;
    reviewService.onReported('delivery-policy', async (session, review) => {
      await this.afterReview(session, review).catch((err) => log.warn('[deliveries] retour de la relecture au développeur', err));
      void this.evaluateProject(session.projectId).catch((err) => log.warn('[deliveries] politique de livraison après une relecture', err));
    });
    timer = setInterval(() => {
      void attestedChecks.recover().catch((err) => log.warn('[deliveries] balayage des contrôles attestés', err));
      void this.tick().catch((err) => log.error('[deliveries] politique de livraison', err));
    }, TICK_MS);
    timer.unref?.();
  },

  stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  },
};

/** Garde la décision pour la PR et journalise ses changements. */
function note(pr: TrackedPullRequest, decision: AutoMergeDecision): AutoMergeDecision {
  const text = decision.action === 'wait' || decision.action === 'skip' ? `${decision.action} : ${decision.reason}` : decision.action;
  if (lastDecision.get(pr.id) !== text) {
    lastDecision.set(pr.id, text);
    log.info(`[deliveries] fusion automatique, PR #${pr.number ?? '?'} : ${text}`);
  }
  return decision;
}

/** L'instruction envoyée au développeur après un contrôle attesté rouge. */
export function checkFailurePrompt(pr: Pick<TrackedPullRequest, 'number' | 'title' | 'headBranch'>, check: Pick<AttestedCheck, 'sha' | 'command' | 'seconds' | 'log'>): string {
  return [
    `[Contrôle attesté] Skipper a lancé le contrôle du dépôt (\`${check.command ?? '?'}\`, déclaré par \`.skipper/ci.json\` de la branche de base) sur le commit ${check.sha.slice(0, 7)} de ta branche \`${pr.headBranch}\`, dans un dossier propre : il **échoue**${check.seconds != null ? ` (${check.seconds} s)` : ''}. La pull request #${pr.number ?? '?'} « ${pr.title} » ne sera ni relue ni fusionnée tant qu'il n'est pas vert.`,
    "Trouve la cause et corrige-la (n'affaiblis, ne saute et ne supprime aucun test), relance le contrôle chez toi, commite et pousse : Skipper recontrôle le nouveau commit tout seul. Si la cause est hors de ta branche (main déjà rouge, environnement), dis-le dans le fil de la tâche.",
    `Fin de la sortie :\n\`\`\`\n${(check.log ?? '').trim().slice(-6000)}\n\`\`\``,
  ].join('\n\n');
}

/** L'instruction envoyée au développeur après une relecture défavorable. */
export function reviewFeedbackPrompt(pr: Pick<TrackedPullRequest, 'number' | 'title' | 'headBranch'>, review: Pick<SessionReview, 'verdict' | 'report' | 'headSha'>, reviewSessionId: string): string {
  return [
    `[Relecture] Un agent relecteur indépendant a relu le commit ${(review.headSha ?? '').slice(0, 7) || 'courant'} de ta branche \`${pr.headBranch}\` (PR #${pr.number ?? '?'} « ${pr.title} ») : ${review.verdict === 'blocking' ? '**problèmes bloquants**' : '**à corriger avant fusion**'}. La PR ne sera pas fusionnée en l'état.`,
    `Traite chaque constat bloquant ou « à corriger » : corrige ce qui est fondé (tests compris), et pour un constat que tu juges faux, explique pourquoi dans le fil de la tâche plutôt que de l'ignorer. Puis commite et pousse : Skipper recontrôle et fait relire le nouveau commit (au plus ${MAX_AUTO_REVIEWS} relectures automatiques, ensuite une personne prend la main). Ne fusionne pas toi-même. Session de relecture : @session:${reviewSessionId}.`,
    `Rapport du relecteur :\n\n${(review.report ?? '').trim().slice(0, 12000)}`,
  ].join('\n\n');
}

/** Envoie l'instruction à la session qui travaille sur la branche de la PR (relancée si elle est terminée). */
async function sendToDeveloper(pr: TrackedPullRequest, text: string): Promise<void> {
  const session = await pullRequestSession(pr);
  if (!session) {
    log.warn(`[deliveries] PR #${pr.number ?? '?'} : aucune session sur la branche ${pr.headBranch} pour recevoir les corrections`);
    return;
  }
  await sessionService.sendMessage(session.id, text, null, { author: POLICY_AUTHOR, unarchive: true });
  log.info(`[deliveries] PR #${pr.number ?? '?'} : corrections renvoyées à la session ${session.id}`);
}

/** Limite de relectures atteinte : la tâche passe « bloquée » et l'administrateur du compte de fusion est prévenu (une fois). */
async function handOver(project: { id: string; name: string }, pr: TrackedPullRequest, taskId: string, policy: DeliveryPolicy, reason: string): Promise<void> {
  const task = await taskRepository.findById(taskId);
  if (!task || task.statusTag === 'bloquée' || lastDecision.get(pr.id) === `wait : ${reason}`) return;
  await taskService.update(taskId, { statusTag: 'bloquée' }).catch(() => undefined);
  void notificationService.notify({
    type: 'delivery.failed',
    title: `PR #${pr.number ?? '?'} : une personne doit prendre la main`,
    message: `${reason} (${project.name}, « ${pr.title} »)`,
    link: `/tasks/${taskId}`,
    projectId: project.id,
    ...(policy.mergeUserId ? { userId: policy.mergeUserId } : {}),
  });
}

/**
 * Niveau de risque du commit relu : règles du dépôt (base) et ligne du relecteur, le plus haut ; rangé une fois par
 * commit. Un `.skipper/risk.json` invalide vaut niveau 3 (une personne décide et corrige le fichier).
 */
async function assessRisk(project: { id: string; gitBranch?: string | null }, pr: TrackedPullRequest, dir: string, sha: string, report: string | null): Promise<PullRequestRisk | null> {
  const saved = await riskService.get(pr.id);
  if (saved && saved.sha === sha) return saved;
  const base = pr.baseBranch || project.gitBranch || 'main';
  let rules: { level: RiskLevel; reasons: string[] } | null = null;
  try {
    const config = await riskService.configFor(dir, base);
    if (config) rules = await riskService.assessRules(dir, base, sha, config);
  } catch (err) {
    rules = { level: 3, reasons: [`règles de risque illisibles : ${(err as Error).message}`] };
  }
  const reviewer = reviewRiskLevel(report);
  const combined = combineRisk(rules, reviewer) ?? { level: 3 as RiskLevel, reasons: ['niveau de risque inconnu : ni règles du dépôt (.skipper/risk.json), ni niveau rendu par le relecteur'] };
  return riskService.save({ pullRequestId: pr.id, sha, level: combined.level, rulesLevel: rules?.level ?? null, reviewerLevel: reviewer?.level ?? null, reasons: combined.reasons });
}

/** Niveau au-dessus du plafond : une demande par commit (fil de la tâche, étiquette « accord MEP », notification). */
async function askApproval(project: { id: string; name: string }, pr: TrackedPullRequest, taskId: string, policy: DeliveryPolicy, sha: string, risk: PullRequestRisk | null): Promise<void> {
  if (!risk || !(await riskService.markApprovalAsked(pr.id, sha))) return;
  const mergeUser = policy.mergeUserId ? await userService.get(policy.mergeUserId).catch(() => null) : null;
  const level = risk.level as RiskLevel;
  const body = [
    `**Accord demandé** · PR #${pr.number ?? '?'} « ${pr.title} » : contrôle vert et relecture favorable, mais niveau de risque **${level} (${RISK_LABELS[level]})**, au-dessus du plafond de la politique (${policy.maxAutoLevel}). Skipper ne la fusionne pas seul.`,
    risk.reasons.length ? `Raisons :\n${risk.reasons.map((r) => `- ${r}`).join('\n')}` : '',
    `${mergeUser?.email ? `@${mergeUser.email} ` : ''}Pour la livrer : bouton « Livrer » de la tâche ou de la session. Pour la refuser : fermer la PR ou commenter ici.`,
  ].filter(Boolean).join('\n\n');
  await taskService.addComment(taskId, body, { type: 'agent', sessionId: null, name: 'Skipper (politique de livraison)' }).catch((err) => log.warn('[deliveries] demande d\'accord dans le fil', err));
  await taskService.update(taskId, { statusTag: 'accord MEP' }).catch(() => undefined);
  void notificationService.notify({ type: 'delivery.approval', title: `PR #${pr.number ?? '?'} : accord demandé (niveau ${level})`, message: `${project.name} · ${pr.title}`, link: `/tasks/${taskId}`, projectId: project.id, ...(policy.mergeUserId ? { userId: policy.mergeUserId } : {}) });
  log.info(`[deliveries] PR #${pr.number ?? '?'} (${project.name}) : niveau ${level} au-dessus du plafond, accord demandé`);
}
