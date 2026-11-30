import { AppError } from '../errors.js';
import { log } from '../log.js';
import type { Project } from '../projects/types.js';
import { pullRequestRepository } from '../pullRequests/repository.js';
import type { LocalBranchWork } from '../pullRequests/local.js';
import { reviewOf } from '../reviews/types.js';
import { sessionRepository } from '../sessions/repository.js';
import { sessionService } from '../sessions/service.js';
import type { Session } from '../sessions/types.js';
import { userService } from '../users/service.js';
import { worksessionRepository } from '../worksessions/repository.js';
import type { Worksession } from '../worksessions/types.js';
import { taskService } from './service.js';
import type { Task, TaskActor } from './types.js';

/**
 * Une tâche = une branche = une pull request. Dès qu'un dossier de travail porte des modifications (commits en avance
 * sur la base, fichiers non commités : `refreshPending` des PR suivies) et qu'aucune tâche ne lui est rattachée,
 * Skipper en crée une « en cours » : titre provisoire (le nom de la session, dérivé de sa consigne), responsable la
 * personne qui pilote, prise en charge par la session du dossier (qui reçoit sa branche), rattachée au dossier
 * (`worksessions.task_id`) et donc à la PR en préparation. L'agent en est averti (note discrète) pour préciser le titre
 * et le résumé ; la personne voit un avis « Tâche créée » dans le transcript, avec « Ce n'est pas une tâche ».
 *
 * Une session qui ne modifie rien (question, analyse, chat, planification en lecture) n'a jamais de tâche.
 */

/** Acteur des tâches créées par Skipper lui-même (ni une personne, ni la session : elle n'a rien demandé). */
const SKIPPER: TaskActor = { type: 'human', userId: null, name: 'Skipper' };

/** La session qui occupe le dossier : la plus récente non archivée, hors chats et relectures ; en cours de préférence. */
async function sessionOf(ws: Worksession): Promise<Session | null> {
  const sessions = (await sessionRepository.list({ worksessionId: ws.id, archived: 'exclude', limit: 20 })).filter((s) => s.kind !== 'chat' && !reviewOf(s));
  return sessions.find((s) => s.status === 'running') ?? sessions[0] ?? null;
}

/** Responsable de la tâche : la personne qui pilote la session (qui a pris la main, qui l'a demandée, sinon sa propriétaire si c'est une personne). */
async function pilotOf(session: Session | null): Promise<{ name: string; email: string } | null> {
  const id = session?.takenOverById ?? session?.requestedById ?? session?.ownerId ?? null;
  if (!id) return null;
  const user = await userService.get(id).catch(() => null);
  return user && user.kind !== 'agent' ? { name: user.name, email: user.email } : null;
}

/** Texte remis à l'agent (note discrète, avec le résultat de son prochain outil) quand Skipper crée la tâche de son travail. */
export function autoTaskNote(task: Task, branch: string): string {
  return [
    `[Tâche créée] Skipper a créé la tâche ${task.id} (« ${task.title} », en cours) pour les modifications de cette session sur la branche ${branch} : une tâche = une branche = une pull request, et cette session en a la charge.`,
    `Son titre est provisoire (le nom de la session) : dès que tu sais ce que tu fais, précise-le avec \`tasks.update\` (\`title\`, \`summary\` en une ou deux phrases). Si ton travail relève d'une tâche existante du projet, prends plutôt celle-ci avec \`tasks.claim\` et annule la tâche créée d'office (\`tasks.update\` avec \`status: cancelled\`). Ne rends pas compte de cette note.`,
  ].join('\n');
}

/**
 * La tâche d'un dossier de travail qui porte des modifications : celle du dossier (réouverte si Skipper l'avait créée
 * puis annulée quand les modifications avaient disparu), sinon celle que traite la session du dossier (elle reçoit la
 * branche et le dossier), sinon celle de la branche, sinon une tâche créée d'office. Null quand le dossier a refusé les
 * tâches d'office (« Ce n'est pas une tâche ») et n'en a pas d'autre.
 */
