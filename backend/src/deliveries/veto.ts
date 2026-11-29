import type { RiskAssessment, RiskLevel } from './risk.js';

/**
 * Livraison autonome, lot 3 (tâche 9370c60d) — pur, sans dépendance : testé.
 * - Délai d'opposition : une PR au-dessus du plafond mais au plus `vetoMaxLevel` part d'elle-même à une heure annoncée,
 *   sauf si une personne la bloque ; le délai court dans une plage horaire (heure de Paris).
 * - Disjoncteur de confiance : une régression rattachée à une PR fusionnée sans personne remonte d'un niveau les
 *   dossiers qu'elle touchait ; trop de régressions en 7 jours suspendent le délai d'opposition (retour à l'accord).
 * - Bilan quotidien : texte posté dans #general.
 */

export const VETO_TIMEZONE = 'Europe/Paris';
/** Durée pendant laquelle les dossiers d'une PR en cause restent remontés d'un niveau. */
export const BUMP_DAYS = 14;
/** Disjoncteur : au moins tant de fusions automatiques sur 7 jours pour juger d'un taux… */
export const CIRCUIT_MIN_MERGES = 5;
/** …au-delà duquel (part des fusions automatiques suivies d'une régression) le délai d'opposition est suspendu. */
export const CIRCUIT_MAX_RATE = 0.2;
/** …ou dès ce nombre de régressions sur 7 jours, quel que soit le taux. */
export const CIRCUIT_MAX_REGRESSIONS = 3;

/** « 9-19 » → heures de début (incluse) et de fin (exclue). Lève Error. */
export function parseVetoHours(text: string): { start: number; end: number } {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(text);
  if (!m) throw new Error('Plage horaire du délai d’opposition : « début-fin » en heures, ex. 9-19');
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (start < 0 || end > 24 || start >= end) throw new Error('Plage horaire du délai d’opposition : heures de 0 à 24, début avant la fin');
  return { start, end };
}

/** Heure locale (0-23, minutes comprises en fraction) d'un instant dans un fuseau. */
function localHour(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const min = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h + min / 60;
}

/**
 * Échéance du délai d'opposition : `minutes` comptées à partir du premier instant (≥ `now`) dans la plage horaire.
 * Annoncée la nuit, une PR part le lendemain à l'ouverture de la plage + le délai : quelqu'un a pu la voir.
 */
export function vetoDeadline(now: Date, minutes: number, hours: string, timeZone = VETO_TIMEZONE): Date {
  const { start, end } = parseVetoHours(hours);
  const step = 5 * 60_000;
  let t = now.getTime();
  for (let i = 0; i < (48 * 60) / 5; i++) {
    const h = localHour(new Date(t), timeZone);
    if (h >= start && h < end) break;
    t = Math.ceil((t + 1) / step) * step;
  }
  return new Date(t + minutes * 60_000);
}

/** Dossier d'un chemin de fichier (« » pour la racine). */
export const dirOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** Remonte d'un niveau (3 au plus) une évaluation dont un fichier est dans un dossier remonté par le disjoncteur. */
export function applyBumps(assessment: RiskAssessment, files: string[], bumpedDirs: string[]): RiskAssessment {
  const dirs = new Set(bumpedDirs);
  const hits = files.filter((f) => dirs.has(dirOf(f)));
  if (!hits.length || assessment.level >= 3) return assessment;
  return {
    level: (assessment.level + 1) as RiskLevel,
    reasons: [...assessment.reasons, `dossier touché par une régression récente d'une fusion automatique (+1 : ${[...new Set(hits.map(dirOf))].slice(0, 3).join(', ') || 'racine'})`],
  };
}

/** Le disjoncteur doit-il suspendre le délai d'opposition ? */
export function circuitDecision(input: { autoMerged: number; regressions: number }): { trip: boolean; reason: string } {
  const rate = input.autoMerged ? input.regressions / input.autoMerged : 0;
  if (input.regressions >= CIRCUIT_MAX_REGRESSIONS) return { trip: true, reason: `${input.regressions} régressions en 7 jours sur des PR fusionnées sans personne` };
  if (input.autoMerged >= CIRCUIT_MIN_MERGES && rate > CIRCUIT_MAX_RATE) return { trip: true, reason: `${Math.round(rate * 100)} % des fusions automatiques des 7 derniers jours suivies d'une régression (${input.regressions}/${input.autoMerged})` };
  return { trip: false, reason: '' };
}

export interface DigestData {
  projectName: string;
  since: Date;
  autoMerges: { number: number | null; title: string; level: number | null }[];
  humanMerges: number;
  deploys: { sha: string | null; status: string; error: string | null }[];
  awaitingApproval: { number: number | null; title: string; level: number }[];
  vetoPending: { number: number | null; title: string; until: Date }[];
  blocked: { number: number | null; title: string; reason: string }[];
  regressions: { id: string; title: string }[];
  autoShare7d: number | null;
  suspended: string[];
}

const pr = (p: { number: number | null; title: string }) => `#${p.number ?? '?'} « ${p.title} »`;
const hhmm = (d: Date) => new Intl.DateTimeFormat('fr-FR', { timeZone: VETO_TIMEZONE, hour: '2-digit', minute: '2-digit' }).format(d);

/** Le bilan quotidien (Markdown) ; null quand il n'y a rien à dire. */
export function digestText(d: DigestData): string | null {
  const lines: string[] = [];
  if (d.autoMerges.length) lines.push(`**Fusionnées sans personne (${d.autoMerges.length})** : ${d.autoMerges.map((m) => `${pr(m)}${m.level != null ? ` (niveau ${m.level})` : ''}`).join(', ')}`);
  if (d.humanMerges) lines.push(`Fusionnées par une personne : ${d.humanMerges}`);
  if (d.deploys.length) {
    const ok = d.deploys.filter((x) => x.status === 'succeeded').length;
    const ko = d.deploys.filter((x) => x.status !== 'succeeded');
    lines.push(`**Mises en production** : ${ok} réussie${ok > 1 ? 's' : ''}${ko.length ? `, ${ko.length} en échec (${ko.map((x) => `${(x.sha ?? '?').slice(0, 7)} : ${(x.error ?? 'échec').slice(0, 120)}`).join(' ; ')})` : ''}`);
  }
  if (d.awaitingApproval.length) lines.push(`**Attendent votre accord (${d.awaitingApproval.length})** : ${d.awaitingApproval.map((a) => `${pr(a)} (niveau ${a.level})`).join(', ')}`);
  if (d.vetoPending.length) lines.push(`**Partent sauf objection** : ${d.vetoPending.map((v) => `${pr(v)} à ${hhmm(v.until)}`).join(', ')}`);
  if (d.blocked.length) lines.push(`**Bloquées** : ${d.blocked.map((b) => `${pr(b)} (${b.reason})`).join(', ')}`);
  if (d.regressions.length) lines.push(`**Régressions signalées** : ${d.regressions.map((r) => `« ${r.title} » (${r.id.slice(0, 8)})`).join(', ')}`);
  if (d.suspended.length) lines.push(`⚠️ ${d.suspended.join(' ; ')}`);
  if (!lines.length) return null;
  const share = d.autoShare7d == null ? '' : ` · ${Math.round(d.autoShare7d * 100)} % des fusions des 7 derniers jours sans personne`;
  return [`**Bilan des livraisons — ${d.projectName}** (depuis ${new Intl.DateTimeFormat('fr-FR', { timeZone: VETO_TIMEZONE, weekday: 'long', hour: '2-digit', minute: '2-digit' }).format(d.since)})${share}`, ...lines.map((l) => `- ${l}`)].join('\n');
}
