import { pool } from '../db/pool.js';
import { toJson } from '../db/json.js';
import type { DeliveryPolicy, DeliveryPolicyMode, DeliveryPolicyRule } from './policy.js';
import type { Delivery, DeliveryKind, DeliveryStatus, DeliveryStep, DeployConfig, DeployConfigInput } from './types.js';

interface PolicyRow {
  project_id: string;
  rules: DeliveryPolicyRule[] | null;
  default_mode: string | null;
  review_all: boolean | null;
  max_auto_level: number | null;
  auto_deploy: boolean | null;
  auto_deploy_suspended_at: Date | null;
  auto_deploy_suspended_reason: string | null;
  veto_max_level: number | null;
  veto_minutes: number | null;
  veto_hours: string | null;
  veto_suspended_at: Date | null;
  veto_suspended_reason: string | null;
  daily_digest: boolean | null;
  merge_user_id: string | null;
  updated_at: Date;
}

const toPolicy = (r: PolicyRow): DeliveryPolicy => ({
  projectId: r.project_id,
  rules: Array.isArray(r.rules) ? r.rules : [],
  defaultMode: r.default_mode === 'auto_merge' ? 'auto_merge' : 'manual',
  reviewAll: Boolean(r.review_all),
  maxAutoLevel: r.max_auto_level ?? null,
  autoDeploy: Boolean(r.auto_deploy),
  autoDeploySuspendedAt: r.auto_deploy_suspended_at ?? null,
  autoDeploySuspendedReason: r.auto_deploy_suspended_reason ?? null,
  vetoMaxLevel: r.veto_max_level ?? null,
  vetoMinutes: r.veto_minutes ?? 30,
  vetoHours: r.veto_hours ?? '9-19',
  vetoSuspendedAt: r.veto_suspended_at ?? null,
  vetoSuspendedReason: r.veto_suspended_reason ?? null,
  dailyDigest: Boolean(r.daily_digest),
  mergeUserId: r.merge_user_id,
  updatedAt: r.updated_at,
});