export async function taskForWork(project: Project, ws: Worksession, work: LocalBranchWork): Promise<Task | null> {
  if (ws.taskId) {
    const own = await taskService.get(ws.taskId).catch(() => null);
    if (own) {
      if (own.status === 'cancelled' && own.autoCreatedAt && !ws.autoTaskOptOutAt) {
        const session = await sessionOf(ws);
        log.info(`[tasks] tâche ${own.id} créée d'office réouverte : la branche ${work.branch} porte de nouveau des modifications`);
        return taskService.update(own.id, { status: 'in_progress', branch: work.branch, ...(session ? { sessionId: session.id } : {}) });
      }
      return own;
    }
  }
  const session = await sessionOf(ws);
  // L'agent a créé (ou pris) sa tâche avant de modifier des fichiers : c'est elle, et le dossier lui est consacré.
  if (session) {
    const charged = (await taskService.tasksInCharge(session.id)).filter((t) => t.projectId === project.id && t.status !== 'done' && t.status !== 'cancelled');
    const own = charged.find((t) => t.branch === work.branch) ?? charged.find((t) => !t.branch) ?? charged[0] ?? null;
    if (own) {
      const task = own.branch ? own : await taskService.update(own.id, { branch: work.branch });
      if (ws.taskId !== task.id) await worksessionRepository.update(ws.id, { taskId: task.id });
      return task;
    }
  }
  const onBranch = await taskService.forBranch(project.id, work.branch);
  if (onBranch && onBranch.status !== 'cancelled') {
    if (ws.taskId !== onBranch.id) await worksessionRepository.update(ws.id, { taskId: onBranch.id });
    return onBranch;
  }
  if (ws.autoTaskOptOutAt) return null;
  return createAutoTask(project, ws, work, session);
}

async function createAutoTask(project: Project, ws: Worksession, work: LocalBranchWork, session: Session | null): Promise<Task> {
  const title = (session?.name ?? ws.label ?? work.branch).trim().slice(0, 200) || work.branch;
  const task = await taskService.create(
    project.id,
    {
      title,
      status: 'in_progress',
      sessionId: session?.id ?? null,
      assignee: await pilotOf(session),
      // Pas de description générique : le bandeau de la tâche explique déjà qu'elle a été créée d'office, et un texte
      // passe-partout se lisait comme la description de la tâche. L'agent la précise (title, summary) ou une personne.
      autoCreated: true,
    },
    SKIPPER,
  );
  // La branche vient de la session en charge (takeCharge) ; sans session, elle est posée ici.
  const withBranch = task.branch ? task : await taskService.update(task.id, { branch: work.branch });
  await worksessionRepository.update(ws.id, { taskId: task.id });
  log.info(`[tasks] tâche ${task.id} créée d'office pour la branche ${work.branch} (${project.slug})${session ? `, session ${session.id}` : ''}`);
  if (session) {
    await sessionService.addSystemNotice(session.id, `Tâche créée pour cette branche : « ${task.title} »`, { reason: 'task_auto_created', taskId: task.id, title: task.title, branch: work.branch }).catch(() => undefined);
    // La synchronisation du travail local voit souvent les fichiers après la fin du tour : la note est alors gardée et
    // remise avec la prochaine instruction de la session (sinon elle était perdue et le titre restait provisoire).
    await sessionService.notify(session.id, autoTaskNote(withBranch, work.branch), { keep: true }).catch((err) => log.warn(`[tasks] note non remise à la session ${session.id} : ${(err as Error).message}`));
  }
  return withBranch;
}

/**
 * Les modifications d'un dossier ont disparu (fichiers remis en état, commits retirés) : la tâche que Skipper avait
 * créée pour elles, encore en cours et sans échange (pas de message dans son fil, pas de PR ouverte sur sa branche), est
 * annulée ; elle sera réouverte si le travail revient (`taskForWork`). Une tâche créée par quelqu'un n'est jamais touchée.
 */
export async function abandonAutoTask(ws: Worksession, opts: { openPullRequest: boolean }): Promise<void> {
  if (!ws.taskId || opts.openPullRequest) return;
  const task = await taskService.get(ws.taskId).catch(() => null);
  if (!task || !task.autoCreatedAt || task.status !== 'in_progress' || task.commentCount > 0) return;
  log.info(`[tasks] tâche ${task.id} créée d'office annulée : plus de modifications sur la branche ${ws.branch}`);
  await taskService.update(task.id, { status: 'cancelled', statusTag: 'modifications abandonnées' });
}

/**
 * « Ce n'est pas une tâche » : la tâche créée d'office est annulée et rendue, le dossier et sa PR en préparation en sont
 * détachés, et le dossier ne recevra plus de tâche d'office (ses modifications restent). Refusé pour une tâche créée
 * par une personne ou un agent.
 */
export async function dismissAutoTask(taskId: string): Promise<Task> {
  const task = await taskService.get(taskId);
  if (!task.autoCreatedAt) throw new AppError("Cette tâche n'a pas été créée d'office par Skipper : annulez-la ou modifiez-la comme une autre");
  for (const ws of await worksessionRepository.findByTask(task.id)) {
    await worksessionRepository.update(ws.id, { taskId: null, autoTaskOptOutAt: new Date() });
    const pending = await pullRequestRepository.findPendingByWorksession(ws.id);
    if (pending?.taskId === task.id) await pullRequestRepository.update(pending.id, { taskId: null });
  }
  return taskService.update(task.id, { status: 'cancelled', sessionId: null, branch: null, statusTag: "ce n'est pas une tâche" });
}
