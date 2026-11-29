import { pool } from '../db/pool.js';

/** Résultat du contrôle attesté d'un commit (table attested_checks, voir attestedChecks.ts). */
export type AttestedCheckStatus = 'running' | 'passed' | 'failed' | 'error';
export type AttestedCheckSource = 'skipper' | 'pr_open';

export interface AttestedCheck {
  id: string;
  projectId: string;
  sha: string;
  branch: string | null;
  pullRequestId: string | null;
  status: AttestedCheckStatus;
  source: AttestedCheckSource;
  command: string | null;
  seconds: number | null;
  /** Fin de la sortie (échec ou erreur). */
  log: string | null;
  /** Le contrôle n'a pas pu s'exécuter (dossier, git, configuration). */
  error: string | null;
  attempts: number;
  instanceId: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

interface Row {
  id: string;
  project_id: string;
  sha: string;
  branch: string | null;
  pull_request_id: string | null;
  status: AttestedCheckStatus;
  source: AttestedCheckSource;
  command: string | null;
  seconds: number | null;
  log: string | null;
  error: string | null;
  attempts: number;
  instance_id: string | null;
  created_at: Date;
  finished_at: Date | null;
}

const toCheck = (r: Row): AttestedCheck => ({
  id: r.id,
  projectId: r.project_id,
  sha: r.sha,
  branch: r.branch,
  pullRequestId: r.pull_request_id,
  status: r.status,
  source: r.source,
  command: r.command,
  seconds: r.seconds,
  log: r.log,
  error: r.error,
  attempts: r.attempts,
  instanceId: r.instance_id,
  createdAt: r.created_at,
  finishedAt: r.finished_at,
});

export const attestedCheckRepository = {
  async find(projectId: string, sha: string): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>('SELECT * FROM attested_checks WHERE project_id = $1 AND sha = $2', [projectId, sha]);
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Dernier contrôle d'une PR suivie (tous commits confondus). */
  async latestForPullRequest(pullRequestId: string): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>('SELECT * FROM attested_checks WHERE pull_request_id = $1 ORDER BY created_at DESC LIMIT 1', [pullRequestId]);
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Derniers contrôles de plusieurs PR (chargeur groupé). */
  async latestForPullRequests(ids: readonly string[]): Promise<Map<string, AttestedCheck>> {
    const out = new Map<string, AttestedCheck>();
    if (!ids.length) return out;
    const { rows } = await pool.query<Row>('SELECT DISTINCT ON (pull_request_id) * FROM attested_checks WHERE pull_request_id = ANY($1::uuid[]) ORDER BY pull_request_id, created_at DESC', [ids]);
    for (const r of rows) out.set(r.pull_request_id!, toCheck(r));
    return out;
  },

  /** Contrôles en échec d'une PR (commits distincts) : borne les messages envoyés au développeur. */
  async failedCount(pullRequestId: string): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(`SELECT count(*) n FROM attested_checks WHERE pull_request_id = $1 AND status = 'failed'`, [pullRequestId]);
    return Number(rows[0]?.n ?? 0);
  },

  /**
   * Réserve le contrôle d'un commit : crée la ligne `running`, ou relance une ligne en erreur (tentative suivante).
   * Null si le commit est déjà contrôlé ou en cours (autre passage, autre instance).
   */
  async claim(input: { projectId: string; sha: string; branch: string | null; pullRequestId: string | null; command: string; instanceId: string | null }): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>(
      `INSERT INTO attested_checks (project_id, sha, branch, pull_request_id, status, command, instance_id) VALUES ($1, $2, $3, $4, 'running', $5, $6)
       ON CONFLICT (project_id, sha) DO UPDATE SET status = 'running', attempts = attested_checks.attempts + 1, command = EXCLUDED.command,
         instance_id = EXCLUDED.instance_id, error = NULL, log = NULL, seconds = NULL, finished_at = NULL, created_at = now(),
         pull_request_id = coalesce(EXCLUDED.pull_request_id, attested_checks.pull_request_id)
       WHERE attested_checks.status = 'error'
       RETURNING *`,
      [input.projectId, input.sha, input.branch, input.pullRequestId, input.command, input.instanceId],
    );
    return rows[0] ? toCheck(rows[0]) : null;
  },

  async finish(id: string, result: { status: Exclude<AttestedCheckStatus, 'running'>; seconds?: number | null; log?: string | null; error?: string | null }): Promise<AttestedCheck | null> {
    const { rows } = await pool.query<Row>(
      `UPDATE attested_checks SET status = $2, seconds = $3, log = $4, error = $5, finished_at = now() WHERE id = $1 RETURNING *`,
      [id, result.status, result.seconds ?? null, result.log ?? null, result.error ?? null],
    );
    return rows[0] ? toCheck(rows[0]) : null;
  },

  /** Résultat du contrôle de pr_open (dossier propre, même commit) : enregistré sans écraser un contrôle déjà là. */
  async recordFromPrOpen(input: { projectId: string; sha: string; branch: string | null; command: string; passed: boolean; seconds: number; log: string | null }): Promise<void> {
    await pool.query(
      `INSERT INTO attested_checks (project_id, sha, branch, status, source, command, seconds, log, finished_at) VALUES ($1, $2, $3, $4, 'pr_open', $5, $6, $7, now())
       ON CONFLICT (project_id, sha) DO NOTHING`,
      [input.projectId, input.sha, input.branch, input.passed ? 'passed' : 'failed', input.command, input.seconds, input.log],
    );
  },

  /** Rattache les contrôles d'un commit à la PR suivie (enregistrés par pr_open avant que la PR existe). */
  async attachToPullRequest(projectId: string, sha: string, pullRequestId: string): Promise<void> {
    await pool.query('UPDATE attested_checks SET pull_request_id = $3 WHERE project_id = $1 AND sha = $2 AND pull_request_id IS NULL', [projectId, sha, pullRequestId]);
  },

  /** Contrôles `running` d'une instance disparue ou bloqués au-delà du délai : passés en erreur (relançables). */
  async failStale(liveInstanceIds: string[], olderThanMinutes: number): Promise<number> {
    const { rowCount } = await pool.query(
      `UPDATE attested_checks SET status = 'error', error = 'contrôle interrompu (instance arrêtée ou délai dépassé)', finished_at = now()
       WHERE status = 'running' AND (instance_id IS NULL OR NOT (instance_id = ANY($1::text[])) OR created_at < now() - make_interval(mins => $2))`,
      [liveInstanceIds, olderThanMinutes],
    );
    return rowCount ?? 0;
  },
};