interface Row {
  id: string;
  project_id: string;
  kind: DeliveryKind;
  status: DeliveryStatus;
  requested_by_id: string | null;
  joined_by_ids: string[] | null;
  session_id: string | null;
  worksession_id: string | null;
  task_id: string | null;
  branch: string | null;
  pr_number: number | null;
  pr_url: string | null;
  sha: string | null;
  steps: DeliveryStep[] | null;
  output: string | null;
  error: string | null;
  instance_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export const toDelivery = (r: Row): Delivery => ({
  id: r.id,
  projectId: r.project_id,
  kind: r.kind,
  status: r.status,
  requestedById: r.requested_by_id,
  joinedByIds: r.joined_by_ids ?? [],
  sessionId: r.session_id,
  worksessionId: r.worksession_id,
  taskId: r.task_id,
  branch: r.branch,
  prNumber: r.pr_number,
  prUrl: r.pr_url,
  sha: r.sha,
  steps: r.steps ?? [],
  output: r.output,
  error: r.error,
  instanceId: r.instance_id,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

interface ConfigRow {
  project_id: string;
  vault_item: string;
  command: string;
  branch: string | null;
  timeout_minutes: number;
  verify_command: string | null;
  verify_minutes: number | null;
  rollback_command: string | null;
  updated_by_id: string | null;
  updated_at: Date;
}
const toConfig = (r: ConfigRow): DeployConfig => ({
  projectId: r.project_id,
  vaultItem: r.vault_item,
  command: r.command,
  branch: r.branch,
  timeoutMinutes: r.timeout_minutes,
  verifyCommand: r.verify_command ?? null,
  verifyMinutes: r.verify_minutes ?? 10,
  rollbackCommand: r.rollback_command ?? null,
  updatedById: r.updated_by_id,
  updatedAt: r.updated_at,
});

/** Erreur d'unicité PostgreSQL (verrou d'un index partiel). */
export const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === '23505';

export interface NewDelivery {
  projectId: string;
  kind: DeliveryKind;
  status: DeliveryStatus;
  requestedById: string | null;
  sessionId?: string | null;
  worksessionId?: string | null;
  taskId?: string | null;
  branch?: string | null;
  instanceId?: string | null;
  steps?: DeliveryStep[];
  /** Commit livré ou déployé, connu dès la création (déploiement déclaré). */
  sha?: string | null;
}

export type DeliveryPatch = Partial<Pick<Delivery, 'status' | 'sessionId' | 'taskId' | 'branch' | 'prNumber' | 'prUrl' | 'sha' | 'output' | 'error' | 'startedAt' | 'finishedAt'>>;

const COLUMNS: Record<keyof DeliveryPatch, string> = {
  status: 'status',
  sessionId: 'session_id',
  taskId: 'task_id',
  branch: 'branch',
  prNumber: 'pr_number',
  prUrl: 'pr_url',
  sha: 'sha',
  output: 'output',
  error: 'error',
  startedAt: 'started_at',
  finishedAt: 'finished_at',
};

export const deliveryRepository = {
  async create(d: NewDelivery): Promise<Delivery> {
    const running = d.status === 'running';
    // Une livraison créée déjà terminée (déploiement déclaré) commence et finit maintenant.
    const finished = !running && d.status !== 'queued';
    const { rows } = await pool.query<Row>(
      `INSERT INTO deliveries (project_id, kind, status, requested_by_id, session_id, worksession_id, task_id, branch, instance_id, steps, sha, started_at, finished_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, ${running || finished ? 'now()' : 'NULL'}, ${finished ? 'now()' : 'NULL'}) RETURNING *`,
      [d.projectId, d.kind, d.status, d.requestedById, d.sessionId ?? null, d.worksessionId ?? null, d.taskId ?? null, d.branch ?? null, d.instanceId ?? null, toJson(d.steps ?? []), d.sha ?? null],
    );
    return toDelivery(rows[0]);
  },

  async get(id: string): Promise<Delivery | null> {
    const { rows } = await pool.query<Row>('SELECT * FROM deliveries WHERE id = $1', [id]);
    return rows[0] ? toDelivery(rows[0]) : null;
  },

  async list(filter: { projectId?: string; worksessionId?: string; taskId?: string; kind?: DeliveryKind; limit?: number }): Promise<Delivery[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      args.push(v);
      where.push(sql.replace('?', `$${args.length}`));
    };
    if (filter.projectId) add('project_id = ?', filter.projectId);
    if (filter.worksessionId) add('worksession_id = ?', filter.worksessionId);
    if (filter.taskId) add('task_id = ?', filter.taskId);
    if (filter.kind) add('kind = ?', filter.kind);
    args.push(Math.min(Math.max(filter.limit ?? 50, 1), 500));
    const { rows } = await pool.query<Row>(`SELECT * FROM deliveries ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT $${args.length}`, args);
    return rows.map(toDelivery);
  },

  /** Met à jour une livraison encore active (une livraison annulée ou finie ne change plus) ; null si elle ne l'est plus. */
  async updateActive(id: string, patch: DeliveryPatch): Promise<Delivery | null> {
    const keys = (Object.keys(patch) as (keyof DeliveryPatch)[]).filter((k) => patch[k] !== undefined);
    if (!keys.length) return this.get(id);
    const sets = keys.map((k, i) => `${COLUMNS[k]} = $${i + 2}`);
    const { rows } = await pool.query<Row>(`UPDATE deliveries SET ${sets.join(', ')} WHERE id = $1 AND status IN ('queued', 'running') RETURNING *`, [id, ...keys.map((k) => patch[k])]);
    return rows[0] ? toDelivery(rows[0]) : null;
  },

  async appendStep(id: string, step: DeliveryStep): Promise<void> {
    await pool.query(`UPDATE deliveries SET steps = steps || $2::jsonb WHERE id = $1`, [id, toJson([step])]);
  },

  /** Déploiement en attente du projet (le lot suivant), s'il y en a un. */
  async queuedDeploy(projectId: string): Promise<Delivery | null> {
    const { rows } = await pool.query<Row>(`SELECT * FROM deliveries WHERE project_id = $1 AND kind = 'deploy' AND status = 'queued'`, [projectId]);
    return rows[0] ? toDelivery(rows[0]) : null;
  },

  async runningDeploy(projectId: string): Promise<Delivery | null> {
    const { rows } = await pool.query<Row>(`SELECT * FROM deliveries WHERE project_id = $1 AND kind = 'deploy' AND status = 'running'`, [projectId]);
    return rows[0] ? toDelivery(rows[0]) : null;
  },

  /** Ajoute une personne au lot en attente (sans doublon). */
  async join(id: string, userId: string): Promise<Delivery | null> {
    const { rows } = await pool.query<Row>(
      `UPDATE deliveries SET joined_by_ids = CASE WHEN requested_by_id = $2 OR $2 = ANY(joined_by_ids) THEN joined_by_ids ELSE array_append(joined_by_ids, $2) END
        WHERE id = $1 AND status = 'queued' RETURNING *`,
      [id, userId],
    );
    return rows[0] ? toDelivery(rows[0]) : null;
  },

  /**
   * Passe le déploiement en attente du projet en cours, si aucun autre ne l'est : l'index unique partiel
   * `deliveries_deploy_running_idx` garantit qu'il n'y en a jamais deux (verrou par projet, entre instances).
   */
  async startQueuedDeploy(projectId: string, instanceId: string): Promise<Delivery | null> {
    try {
      const { rows } = await pool.query<Row>(
        `UPDATE deliveries SET status = 'running', started_at = now(), instance_id = $2
          WHERE id = (SELECT id FROM deliveries WHERE project_id = $1 AND kind = 'deploy' AND status = 'queued' LIMIT 1)
            AND NOT EXISTS (SELECT 1 FROM deliveries WHERE project_id = $1 AND kind = 'deploy' AND status = 'running')
          RETURNING *`,
        [projectId, instanceId],
      );
      return rows[0] ? toDelivery(rows[0]) : null;
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  },

  /** Termine une livraison en cours (statut final), sauf si elle a été annulée entre-temps. */
  async finish(id: string, status: DeliveryStatus, patch: DeliveryPatch = {}): Promise<Delivery | null> {
    return this.updateActive(id, { ...patch, status, finishedAt: new Date() });
  },

  /** Livraisons en cours menées par une instance qui n'est plus vivante : marquées en échec ; renvoie leurs projets. */
  async failOrphans(liveInstanceIds: string[], message: string): Promise<{ id: string; projectId: string; kind: DeliveryKind; sessionId: string | null }[]> {
    const { rows } = await pool.query<{ id: string; project_id: string; kind: DeliveryKind; session_id: string | null }>(
      `UPDATE deliveries SET status = 'failed', error = $2, finished_at = now(),
              steps = steps || jsonb_build_array(jsonb_build_object('at', now(), 'message', $2::text, 'level', 'error'))
        WHERE status = 'running' AND (instance_id IS NULL OR NOT (instance_id = ANY($1::uuid[])))
        RETURNING id, project_id, kind, session_id`,
      [liveInstanceIds, message],
    );
    return rows.map((r) => ({ id: r.id, projectId: r.project_id, kind: r.kind, sessionId: r.session_id }));
  },

  /** Projets qui ont un déploiement en attente. */
  async projectsWithQueuedDeploy(): Promise<string[]> {
    const { rows } = await pool.query<{ project_id: string }>(`SELECT DISTINCT project_id FROM deliveries WHERE kind = 'deploy' AND status = 'queued'`);
    return rows.map((r) => r.project_id);
  },

  /** Pull requests du projet déjà emportées par un déploiement réussi (annoncées une seule fois). */
  async deployedPullRequestIds(projectId: string): Promise<Set<string>> {
    const { rows } = await pool.query<{ pull_request_id: string }>(
      `SELECT DISTINCT dp.pull_request_id FROM delivery_pull_requests dp JOIN deliveries d ON d.id = dp.delivery_id
        WHERE d.project_id = $1 AND d.kind = 'deploy' AND d.status = 'succeeded'`,
      [projectId],
    );
    return new Set(rows.map((r) => r.pull_request_id));
  },

  /** Date du premier déploiement réussi du projet (null : aucun encore). */
  async firstDeployAt(projectId: string): Promise<Date | null> {
    const { rows } = await pool.query<{ at: Date | null }>(`SELECT min(created_at) AS at FROM deliveries WHERE project_id = $1 AND kind = 'deploy' AND status = 'succeeded'`, [projectId]);
    return rows[0]?.at ?? null;
  },

  /** Pull requests emportées par un déploiement. */
  async linkPullRequests(deliveryId: string, pullRequestIds: string[]): Promise<void> {
    if (!pullRequestIds.length) return;
    await pool.query(`INSERT INTO delivery_pull_requests (delivery_id, pull_request_id) SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`, [deliveryId, pullRequestIds]);
  },

  /** Politique de livraison d'un projet (null : aucune, tout est manuel). */
  async getPolicy(projectId: string): Promise<DeliveryPolicy | null> {
    const { rows } = await pool.query<PolicyRow>('SELECT * FROM delivery_policies WHERE project_id = $1', [projectId]);
    return rows[0] ? toPolicy(rows[0]) : null;
  },

  /** Projets dont la politique fait travailler Skipper : une règle ou le mode par défaut en fusion automatique, ou la relecture de toutes les PR. */
  async autoMergeProjects(): Promise<DeliveryPolicy[]> {
    const { rows } = await pool.query<PolicyRow>(`SELECT * FROM delivery_policies WHERE rules @> '[{"mode": "auto_merge"}]'::jsonb OR default_mode = 'auto_merge' OR review_all OR daily_digest`);
    return rows.map(toPolicy);
  },

  /** Enregistre la politique ; réenregistrer réarme la mise en production automatique et le délai d'opposition suspendus. */
  async setPolicy(
    projectId: string,
    rules: DeliveryPolicyRule[],
    mergeUserId: string,
    opts: { defaultMode?: DeliveryPolicyMode; reviewAll?: boolean; maxAutoLevel?: number | null; autoDeploy?: boolean; vetoMaxLevel?: number | null; vetoMinutes?: number; vetoHours?: string; dailyDigest?: boolean } = {},
  ): Promise<DeliveryPolicy> {
    const { rows } = await pool.query<PolicyRow>(
      `INSERT INTO delivery_policies (project_id, rules, merge_user_id, default_mode, review_all, max_auto_level, auto_deploy, veto_max_level, veto_minutes, veto_hours, daily_digest, updated_at)
       VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
       ON CONFLICT (project_id) DO UPDATE SET rules = EXCLUDED.rules, merge_user_id = EXCLUDED.merge_user_id, default_mode = EXCLUDED.default_mode, review_all = EXCLUDED.review_all,
         max_auto_level = EXCLUDED.max_auto_level, auto_deploy = EXCLUDED.auto_deploy, auto_deploy_suspended_at = NULL, auto_deploy_suspended_reason = NULL,
         veto_max_level = EXCLUDED.veto_max_level, veto_minutes = EXCLUDED.veto_minutes, veto_hours = EXCLUDED.veto_hours, veto_suspended_at = NULL, veto_suspended_reason = NULL,
         daily_digest = EXCLUDED.daily_digest, updated_at = now()
       RETURNING *`,
      [projectId, toJson(rules), mergeUserId, opts.defaultMode ?? 'manual', Boolean(opts.reviewAll), opts.maxAutoLevel ?? null, Boolean(opts.autoDeploy), opts.vetoMaxLevel ?? null, opts.vetoMinutes ?? 30, opts.vetoHours ?? '9-19', Boolean(opts.dailyDigest)],
    );
    return toPolicy(rows[0]);
  },

  /** Suspend le délai d'opposition (disjoncteur) ; false si il l'était déjà. */
  async suspendVeto(projectId: string, reason: string): Promise<boolean> {
    const { rowCount } = await pool.query(`UPDATE delivery_policies SET veto_suspended_at = now(), veto_suspended_reason = $2 WHERE project_id = $1 AND veto_suspended_at IS NULL`, [projectId, reason]);
    return (rowCount ?? 0) > 0;
  },

  /** Réserve le bilan du jour (une seule instance, une seule fois par jour) ; false s'il est déjà fait. */
  async claimDigest(projectId: string, day: string): Promise<boolean> {
    const { rowCount } = await pool.query(`UPDATE delivery_policies SET last_digest_on = $2::date WHERE project_id = $1 AND daily_digest AND (last_digest_on IS NULL OR last_digest_on < $2::date)`, [projectId, day]);
    return (rowCount ?? 0) > 0;
  },

  /** Suspend la mise en production automatique du projet (retour arrière) ; false si elle l'était déjà. */
  async suspendAutoDeploy(projectId: string, reason: string): Promise<boolean> {
    const { rowCount } = await pool.query(
      `UPDATE delivery_policies SET auto_deploy_suspended_at = now(), auto_deploy_suspended_reason = $2 WHERE project_id = $1 AND auto_deploy_suspended_at IS NULL`,
      [projectId, reason],
    );
    return (rowCount ?? 0) > 0;
  },

  /** Commit du dernier déploiement réussi du projet avant `beforeId` (retour arrière). */
  async previousDeployedSha(projectId: string, beforeId: string): Promise<string | null> {
    const { rows } = await pool.query<{ sha: string }>(
      `SELECT sha FROM deliveries WHERE project_id = $1 AND kind = 'deploy' AND status = 'succeeded' AND sha IS NOT NULL AND id <> $2
         AND coalesce(finished_at, created_at) < (SELECT coalesce(started_at, created_at) FROM deliveries WHERE id = $2)
       ORDER BY coalesce(finished_at, created_at) DESC LIMIT 1`,
      [projectId, beforeId],
    );
    return rows[0]?.sha ?? null;
  },

  async deletePolicy(projectId: string): Promise<void> {
    await pool.query('DELETE FROM delivery_policies WHERE project_id = $1', [projectId]);
  },

  async getConfig(projectId: string): Promise<DeployConfig | null> {
    const { rows } = await pool.query<ConfigRow>('SELECT * FROM deploy_configs WHERE project_id = $1', [projectId]);
    return rows[0] ? toConfig(rows[0]) : null;
  },

  async setConfig(projectId: string, input: DeployConfigInput, userId: string): Promise<DeployConfig> {
    const { rows } = await pool.query<ConfigRow>(
      `INSERT INTO deploy_configs (project_id, vault_item, command, branch, timeout_minutes, verify_command, verify_minutes, rollback_command, updated_by_id, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
       ON CONFLICT (project_id) DO UPDATE SET vault_item = EXCLUDED.vault_item, command = EXCLUDED.command, branch = EXCLUDED.branch,
         timeout_minutes = EXCLUDED.timeout_minutes, verify_command = EXCLUDED.verify_command, verify_minutes = EXCLUDED.verify_minutes,
         rollback_command = EXCLUDED.rollback_command, updated_by_id = EXCLUDED.updated_by_id, updated_at = now()
       RETURNING *`,
      [projectId, input.vaultItem, input.command, input.branch ?? null, input.timeoutMinutes ?? 30, input.verifyCommand ?? null, input.verifyMinutes ?? 10, input.rollbackCommand ?? null, userId],
    );
    return toConfig(rows[0]);
  },

  async deleteConfig(projectId: string): Promise<void> {
    await pool.query('DELETE FROM deploy_configs WHERE project_id = $1', [projectId]);
  },
};
