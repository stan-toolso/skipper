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

export const riskService = {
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

  /** Niveau d'après les règles, pour le diff de `sha` depuis son point de divergence avec la base. */
  async assessRules(repoDir: string, baseBranch: string, sha: string, config: RiskConfig): Promise<RiskAssessment> {
    const base = baseBranch.replace(/^origin\//, '');
    const baseRef = await git(['rev-parse', '--verify', '-q', `origin/${base}`], repoDir).then((s) => s.trim(), () => base);
    const mergeBase = (await git(['merge-base', baseRef, sha], repoDir)).trim();
    return assessRisk(config, parseNumstat(await git(['diff', '--numstat', '-M', mergeBase, sha], repoDir)));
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
  async save(input: { pullRequestId: string; sha: string; level: RiskLevel; rulesLevel: RiskLevel | null; reviewerLevel: RiskLevel | null; reasons: string[] }): Promise<PullRequestRisk> {
    const { rows } = await pool.query<Row>(
      `INSERT INTO pull_request_risks (pull_request_id, sha, level, rules_level, reviewer_level, reasons, assessed_at) VALUES ($1, $2, $3, $4, $5, $6::jsonb, now())
       ON CONFLICT (pull_request_id) DO UPDATE SET level = EXCLUDED.level, rules_level = EXCLUDED.rules_level, reviewer_level = EXCLUDED.reviewer_level,
         reasons = EXCLUDED.reasons, assessed_at = now(),
         approval_asked_at = CASE WHEN pull_request_risks.sha = EXCLUDED.sha THEN pull_request_risks.approval_asked_at ELSE NULL END,
         sha = EXCLUDED.sha
       RETURNING *`,
      [input.pullRequestId, input.sha, input.level, input.rulesLevel, input.reviewerLevel, toJson(input.reasons)],
    );
    return toRisk(rows[0]);
  },

  /** Marque la demande d'accord faite pour ce commit ; false si elle l'était déjà (une seule demande par commit). */
  async markApprovalAsked(pullRequestId: string, sha: string): Promise<boolean> {
    const { rowCount } = await pool.query(`UPDATE pull_request_risks SET approval_asked_at = now() WHERE pull_request_id = $1 AND sha = $2 AND approval_asked_at IS NULL`, [pullRequestId, sha]);
    return (rowCount ?? 0) > 0;
  },
};
