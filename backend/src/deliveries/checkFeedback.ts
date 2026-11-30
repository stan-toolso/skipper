import { log } from '../log.js';
import { pullRequestSession } from '../pullRequests/conflicts.js';
import { trackedPullRequestService } from '../pullRequests/service.js';
import type { TrackedPullRequest } from '../pullRequests/types.js';
import { systemAuthor } from '../sessions/instructionAuthor.js';
import { sessionRepository } from '../sessions/repository.js';
import { sessionService } from '../sessions/service.js';
import type { Session } from '../sessions/types.js';
import { userRepository } from '../users/repository.js';
import type { AttestedCheck } from './attestedCheckRepository.js';
import { attestedChecks, STATUS_LABELS } from './attestedChecks.js';
import { MAX_CHECK_FAILURES } from './policy.js';

/**
 * Retour du résultat d'un contrôle aux sessions (tâche 3ca788ed) :
 * - la session qui l'a demandé (`tasks.check_run`) reçoit toujours le résultat, vert ou rouge (« [Contrôle] ») : elle
 *   n'a plus à lancer la commande elle-même ni à boucler sur `ci_status` ;
 * - un contrôle rouge d'un commit poussé ou de la politique de livraison revient à la session qui travaille sur la
 *   branche de la PR (« [Contrôle attesté] ») quand c'est un agent qui la mène (pas une personne : elle voit la pastille
 *   rouge sur sa tâche) ou que la politique de livraison le contrôle (comportement du lot 1). Au plus
 *   MAX_CHECK_FAILURES commits rouges par PR, ensuite une personne prend la main.
 */

const CHECK_AUTHOR = systemAuthor('Skipper (contrôles)');

/** L'instruction envoyée au développeur quand le contrôle d'un commit de sa PR échoue. */
export function checkFailurePrompt(pr: Pick<TrackedPullRequest, 'number' | 'title' | 'headBranch'>, check: Pick<AttestedCheck, 'sha' | 'command' | 'seconds' | 'log'>): string {
  return [
    `[Contrôle attesté] Skipper a lancé le contrôle du dépôt (\`${check.command ?? '?'}\`, déclaré par \`.skipper/ci.json\` de la branche de base) sur le commit ${check.sha.slice(0, 7)} de ta branche \`${pr.headBranch}\`, dans un dossier propre : il **échoue**${check.seconds != null ? ` (${check.seconds} s)` : ''}. La pull request #${pr.number ?? '?'} « ${pr.title} » ne sera ni relue ni fusionnée tant qu'il n'est pas vert.`,
    "Trouve la cause et corrige-la (n'affaiblis, ne saute et ne supprime aucun test), commite et pousse : Skipper recontrôle le nouveau commit tout seul (ou demande-le avec `tasks.check_run`). Si la cause est hors de ta branche (main déjà rouge, environnement), dis-le dans le fil de la tâche.",
    `Fin de la sortie :\n\`\`\`\n${(check.log ?? '').trim().slice(-6000)}\n\`\`\``,
  ].join('\n\n');
}

/** Le résultat envoyé à la session qui a demandé le contrôle. */
export function checkResultPrompt(check: Pick<AttestedCheck, 'id' | 'sha' | 'command' | 'seconds' | 'log' | 'error' | 'status' | 'branch'>): string {
  const head = `[Contrôle] Le contrôle que tu as demandé (\`${check.command ?? '?'}\`, commit ${check.sha.slice(0, 7)}${check.branch ? ` de \`${check.branch}\`` : ''}, contrôle ${check.id}) est **${STATUS_LABELS[check.status]}**${check.seconds != null ? ` (${check.seconds} s)` : ''}.`;
  if (check.status === 'passed') return `${head} Il est enregistré par Skipper et visible sur la tâche ; inutile de le relancer toi-même.`;
  if (check.status === 'error') return `${head}\n\nCause : ${check.error ?? 'inconnue'}. Ce n'est pas un échec du code : relance-le avec \`tasks.check_run\` (paramètre rerun) ; si l'erreur se répète, signale-la dans le fil de la tâche.`;
  return [head, "Trouve la cause et corrige-la (n'affaiblis, ne saute et ne supprime aucun test), commite, puis redemande le contrôle avec `tasks.check_run` (ou pousse : un commit poussé d'une PR est contrôlé tout seul).", `Fin de la sortie :\n\`\`\`\n${(check.log ?? '').trim().slice(-6000)}\n\`\`\``].join('\n\n');
}

/** Une session menée par un agent (pas prise en main par une personne) ? */
async function agentDriven(session: Session): Promise<boolean> {
  if (session.takenOverById || !session.ownerId) return false;
  return (await userRepository.findById(session.ownerId))?.kind === 'agent';
}

async function afterCheck(check: AttestedCheck): Promise<void> {
  if (check.status !== 'passed' && check.status !== 'failed' && check.status !== 'error') return;
  let requester: Session | null = null;
  if (check.requestedBySessionId) {
    requester = await sessionRepository.findById(check.requestedBySessionId);
    if (requester && !requester.archivedAt) {
      await sessionService.sendMessage(requester.id, checkResultPrompt(check), null, { author: CHECK_AUTHOR });
      log.info(`[checks] résultat du contrôle ${check.sha.slice(0, 7)} envoyé à la session ${requester.id}`);
    }
  }
  if (check.status !== 'failed' || !check.pullRequestId || (check.trigger !== 'push' && check.trigger !== 'policy')) return;
  const pr = await trackedPullRequestService.get(check.pullRequestId);
  if (pr.status !== 'open') return;
  if ((await attestedChecks.failedCount(pr.id)) > MAX_CHECK_FAILURES) return;
  const developer = await pullRequestSession(pr);
  if (!developer || developer.id === requester?.id) return;
  if (check.trigger !== 'policy' && !(await agentDriven(developer))) return;
  await sessionService.sendMessage(developer.id, checkFailurePrompt(pr, check), null, { author: CHECK_AUTHOR, unarchive: true });
  log.info(`[checks] PR #${pr.number ?? '?'} : contrôle rouge renvoyé à la session ${developer.id}`);
}

/** Branché au démarrage du serveur (toutes les instances : un contrôle de mise en production peut finir n'importe où). */
export function registerCheckFeedback(): void {
  attestedChecks.onFinished('session-feedback', afterCheck);
}
