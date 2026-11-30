import { pool } from '../db/pool.js';

/**
 * Contrôles des tâches (table attested_checks, voir attestedChecks.ts) : une ligne par exécution du contrôle déclaré par
 * le dépôt (.skipper/ci.json de la branche de base) sur un commit, avec son historique complet. Un seul contrôle actif
 * (en file ou en cours) par commit, un seul en cours par projet (index uniques partiels).
 */
export type AttestedCheckStatus = 'queued' | 'running' | 'passed' | 'failed' | 'error' | 'cancelled';
export type AttestedCheckSource = 'skipper' | 'pr_open';
/**
 * Déclencheur : `push` commit poussé sur la branche d'une PR, `policy` politique de livraison, `agent` outil
 * tasks.check_run d'une session, `manual` une personne (Relancer), `pr_open` contrôle de pr_open, `deploy` mise en
 * production d'un commit sans CI.
 */
export type CheckTrigger = 'push' | 'policy' | 'agent' | 'manual' | 'pr_open' | 'deploy';

export const ACTIVE_STATUSES: readonly AttestedCheckStatus[] = ['queued', 'running'];

export interface AttestedCheck {
  id: string;
  projectId: string;
  sha: string;
  branch: string | null;
  pullRequestId: string | null;
  taskId: string | null;
  worksessionId: string | null;
  status: AttestedCheckStatus;
  source: AttestedCheckSource;
  trigger: CheckTrigger;
  command: string | null;
  timeoutSeconds: number | null;
  seconds: number | null;
  exitCode: number | null;
  /** Fin de la sortie. */
  log: string | null;
  /** Le contrôle n'a pas pu s'exécuter (dossier, git, configuration). */
  error: string | null;
  /** Rang de cette exécution parmi celles du même commit (1 pour la première). */
  attempts: number;
  instanceId: string | null;
  requestedByUserId: string | null;
  requestedBySessionId: string | null;
  cancelledByUserId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

interface Row {
  id: string;
  project_id: string;
  sha: string;
  branch: string | null;
  pull_request_id: string | null;
  task_id: string | null;
  worksession_id: string | null;
  status: AttestedCheckStatus;
  source: AttestedCheckSource;
  trigger: CheckTrigger;
  command: string | null;
  timeout_seconds: number | null;
  seconds: number | null;
  exit_code: number | null;
  log: string | null;
  error: string | null;
  attempts: number;
  instance_id: string | null;
  requested_by_user_id: string | null;
  requested_by_session_id: string | null;
  cancelled_by_user_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

const toCheck = (r: Row): AttestedCheck => ({
  id: r.id,
  projectId: r.project_id,
  sha: r.sha,
  branch: r.branch,
  pullRequestId: r.pull_request_id,
  taskId: r.task_id,
  worksessionId: r.worksession_id,
  status: r.status,
  source: r.source,
  trigger: r.trigger,
  command: r.command,
  timeoutSeconds: r.timeout_seconds,
  seconds: r.seconds,
  exitCode: r.exit_code,
  log: r.log,
  error: r.error,
  attempts: r.attempts,
  instanceId: r.instance_id,
  requestedByUserId: r.requested_by_user_id,
  requestedBySessionId: r.requested_by_session_id,
  cancelledByUserId: r.cancelled_by_user_id,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export interface EnqueueInput {
  projectId: string;
  sha: string;
  branch: string | null;
  taskId: string | null;
  pullRequestId: string | null;
  worksessionId: string | null;
  trigger: CheckTrigger;
  command: string;
  timeoutSeconds: number;
  requestedByUserId?: string | null;
  requestedBySessionId?: string | null;
  /** Relancer même si le commit a déjà un résultat (vert ou rouge). */
  force?: boolean;
}

export interface EnqueueResult {
  check: AttestedCheck;
  /** Une nouvelle exécution a été mise en file (false : contrôle déjà actif ou résultat déjà connu). */
  created: boolean;
}

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === '23505';

export const attestedCheckRepository = {
  async findById(id: string): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>('SELECT * FROM attested_checks WHERE id = $1', [id]);
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Dernière exécution d'un commit (hors exécutions annulées). */
  async find(projectId: string, sha: string): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>(`SELECT * FROM attested_checks WHERE project_id = $1 AND sha = $2 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [projectId, sha]);
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Dernier contrôle d'une PR suivie (tous commits confondus, hors annulés). */
  async latestForPullRequest(pullRequestId: string): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>(`SELECT * FROM attested_checks WHERE pull_request_id = $1 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [pullRequestId]);
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Derniers contrôles de plusieurs PR (chargeur groupé). */
  async latestForPullRequests(ids: readonly string[]): Promise<Map<string, AttestedCheck>> {
    const out = new Map<string, AttestedCheck>();
    if (!ids.length) return out;
    const { rows } = await pool.query<Row>(`SELECT DISTINCT ON (pull_request_id) * FROM attested_checks WHERE pull_request_id = ANY($1::uuid[]) AND status <> 'cancelled' ORDER BY pull_request_id, created_at DESC`, [ids]);
    for (const r of rows) out.set(r.pull_request_id!, toCheck(r));
    return out;
  },

  /** Derniers contrôles de plusieurs tâches (chargeur groupé). */
  async latestForTasks(ids: readonly string[]): Promise<Map<string, AttestedCheck>> {
    const out = new Map<string, AttestedCheck>();
    if (!ids.length) return out;
    const { rows } = await pool.query<Row>(`SELECT DISTINCT ON (task_id) * FROM attested_checks WHERE task_id = ANY($1::uuid[]) AND status <> 'cancelled' ORDER BY task_id, created_at DESC`, [ids]);
    for (const r of rows) out.set(r.task_id!, toCheck(r));
    return out;
  },

  /** Historique des contrôles d'une tâche, du plus récent au plus ancien. */
  async listForTask(taskId: string, limit = 30): Promise<AttestedCheck[]> {
    const { rows } = await pool.query<Row>('SELECT * FROM attested_checks WHERE task_id = $1 ORDER BY created_at DESC LIMIT $2', [taskId, Math.min(Math.max(limit, 1), 200)]);
    return rows.map(toCheck);
  },

  /** Contrôles d'un projet (en file, en cours, puis les plus récents). */
  async listForProject(projectId: string, limit = 50): Promise<AttestedCheck[]> {
    const { rows } = await pool.query<Row>('SELECT * FROM attested_checks WHERE project_id = $1 ORDER BY created_at DESC LIMIT $2', [projectId, Math.min(Math.max(limit, 1), 200)]);
    return rows.map(toCheck);
  },

  /** Rang dans la file du projet (1 : le prochain à partir) ; null s'il n'est pas en file. */
  async queuePosition(check: Pick<AttestedCheck, 'id' | 'projectId' | 'status'>): Promise<number | null> {
    if (check.status !== 'queued') return null;
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) n FROM attested_checks WHERE project_id = $1 AND status = 'queued' AND created_at <= (SELECT created_at FROM attested_checks WHERE id = $2)`,
      [check.projectId, check.id],
    );
    return Number(rows[0]?.n ?? 1);
  },

  /** Commits distincts au contrôle rouge d'une PR : borne les messages envoyés au développeur. */
  async failedCount(pullRequestId: string): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(`SELECT count(DISTINCT sha) n FROM attested_checks WHERE pull_request_id = $1 AND status = 'failed'`, [pullRequestId]);
    return Number(rows[0]?.n ?? 0);
  },

  /**
   * Met un contrôle en file : renvoie le contrôle actif du commit s'il y en a un (en y rattachant le demandeur et la
   * tâche qui manquaient), le dernier résultat s'il est vert ou rouge (sauf `force`), sinon une nouvelle exécution.
   */
  async enqueue(input: EnqueueInput): Promise<EnqueueResult> {
    for (let i = 0; i < 3; i++) {
      const latest = await this.find(input.projectId, input.sha);
      if (latest && ACTIVE_STATUSES.includes(latest.status)) {
        const { rows } = await pool.query<Row>(
          `UPDATE attested_checks SET requested_by_session_id = coalesce(requested_by_session_id, $2), requested_by_user_id = coalesce(requested_by_user_id, $3),
             task_id = coalesce(task_id, $4), pull_request_id = coalesce(pull_request_id, $5), worksession_id = coalesce(worksession_id, $6)
           WHERE id = $1 RETURNING *`,
          [latest.id, input.requestedBySessionId ?? null, input.requestedByUserId ?? null, input.taskId, input.pullRequestId, input.worksessionId],
        );
        return { check: rows[0] ? toCheck(rows[0]) : latest, created: false };
      }
      if (latest && !input.force && (latest.status === 'passed' || latest.status === 'failed')) return { check: latest, created: false };
      try {
        const { rows } = await pool.query<Row>(
          `INSERT INTO attested_checks (project_id, sha, branch, task_id, pull_request_id, worksession_id, status, trigger, command, timeout_seconds, requested_by_user_id, requested_by_session_id, attempts)
           VALUES ($1, $2, $3, $4, $5, $6, 'queued', $7, $8, $9, $10, $11,
             1 + (SELECT count(*) FROM attested_checks WHERE project_id = $1 AND sha = $2 AND status <> 'cancelled'))
           RETURNING *`,
          [input.projectId, input.sha, input.branch, input.taskId, input.pullRequestId, input.worksessionId, input.trigger, input.command, input.timeoutSeconds, input.requestedByUserId ?? null, input.requestedBySessionId ?? null],
        );
        return { check: toCheck(rows[0]), created: true };
      } catch (err) {
        // Un autre passage vient de mettre ce commit en file : on reprend le contrôle actif.
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new Error('contrôle non mis en file (conflit répété)');
  },

  /**
   * Prend le plus ancien contrôle en file d'un projet où rien ne tourne et le passe « en cours » pour cette instance.
   * Null : rien à lancer (ou un autre passage l'a pris).
   */
  async claimNext(instanceId: string | null, excludeProjectIds: readonly string[] = []): Promise<AttestedCheck | null> {
    try {
      const { rows } = await pool.query<Row>(
        `UPDATE attested_checks SET status = 'running', instance_id = $1, started_at = now()
         WHERE id = (
           SELECT q.id FROM attested_checks q
           WHERE q.status = 'queued' AND NOT (q.project_id = ANY($2::uuid[]))
             AND NOT EXISTS (SELECT 1 FROM attested_checks r WHERE r.project_id = q.project_id AND r.status = 'running')
           ORDER BY q.created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING *`,
        [instanceId, excludeProjectIds],
      );
      return rows[0] ? toCheck(rows[0]) : null;
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  },

  /**
   * Réservation immédiate d'un contrôle à lancer tout de suite (mise en production) : nouvelle ligne « en cours ».
   * Null si le commit a déjà un contrôle actif ou si un contrôle du projet tourne déjà.
   */
  async claimNow(input: Omit<EnqueueInput, 'force'> & { instanceId: string | null }): Promise<AttestedCheck | null> {
    try {
      const { rows } = await pool.query<Row>(
        `INSERT INTO attested_checks (project_id, sha, branch, task_id, pull_request_id, worksession_id, status, trigger, command, timeout_seconds, instance_id, started_at, attempts)
         VALUES ($1, $2, $3, $4, $5, $6, 'running', $7, $8, $9, $10, now(),
           1 + (SELECT count(*) FROM attested_checks WHERE project_id = $1 AND sha = $2 AND status <> 'cancelled'))
         RETURNING *`,
        [input.projectId, input.sha, input.branch, input.taskId, input.pullRequestId, input.worksessionId, input.trigger, input.command, input.timeoutSeconds, input.instanceId],
      );
      return toCheck(rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  },

  async finish(id: string, result: { status: 'passed' | 'failed' | 'error'; seconds?: number | null; exitCode?: number | null; log?: string | null; error?: string | null }): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>(
      `UPDATE attested_checks SET status = $2, seconds = $3, exit_code = $4, log = $5, error = $6, finished_at = now() WHERE id = $1 AND status = 'running' RETURNING *`,
      [id, result.status, result.seconds ?? null, result.exitCode ?? null, result.log ?? null, result.error ?? null],
    );
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Annule un contrôle en file (un contrôle en cours va à son terme). Null : il n'était plus en file. */
  async cancel(id: string, userId: string | null): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>(
      `UPDATE attested_checks SET status = 'cancelled', cancelled_by_user_id = $2, finished_at = now() WHERE id = $1 AND status = 'queued' RETURNING *`,
      [id, userId],
    );
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Commits poussés dépassés : les contrôles `push` encore en file d'une PR, sur un autre commit, sont annulés. */
  async cancelSupersededPushes(pullRequestId: string, currentSha: string): Promise<number> {
    const { rowCount } = await pool.query(
      `UPDATE attested_checks SET status = 'cancelled', finished_at = now(), error = 'commit dépassé par un commit plus récent'
       WHERE pull_request_id = $1 AND sha <> $2 AND status = 'queued' AND trigger = 'push' AND requested_by_session_id IS NULL AND requested_by_user_id IS NULL`,
      [pullRequestId, currentSha],
    );
    return rowCount ?? 0;
  },

  /** Résultat du contrôle de pr_open (dossier propre, même commit) : enregistré sauf si le commit a déjà un résultat. */
  async recordFromPrOpen(input: { projectId: string; sha: string; branch: string | null; taskId: string | null; worksessionId: string | null; sessionId: string | null; command: string; passed: boolean; seconds: number; log: string | null }): Promise<void> {
    await pool.query(
      `INSERT INTO attested_checks (project_id, sha, branch, task_id, worksession_id, requested_by_session_id, status, source, trigger, command, seconds, log, started_at, finished_at)
       SELECT $1, $2, $3, $4, $5, $6, $7, 'pr_open', 'pr_open', $8, $9::int, $10, now() - make_interval(secs => $9::int), now()
       WHERE NOT EXISTS (SELECT 1 FROM attested_checks WHERE project_id = $1 AND sha = $2 AND status IN ('passed', 'failed', 'queued', 'running'))`,
      [input.projectId, input.sha, input.branch, input.taskId, input.worksessionId, input.sessionId, input.passed ? 'passed' : 'failed', input.command, input.seconds, input.log],
    );
  },

  /** Rattache les contrôles d'un commit à la PR suivie (et à sa tâche) : enregistrés avant que la PR existe. */
  async attachToPullRequest(projectId: string, sha: string, pullRequestId: string, taskId: string | null = null): Promise<void> {
    await pool.query(
      'UPDATE attested_checks SET pull_request_id = coalesce(pull_request_id, $3), task_id = coalesce(task_id, $4) WHERE project_id = $1 AND sha = $2 AND (pull_request_id IS NULL OR task_id IS NULL)',
      [projectId, sha, pullRequestId, taskId],
    );
  },

  /** Contrôles `running` d'une instance disparue ou bloqués au-delà du délai : passés en erreur (relançables). */
  async failStale(liveInstanceIds: string[], olderThanMinutes: number): Promise<AttestedCheck[]> {
    const { rows } = await pool.query<Row>(
      `UPDATE attested_checks SET status = 'error', error = 'contrôle interrompu (instance arrêtée ou délai dépassé)', finished_at = now()
       WHERE status = 'running' AND (instance_id IS NULL OR NOT (instance_id = ANY($1::text[])) OR coalesce(started_at, created_at) < now() - make_interval(mins => $2))
       RETURNING *`,
      [liveInstanceIds, olderThanMinutes],
    );
    return rows.map(toCheck);
  },
};
