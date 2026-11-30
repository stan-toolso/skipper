import { AppError } from '../errors.js';
import { TASK_PRIORITIES, type TaskPriority } from '../tasks/types.js';
import type { SessionScheduleInput } from './types.js';

/** Étiquettes d'une tâche récurrente : 20 au plus, 40 caractères chacune. */
const MAX_TASK_TAGS = 20;

/** Priorité et étiquettes de la tâche de chaque exécution, validées ; undefined : inchangées. */
export function validTaskTemplate(input: Pick<SessionScheduleInput, 'taskPriority' | 'taskTags'>): { priority?: TaskPriority; tags?: string[] } {
  const out: { priority?: TaskPriority; tags?: string[] } = {};
  if (input.taskPriority !== undefined && input.taskPriority !== null) {
    const priority = String(input.taskPriority).toLowerCase() as TaskPriority;
    if (!TASK_PRIORITIES.includes(priority)) throw new AppError(`Priorité inconnue : ${input.taskPriority}`);
    out.priority = priority;
  }
  if (input.taskTags !== undefined && input.taskTags !== null) {
    const tags: string[] = [];
    for (const raw of input.taskTags) {
      const tag = String(raw).trim().slice(0, 40);
      if (tag && !tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }
    if (tags.length > MAX_TASK_TAGS) throw new AppError(`Trop d'étiquettes (${MAX_TASK_TAGS} au plus)`);
    out.tags = tags;
  }
  return out;
}

/** Consigne ajoutée au texte de la tâche d'une exécution : la tâche est celle de cette exécution seulement. */
export function recurringTaskInstructions(label: string): string {
  return [
    `Cette tâche est une exécution de la tâche récurrente « ${label} » : une nouvelle tâche est créée à chaque échéance.`,
    "Quand le travail de cette exécution est fait, passe la tâche en done (ou au statut « à valider » si une personne doit vérifier le résultat) ; ne la laisse pas en cours.",
  ].join('\n');
}
