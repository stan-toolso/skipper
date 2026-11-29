import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pool } from '../db/pool.js';
import { toJson } from '../db/json.js';
import { assessRisk, parseRiskConfig, RISK_FILE, type FileChange, type RiskAssessment, type RiskConfig, type RiskLevel } from './risk.js';

/**
 * Niveau de risque d'une PR suivie (lot 2, tâche 6d88a605) : règles du dépôt lues sur la branche de base (une PR ne
 * peut pas baisser son propre niveau), appliquées au diff du commit évalué depuis le point de divergence ; rangé dans
 * pull_request_risks avec le niveau du relecteur. Les calculs sont dans risk.ts (purs).
 */

const execFileAsync = promisify(execFile);
const git = async (args: string[], cwd: string) => (await execFileAsync('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 16 * 1024 * 1024 })).stdout;

export interface PullRequestRisk {
  pullRequestId: string;
  sha: string;
  level: RiskLevel;
  rulesLevel: RiskLevel | null;
  reviewerLevel: RiskLevel | null;
  reasons: string[];
  approvalAskedAt: Date | null;
  assessedAt: Date;
  /** Fichiers du diff évalué (disjoncteur). */
  files: string[];
  /** Délai d'opposition annoncé pour ce commit (échéance). */
  vetoUntil: Date | null;
  blockedAt: Date | null;
  blockedById: string | null;
  blockedReason: string | null;
  autoMergedAt: Date | null;
}

interface Row {
  pull_request_id: string;
  sha: string;
  level: number;
  rules_level: number | null;
  reviewer_level: number | null;
  reasons: string[] | null;
  approval_asked_at: Date | null;
  assessed_at: Date;
  files: string[] | null;
  veto_until: Date | null;
  blocked_at: Date | null;
  blocked_by_id: string | null;
  blocked_reason: string | null;
  auto_merged_at: Date | null;
}

const toRisk = (r: Row): PullRequestRisk => ({
  pullRequestId: r.pull_request_id,
  sha: r.sha,
  level: r.level as RiskLevel,
  rulesLevel: (r.rules_level ?? null) as RiskLevel | null,
  reviewerLevel: (r.reviewer_level ?? null) as RiskLevel | null,
  reasons: Array.isArray(r.reasons) ? r.reasons : [],
  approvalAskedAt: r.approval_asked_at,
  assessedAt: r.assessed_at,
  files: Array.isArray(r.files) ? r.files : [],
  vetoUntil: r.veto_until ?? null,
  blockedAt: r.blocked_at ?? null,
  blockedById: r.blocked_by_id ?? null,
  blockedReason: r.blocked_reason ?? null,
  autoMergedAt: r.auto_merged_at ?? null,
});

/** `git diff --numstat` → fichiers modifiés (renommages : le nouveau chemin). */
export function parseNumstat(text: string): FileChange[] {
  const out: FileChange[] = [];
  for (const line of text.split('\n')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(line);
    if (!m) continue;
    let file = m[3];
    const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(file);
    if (brace) file = `${brace[1]}${brace[3]}${brace[4]}`.replace(/\/\//g, '/');
    else if (file.includes(' => ')) file = file.split(' => ')[1];
    out.push({ path: file, added: m[1] === '-' ? null : Number(m[1]), deleted: m[2] === '-' ? null : Number(m[2]) });
  }
  return out;
}

/** Dernière décision de la politique de livraison pour une PR (affichée sur la PR). */
export interface PolicyState {
  pullRequestId: string;
  action: string;
  reason: string;
  until: Date | null;
  updatedAt: Date;
}

export const riskService = {
  /** Range la décision courante de la politique pour une PR (appelé seulement quand elle change). */
  async saveState(pullRequestId: string, action: string, reason: string, until: Date | null): Promise<void> {
    await pool.query(
      `INSERT INTO pull_request_policy_states (pull_request_id, action, reason, until, updated_at) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (pull_request_id) DO UPDATE SET action = EXCLUDED.action, reason = EXCLUDED.reason, until = EXCLUDED.until, updated_at = now()`,
      [pullRequestId, action, reason.slice(0, 500), until],
    );
  },

  async statesOf(ids: readonly string[]): Promise<Map<string, PolicyState>> {
    const out = new Map<string, PolicyState>();
    if (!ids.length) return out;
    const { rows } = await pool.query<{ pull_request_id: string; action: string; reason: string; until: Date | null; updated_at: Date }>(
      'SELECT * FROM pull_request_policy_states WHERE pull_request_id = ANY($1::uuid[])',
      [ids],
    );
    for (const r of rows) out.set(r.pull_request_id, { pullRequestId: r.pull_request_id, action: r.action, reason: r.reason, until: r.until, updatedAt: r.updated_at });
    return out;
  },

  /** Règles du dépôt sur la branche de base (`origin/<base>`, à défaut `<base>`) ; null : pas de fichier. Lève Error : fichier invalide. */
  async configFor(repoDir: string, baseBranch: string): Promise<RiskConfig | null> {
    const base = baseBranch.replace(/^origin\//, '');
    for (const rev of [`origin/${base}`, base]) {
      let text: string;
      try {
        text = await git(['show', `${rev}:${RISK_FILE}`], repoDir);
      } catch {
        continue;
      }
      return parseRiskConfig(text);
    }
    return null;
  },

  /** Fichiers modifiés par `sha` depuis son point de divergence avec la base. */
  async changes(repoDir: string, baseBranch: string, sha: string): Promise<FileChange[]> {
    const base = baseBranch.replace(/^origin\//, '');
    const baseRef = await git(['rev-parse', '--verify', '-q', `origin/${base}`], repoDir).then((s) => s.trim(), () => base);
    const mergeBase = (await git(['merge-base', baseRef, sha], repoDir)).trim();
    return parseNumstat(await git(['diff', '--numstat', '-M', mergeBase, sha], repoDir));
  },

  /** Niveau d'après les règles, pour le diff de `sha` depuis son point de divergence avec la base. */
  async assessRules(repoDir: string, baseBranch: string, sha: string, config: RiskConfig): Promise<RiskAssessment> {
    return assessRisk(config, await this.changes(repoDir, baseBranch, sha));
  },

  /** Dossiers remontés d'un niveau par le disjoncteur, encore actifs. */
  async activeBumpDirs(projectId: string): Promise<string[]> {
    const { rows } = await pool.query<{ path: string }>('SELECT DISTINCT path FROM risk_bumps WHERE project_id = $1 AND until > now()', [projectId]);
    return rows.map((r) => r.path);
  },

  /** Remonte les dossiers d'une PR rattachée à une régression ; renvoie le nombre de lignes ajoutées (0 : déjà fait). */
  async addBumps(projectId: string, taskId: string, pullRequestId: string, dirs: string[], until: Date): Promise<number> {
    if (!dirs.length) return 0;
    const { rowCount } = await pool.query(
      `INSERT INTO risk_bumps (project_id, path, task_id, pull_request_id, until) SELECT $1, unnest($2::text[]), $3, $4, $5 ON CONFLICT DO NOTHING`,
      [projectId, dirs, taskId, pullRequestId, until],
    );
    return rowCount ?? 0;
  },

  /**
   * PR fusionnées sans personne (auto_merged_at) dans la fenêtre, rattachées à une tâche de régression (étiquettes
   * `regression`, sans casse ni accents) par les livraisons qui les emportent (fusion : numéro de PR ; déploiement :
   * delivery_pull_requests). Une ligne par (tâche, PR).
   */
  async regressionsOfAutoMerges(projectId: string, sinceDays: number): Promise<Array<{ taskId: string; taskTitle: string; pullRequestId: string; files: string[] }>> {
    const { rows } = await pool.query<{ task_id: string; title: string; pull_request_id: string; files: string[] | null }>(
      `SELECT DISTINCT t.id task_id, t.title, r.pull_request_id, r.files
         FROM delivery_tasks dt
         JOIN tasks t ON t.id = dt.task_id
         JOIN deliveries d ON d.id = dt.delivery_id
         JOIN pull_requests p ON p.project_id = d.project_id
         JOIN pull_request_risks r ON r.pull_request_id = p.id AND r.auto_merged_at IS NOT NULL
        WHERE d.project_id = $1 AND t.created_at > now() - make_interval(days => $2)
          AND EXISTS (SELECT 1 FROM unnest(t.tags) tag WHERE translate(lower(tag), 'éèêë', 'eeee') = 'regression')
          AND (p.id IN (SELECT pull_request_id FROM delivery_pull_requests WHERE delivery_id = d.id) OR (d.kind = 'merge' AND d.pr_number = p.number))`,
      [projectId, sinceDays],
    );
    return rows.map((r) => ({ taskId: r.task_id, taskTitle: r.title, pullRequestId: r.pull_request_id, files: Array.isArray(r.files) ? r.files : [] }));
  },

  /** Fusions automatiques lancées dans la fenêtre. */
  async autoMergedCount(projectId: string, sinceDays: number): Promise<number> {
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) n FROM pull_request_risks r JOIN pull_requests p ON p.id = r.pull_request_id WHERE p.project_id = $1 AND r.auto_merged_at > now() - make_interval(days => $2)`,
      [projectId, sinceDays],
    );
    return Number(rows[0]?.n ?? 0);
  },

  /** Risques des PR ouvertes d'un projet (bilan : accords attendus, délais en cours, blocages). */
  async openOfProject(projectId: string): Promise<Array<PullRequestRisk & { number: number | null; title: string }>> {
    const { rows } = await pool.query<Row & { number: number | null; title: string }>(
      `SELECT r.*, p.number, p.title FROM pull_request_risks r JOIN pull_requests p ON p.id = r.pull_request_id WHERE p.project_id = $1 AND p.status = 'open'`,
      [projectId],
    );
    return rows.map((r) => ({ ...toRisk(r), number: r.number, title: r.title }));
  },

  /** Fusions automatiques depuis une date (bilan). */
  async autoMergedSince(projectId: string, since: Date): Promise<Array<{ number: number | null; title: string; level: number }>> {
    const { rows } = await pool.query<{ number: number | null; title: string; level: number }>(
      `SELECT p.number, p.title, r.level FROM pull_request_risks r JOIN pull_requests p ON p.id = r.pull_request_id WHERE p.project_id = $1 AND r.auto_merged_at >= $2 ORDER BY r.auto_merged_at`,
      [projectId, since],
    );
    return rows;
  },

  /** Annonce le délai d'opposition du commit ; false s'il l'était déjà (une annonce par commit). */
  async announceVeto(pullRequestId: string, sha: string, until: Date): Promise<boolean> {
    const { rowCount } = await pool.query(`UPDATE pull_request_risks SET veto_until = $3 WHERE pull_request_id = $1 AND sha = $2 AND veto_until IS NULL`, [pullRequestId, sha, until]);
    return (rowCount ?? 0) > 0;
  },

  /** Une personne bloque la fusion automatique de la PR (ce commit et les suivants, jusqu'au déblocage). */
  async block(pullRequestId: string, userId: string, reason: string | null): Promise<PullRequestRisk | null> {
    const { rows } = await pool.query<Row>(
      `UPDATE pull_request_risks SET blocked_at = now(), blocked_by_id = $2, blocked_reason = $3 WHERE pull_request_id = $1 RETURNING *`,
      [pullRequestId, userId, reason],
    );
    return rows[0] ? toRisk(rows[0]) : null;
  },

  async unblock(pullRequestId: string): Promise<PullRequestRisk | null> {
    const { rows } = await pool.query<Row>(`UPDATE pull_request_risks SET blocked_at = NULL, blocked_by_id = NULL, blocked_reason = NULL, veto_until = NULL WHERE pull_request_id = $1 RETURNING *`, [pullRequestId]);
    return rows[0] ? toRisk(rows[0]) : null;
  },

  async markAutoMerged(pullRequestId: string): Promise<void> {
    await pool.query('UPDATE pull_request_risks SET auto_merged_at = now() WHERE pull_request_id = $1', [pullRequestId]);
  },

  async get(pullRequestId: string): Promise<PullRequestRisk | null> {
    const { rows } = await pool.query<Row>('SELECT * FROM pull_request_risks WHERE pull_request_id = $1', [pullRequestId]);
    return rows[0] ? toRisk(rows[0]) : null;
  },

  async getMany(ids: readonly string[]): Promise<Map<string, PullRequestRisk>> {
    const out = new Map<string, PullRequestRisk>();
    if (!ids.length) return out;
    const { rows } = await pool.query<Row>('SELECT * FROM pull_request_risks WHERE pull_request_id = ANY($1::uuid[])', [ids]);
    for (const r of rows) out.set(r.pull_request_id, toRisk(r));
    return out;
  },

  /** Range le niveau du commit ; un nouveau commit remet à zéro la demande d'accord. */
  async save(input: { pullRequestId: string; sha: string; level: RiskLevel; rulesLevel: RiskLevel | null; reviewerLevel: RiskLevel | null; reasons: string[]; files?: string[] }): Promise<PullRequestRisk> {
    const { rows } = await pool.query<Row>(
      `INSERT INTO pull_request_risks (pull_request_id, sha, level, rules_level, reviewer_level, reasons, files, assessed_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, now())
       ON CONFLICT (pull_request_id) DO UPDATE SET level = EXCLUDED.level, rules_level = EXCLUDED.rules_level, reviewer_level = EXCLUDED.reviewer_level,
         reasons = EXCLUDED.reasons, files = EXCLUDED.files, assessed_at = now(),
         approval_asked_at = CASE WHEN pull_request_risks.sha = EXCLUDED.sha THEN pull_request_risks.approval_asked_at ELSE NULL END,
         veto_until = CASE WHEN pull_request_risks.sha = EXCLUDED.sha THEN pull_request_risks.veto_until ELSE NULL END,
         sha = EXCLUDED.sha
       RETURNING *`,
      [input.pullRequestId, input.sha, input.level, input.rulesLevel, input.reviewerLevel, toJson(input.reasons), toJson((input.files ?? []).slice(0, 500))],
    );
    return toRisk(rows[0]);
  },

  /** Marque la demande d'accord faite pour ce commit ; false si elle l'était déjà (une seule demande par commit). */
  async markApprovalAsked(pullRequestId: string, sha: string): Promise<boolean> {
    const { rowCount } = await pool.query(`UPDATE pull_request_risks SET approval_asked_at = now() WHERE pull_request_id = $1 AND sha = $2 AND approval_asked_at IS NULL`, [pullRequestId, sha]);
    return (rowCount ?? 0) > 0;
  },
};
