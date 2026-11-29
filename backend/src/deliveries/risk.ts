/**
 * Niveau de risque d'une pull request (livraison autonome, lot 2, tâche 6d88a605) — pur, sans dépendance : testé.
 *
 * Deux sources, le plus haut l'emporte, et l'auteur ne peut pas le baisser :
 * - les règles du dépôt, `.skipper/risk.json` **de la branche de base** (chemins sensibles → niveau minimal, taille du
 *   diff applicatif → niveau) ;
 * - le jugement du relecteur, dernière ligne « Niveau de risque : N — raison » de son rapport.
 *
 * Niveaux : 0 routine (texte, affichage, admin, logs, tests), 1 visible (écran ou parcours vu par tous), 2 sensible
 * (migration, authentification, paiement, prompts…), 3 décision (prix, offre, e-mail de masse, données de plusieurs
 * utilisateurs, infrastructure, accès). La politique de livraison fusionne d'elle-même jusqu'à `maxAutoLevel`.
 */

export const RISK_FILE = '.skipper/risk.json';
export type RiskLevel = 0 | 1 | 2 | 3;
export const RISK_LABELS: Record<RiskLevel, string> = { 0: 'routine', 1: 'visible', 2: 'sensible', 3: 'décision' };

export interface RiskRule {
  /** Motifs de chemins (glob : `*` dans un segment, `**` sur plusieurs, `?` un caractère), relatifs à la racine du dépôt. */
  paths: string[];
  level: RiskLevel;
  /** Pourquoi (« migration SQL »), repris dans les raisons du niveau. */
  reason: string;
}

export interface RiskConfig {
  rules: RiskRule[];
  /** Fichiers qui ne comptent pas dans la taille du diff (tests, build commité, docs). */
  ignore: string[];
  /** Seuils de taille : au-delà de `lines` lignes applicatives ajoutées + retirées, au moins `level`. */
  size: { lines: number; level: RiskLevel }[];
}

export interface FileChange {
  path: string;
  /** Lignes ajoutées / retirées (null : fichier binaire). */
  added: number | null;
  deleted: number | null;
}

export interface RiskAssessment {
  level: RiskLevel;
  reasons: string[];
}

const MAX_RULES = 100;

const isLevel = (v: unknown): v is RiskLevel => v === 0 || v === 1 || v === 2 || v === 3;

/** Lit `.skipper/risk.json`. Lève Error avec un message lisible si le contenu est invalide. */
export function parseRiskConfig(text: string): RiskConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${RISK_FILE} n'est pas un JSON valide : ${(err as Error).message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${RISK_FILE} doit contenir un objet`);
  const o = raw as Record<string, unknown>;
  const strings = (v: unknown, what: string): string[] => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.some((s) => typeof s !== 'string' || !s.trim())) throw new Error(`${RISK_FILE} : « ${what} » est une liste de motifs de chemins`);
    return (v as string[]).map((s) => s.trim());
  };
  if (o.rules !== undefined && !Array.isArray(o.rules)) throw new Error(`${RISK_FILE} : « rules » est une liste`);
  const rules = ((o.rules as unknown[]) ?? []).map((r, i) => {
    if (!r || typeof r !== 'object') throw new Error(`${RISK_FILE} : règle ${i + 1} invalide`);
    const rule = r as Record<string, unknown>;
    if (!isLevel(rule.level)) throw new Error(`${RISK_FILE} : règle ${i + 1}, « level » vaut 0, 1, 2 ou 3`);
    const paths = strings(rule.paths, `rules[${i}].paths`);
    if (!paths.length) throw new Error(`${RISK_FILE} : règle ${i + 1} sans « paths »`);
    return { paths, level: rule.level, reason: typeof rule.reason === 'string' && rule.reason.trim() ? rule.reason.trim() : paths.join(', ') };
  });
  if (rules.length > MAX_RULES) throw new Error(`${RISK_FILE} : au plus ${MAX_RULES} règles`);
  if (o.size !== undefined && !Array.isArray(o.size)) throw new Error(`${RISK_FILE} : « size » est une liste de { lines, level }`);
  const size = ((o.size as unknown[]) ?? []).map((s, i) => {
    const t = (s ?? {}) as Record<string, unknown>;
    if (typeof t.lines !== 'number' || !Number.isFinite(t.lines) || t.lines < 1 || !isLevel(t.level)) throw new Error(`${RISK_FILE} : seuil de taille ${i + 1} invalide ({ "lines": 200, "level": 1 })`);
    return { lines: Math.round(t.lines), level: t.level };
  });
  return { rules, ignore: strings(o.ignore, 'ignore'), size };
}

