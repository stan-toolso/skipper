import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';
import { AppError } from '../errors.js';
import { headCommitOf } from '../git/service.js';
import { projectService } from '../projects/service.js';
import { workspacePath } from '../projects/workspace.js';
import { trackedPullRequestService } from '../pullRequests/service.js';
import { taskService } from '../tasks/service.js';
import type { Task } from '../tasks/types.js';
import { worksessionRepository } from '../worksessions/repository.js';
import { worksessionPath } from '../worksessions/service.js';
import type { AttestedCheck } from './attestedCheckRepository.js';
import { attestedChecks } from './attestedChecks.js';

const execFileAsync = promisify(execFile);

/** Contrôles vus depuis une tâche (interface) : lancer sur le dernier commit de sa branche, annuler, savoir s'il y en a un. */

async function baseBranchOf(task: Task, fallback: string): Promise<{ base: string; pullRequestId: string | null }> {
  const prs = await trackedPullRequestService.list({ projectId: task.projectId, taskId: task.id, status: ['open', 'pending'], limit: 5 }).catch(() => []);
  const pr = prs[0] ?? null;
  return { base: pr?.baseBranch || fallback, pullRequestId: pr?.id ?? null };
}

export const taskChecks = {
  /** Le dépôt déclare-t-il un contrôle sur la branche de base de la tâche ? */
  async configured(task: Task): Promise<boolean> {
    const project = await projectService.get(task.projectId);
    if (!project.gitUrl) return false;
    const { base } = await baseBranchOf(task, project.gitBranch || 'main');
    return Boolean(await attestedChecks.configFor(workspacePath(project), base).catch(() => null));
  },

  /**
   * Met en file le contrôle du dernier commit de la branche de la tâche (celui du dossier de travail s'il existe, sinon
   * le dernier commit poussé), demandé par une personne.
   */
  async run(taskId: string, userId: string, rerun = false): Promise<AttestedCheck> {
    const task = await taskService.get(taskId);
    const project = await projectService.get(task.projectId);
    if (!task.branch) throw new AppError("Cette tâche n'a pas de branche : rien à contrôler");
    const ws = await worksessionRepository.findByBranch(project.id, task.branch);
    let sha: string | null = null;
    if (ws) {
      const dir = worksessionPath(project, ws);
      if (await access(dir).then(() => true, () => false)) sha = await headCommitOf(dir).catch(() => null);
    }
    if (!sha) {
      sha = (await execFileAsync('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${task.branch}^{commit}`], { cwd: workspacePath(project) }).then((r) => r.stdout.trim(), () => '')) || null;
    }
    if (!sha) throw new AppError(`Aucun commit trouvé sur la branche ${task.branch}`);
    const { base, pullRequestId } = await baseBranchOf(task, project.gitBranch || 'main');
    let queued;
    try {
      queued = await attestedChecks.enqueue(project, { sha, branch: task.branch, baseBranch: base, taskId: task.id, pullRequestId, worksessionId: ws?.id ?? null, trigger: 'manual', requestedByUserId: userId, force: rerun });
    } catch (err) {
      throw new AppError(`Contrôle mal déclaré sur ${base} : ${(err as Error).message}`);
    }
    if (!queued) throw new AppError(`Le dépôt ne déclare pas de contrôle sur ${base} (.skipper/ci.json)`);
    return queued.check;
  },

  async cancel(taskId: string, id: string, userId: string): Promise<AttestedCheck> {
    const check = await attestedChecks.get(id);
    if (!check || check.taskId !== taskId) throw new AppError('Contrôle introuvable');
    if (check.status !== 'queued') throw new AppError(check.status === 'running' ? 'Le contrôle est déjà en cours : il va à son terme' : 'Le contrôle est déjà terminé');
    return (await attestedChecks.cancel(id, userId)) ?? check;
  },
};