const globCache = new Map<string, RegExp>();

/** Motif glob → expression régulière ancrée (`**` traverse les dossiers, `*` et `?` non). Un motif sans « / » vaut partout. */
export function globToRegExp(glob: string): RegExp {
  const cached = globCache.get(glob);
  if (cached) return cached;
  let g = glob.replace(/^\.\//, '');
  if (!g.includes('/')) g = `**/${g}`;
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  const out = new RegExp(`^${re}$`);
  globCache.set(glob, out);
  return out;
}

export const matchesAny = (path: string, globs: string[]) => globs.some((g) => globToRegExp(g).test(path));

/** Niveau d'après les règles du dépôt et la taille du diff applicatif. */
export function assessRisk(config: RiskConfig, files: FileChange[]): RiskAssessment {
  let level: RiskLevel = 0;
  const reasons: string[] = [];
  for (const rule of config.rules) {
    const hits = files.filter((f) => matchesAny(f.path, rule.paths));
    if (!hits.length) continue;
    if (rule.level > level) level = rule.level;
    if (rule.level > 0) reasons.push(`${rule.reason} (niveau ${rule.level} : ${hits.slice(0, 3).map((f) => f.path).join(', ')}${hits.length > 3 ? `, +${hits.length - 3}` : ''})`);
  }
  const lines = files.filter((f) => !matchesAny(f.path, config.ignore)).reduce((n, f) => n + (f.added ?? 0) + (f.deleted ?? 0), 0);
  const bySize = [...config.size].sort((a, b) => b.lines - a.lines).find((s) => lines > s.lines);
  if (bySize) {
    if (bySize.level > level) level = bySize.level;
    if (bySize.level > 0) reasons.push(`${lines} lignes applicatives modifiées (> ${bySize.lines} : niveau ${bySize.level})`);
  }
  return { level, reasons };
}

/** Niveau rendu par le relecteur : ligne « Niveau de risque : N — raison » (la dernière s'il y en a plusieurs). */
export function reviewRiskLevel(report: string | null | undefined): { level: RiskLevel; reason: string } | null {
  const matches = [...(report ?? '').matchAll(/niveau de risque[ \t]*\**[ \t]*:[ \t]*\**[ \t]*([0-3])\b\**[ \t]*(?:[—–:-][ \t]*)?(.*)$/gim)];
  const last = matches.at(-1);
  if (!last) return null;
  return { level: Number(last[1]) as RiskLevel, reason: last[2].replace(/\*+/g, '').trim() };
}

/** Le plus haut des deux, avec les raisons de chacun. */
export function combineRisk(rules: RiskAssessment | null, reviewer: { level: RiskLevel; reason: string } | null): RiskAssessment | null {
  if (!rules && !reviewer) return null;
  const level = Math.max(rules?.level ?? 0, reviewer?.level ?? 0) as RiskLevel;
  const reasons = [...(rules?.reasons ?? [])];
  if (reviewer) reasons.push(`relecteur : niveau ${reviewer.level}${reviewer.reason ? ` — ${reviewer.reason}` : ''}`);
  return { level, reasons };
}

/** Consigne ajoutée au relecteur d'une relecture automatique : la ligne de niveau à rendre. */
export const REVIEW_RISK_INSTRUCTION = [
  "Termine ton rapport par une ligne « Niveau de risque : N — raison », N étant l'impact de la PR une fois en production :",
  '0 routine (texte, affichage, admin, logs, tests, garde-fou isolé) ; 1 visible (écran ou parcours vu par tous les utilisateurs) ;',
  "2 sensible (migration de données, authentification, paiement, prompts ou calculs au cœur du produit, appels à des services tiers) ;",
  "3 décision (prix, offre, e-mail de masse, écriture sur les données de plusieurs utilisateurs, infrastructure, accès). Juge l'effet réel, pas la taille du diff.",
].join(' ');
