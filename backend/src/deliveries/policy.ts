import { ciVerdict } from '../git/ci.js';
import type { ReviewVerdict } from '../reviews/types.js';

/**
 * Politique de livraison d'un projet, par étiquette de tâche (pur, sans dépendance à la base : testé).
 * - `manual` (défaut, et prioritaire) : une personne fusionne (bouton « Livrer », fusion à la main).
 * - `auto_merge` : Skipper fusionne la PR suivie de la tâche quand (1) la PR est ouverte et prête (pas brouillon),
 *   (2) le contrôle attesté du commit courant est vert (si le dépôt en déclare un, `attestedChecks.ts`), (3) une
 *   relecture par un agent (backend/src/reviews) de ce commit est favorable (« ✅ Rien de bloquant »), (4) la CI est
 *   verte (ou absente quand le contrôle attesté la remplace). Contrôle et relecture sont demandés d'office par Skipper.
 * `defaultMode` s'applique aux tâches qu'aucune règle ne désigne ; `reviewAll` fait contrôler et relire aussi les PR des
 * tâches manuelles (sans les fusionner) : les corrections reviennent d'office à la session du développeur.
 * Le déploiement n'est jamais automatique : il reste soumis à l'accord d'une personne.
 */

export type DeliveryPolicyMode = 'manual' | 'auto_merge';
export const DELIVERY_POLICY_MODES: DeliveryPolicyMode[] = ['manual', 'auto_merge'];

export interface DeliveryPolicyRule {
  /** Étiquette de tâche (comparée sans la casse ni les espaces autour). */
  tag: string;
  mode: DeliveryPolicyMode;
}

export interface DeliveryPolicy {
  projectId: string;
  rules: DeliveryPolicyRule[];
  /** Mode des tâches qu'aucune règle ne désigne (défaut : manuel). Une étiquette manuelle l'emporte toujours. */
  defaultMode: DeliveryPolicyMode;
  /** Contrôler et relire aussi les PR des tâches en livraison manuelle (sans les fusionner). */
  reviewAll: boolean;
  /** Niveau de risque maximal fusionné sans personne (null : pas de borne par niveau). Voir risk.ts. */
  maxAutoLevel: number | null;
  /** Mettre en production après une fusion automatique (déploiement configuré du projet, vérification et retour arrière). */
  autoDeploy: boolean;
  /** Mise en production automatique suspendue (retour arrière, vérification en échec) : une personne la réarme en réenregistrant la politique. */
  autoDeploySuspendedAt: Date | null;
  autoDeploySuspendedReason: string | null;
  /** Niveaux au-dessus du plafond et au plus celui-ci : délai d'opposition au lieu d'un accord explicite (null : aucun). */
  vetoMaxLevel: number | null;
  /** Durée du délai d'opposition, et plage horaire où il court (« 9-19 », heure de Paris). */
  vetoMinutes: number;
  vetoHours: string;
  /** Délai d'opposition suspendu par le disjoncteur de confiance (retour à l'accord explicite). */
  vetoSuspendedAt: Date | null;
  vetoSuspendedReason: string | null;
  /** Bilan quotidien des livraisons dans #general. */
  dailyDigest: boolean;
  /** Compte avec lequel Skipper fusionne : l'administrateur du projet qui a enregistré la politique. */
  mergeUserId: string | null;
  updatedAt: Date;
}

/** Nombre maximal de règles d'un projet. */
export const MAX_POLICY_RULES = 20;
/** Relectures automatiques au plus par pull request (une par commit relu) : au-delà, une personne prend la main. */
export const MAX_AUTO_REVIEWS = 3;
/** Lancements du contrôle attesté d'un même commit (le premier, puis les reprises après une erreur d'exécution). */
export const MAX_CHECK_ATTEMPTS = 2;
/** Contrôles attestés rouges au plus par pull request (commits distincts) : au-delà, une personne prend la main. */
export const MAX_CHECK_FAILURES = 5;

const tagKey = (tag: string) => tag.trim().toLowerCase();

/** Règles saisies → règles enregistrables (étiquettes nettoyées, doublons retirés : la dernière l'emporte). Lève Error. */
export function normalizePolicyRules(input: { tag: string; mode: string }[]): DeliveryPolicyRule[] {
  const byTag = new Map<string, DeliveryPolicyRule>();
  for (const r of input) {
    const tag = r.tag.trim();
    if (!tag) continue;
    if (tag.length > 60) throw new Error(`Étiquette trop longue : ${tag.slice(0, 60)}…`);
    const mode = r.mode.toLowerCase() as DeliveryPolicyMode;
    if (!DELIVERY_POLICY_MODES.includes(mode)) throw new Error(`Politique inconnue : ${r.mode}`);
    byTag.set(tagKey(tag), { tag, mode });
  }
  const rules = [...byTag.values()];
  if (rules.length > MAX_POLICY_RULES) throw new Error(`Au plus ${MAX_POLICY_RULES} règles de livraison par projet`);
  return rules;
}

/** Politique applicable à une tâche d'après ses étiquettes : `manual` l'emporte sur `auto_merge` ; aucune règle : `defaultMode` (manuel par défaut). */
export function policyFor(rules: DeliveryPolicyRule[], tags: string[], defaultMode: DeliveryPolicyMode = 'manual'): { mode: DeliveryPolicyMode; tag: string | null } {
  const keys = new Set(tags.map(tagKey));
  const matching = rules.filter((r) => keys.has(tagKey(r.tag)));
  const manual = matching.find((r) => r.mode === 'manual');
  if (manual) return { mode: 'manual', tag: manual.tag };
  const auto = matching.find((r) => r.mode === 'auto_merge');
  return auto ? { mode: 'auto_merge', tag: auto.tag } : { mode: defaultMode, tag: null };
}

/** La politique fait-elle travailler Skipper sur ce projet (fusion automatique possible, ou relecture de toutes les PR) ? */
export function policyActive(policy: Pick<DeliveryPolicy, 'rules' | 'defaultMode' | 'reviewAll'> | null | undefined): boolean {
  return Boolean(policy && (policy.reviewAll || policy.defaultMode === 'auto_merge' || policy.rules.some((r) => r.mode === 'auto_merge')));
}

/** Contrôle attesté du commit courant, vu par la décision. */
export interface CheckState {
  status: 'missing' | 'running' | 'passed' | 'failed' | 'error';
  /** Lancements déjà faits pour ce commit. */
  attempts: number;
  /** Contrôles rouges de la pull request, tous commits confondus. */
  failures?: number;
}

/** Une relecture par un agent du dossier de travail de la PR. */
export interface ReviewState {
  sessionId: string;
  headSha: string | null;
  /** Rapport publié (ou relecture arrêtée). */
  done: boolean;
  verdict: ReviewVerdict | null;
  error: string | null;
  auto: boolean;
  /** Rapport (niveau de risque rendu par le relecteur). */
  report?: string | null;
}

export interface AutoMergeInput {
  pr: { status: string; isDraft: boolean; checksState: string | null };
  /** Commit courant du dossier de travail (null : inconnu). */
  headSha: string | null;
  reviews: ReviewState[];
  /** L'agent de la session du dossier est au travail (tour en cours). */
  authorBusy: boolean;
  /** Une livraison est déjà en cours pour ce dossier. */
  deliveryActive: boolean;
  /** La tâche est en fusion automatique (false : relue seulement, `reviewAll`). Défaut : true. */
  merge?: boolean;
  /** Contrôle attesté du commit courant ; null ou absent : le dépôt n'en déclare pas. */
  check?: CheckState | null;
  /** Plafond de niveau de risque fusionné sans personne (null ou absent : pas de borne). */
  maxAutoLevel?: number | null;
  /** Niveau de risque du commit courant (règles du dépôt et relecteur, le plus haut ; null : inconnu). */
  riskLevel?: number | null;
  /** Délai d'opposition : niveau maximal concerné (null : aucun) et suspension par le disjoncteur. */
  vetoMaxLevel?: number | null;
  vetoSuspended?: boolean;
  /** État du délai pour le commit courant : échéance annoncée (null : pas encore), blocage par une personne. */
  veto?: { until: Date | null; blocked: boolean } | null;
  now?: Date;
}

export type AutoMergeDecision =
  | { action: 'skip'; reason: string }
  | { action: 'wait'; reason: string; until?: Date }
  | { action: 'check' }
  | { action: 'review' }
  | { action: 'approval'; level: number | null; reviewSessionId: string }
  | { action: 'announce'; level: number; reviewSessionId: string }
  | { action: 'merge'; reviewSessionId: string };

/** « aujourd'hui à 14:30 » / « lundi à 09:30 » (heure de Paris), pour les raisons affichées. */
export function parisTime(at: Date, now = new Date()): string {
  const day = (d: Date) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const hm = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }).format(at);
  if (day(at) === day(now)) return `aujourd'hui à ${hm}`;
  return `${new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', weekday: 'long' }).format(at)} à ${hm}`;
}

/** Que faire maintenant d'une PR suivie par la politique (fusion automatique, ou relecture seule) ? */
export function autoMergeDecision(input: AutoMergeInput): AutoMergeDecision {
  const { pr, check } = input;
  const merge = input.merge !== false;
  if (pr.status !== 'open') return { action: 'skip', reason: "la pull request n'est pas ouverte" };
  if (pr.isDraft) return { action: 'wait', reason: 'pull request en brouillon' };
  if (input.deliveryActive) return { action: 'wait', reason: 'livraison déjà en cours' };
  if (input.authorBusy) return { action: 'wait', reason: "l'agent de la branche est au travail" };
  if (!input.headSha) return { action: 'wait', reason: 'commit courant inconnu' };
  const forge = ciVerdict(pr.checksState);
  if (forge === 'failure') return { action: 'wait', reason: 'CI rouge' };
  // Contrôle attesté d'abord : inutile de faire relire un commit dont les tests échouent.
  if (check) {
    if (check.status === 'missing') {
      if ((check.failures ?? 0) >= MAX_CHECK_FAILURES) return { action: 'wait', reason: `${MAX_CHECK_FAILURES} contrôles attestés rouges : une personne prend la main` };
      return { action: 'check' };
    }
    if (check.status === 'running') return { action: 'wait', reason: 'contrôle attesté en cours' };
    if (check.status === 'failed') return { action: 'wait', reason: 'contrôle attesté rouge : en attente de corrections' };
    if (check.status === 'error') return check.attempts < MAX_CHECK_ATTEMPTS ? { action: 'check' } : { action: 'wait', reason: "le contrôle attesté n'a pas pu s'exécuter : une personne prend la main" };
  }
  // Sans check sur la forge, le contrôle attesté vert tient lieu de CI.
  const ci = forge === 'none' && check?.status === 'passed' ? 'success' : forge;
  const current = input.reviews.filter((r) => r.headSha === input.headSha);
  if (current.some((r) => !r.done)) return { action: 'wait', reason: 'relecture en cours' };
  const approved = current.find((r) => r.verdict === 'approved' && !r.error);
  if (approved) {
    if (!merge) return { action: 'skip', reason: 'relue favorablement ; livraison manuelle' };
    if (ci !== 'success') return { action: 'wait', reason: ci === 'pending' ? 'CI en cours' : 'aucun check de CI sur la pull request' };
    // Au-dessus du plafond (ou niveau inconnu alors qu'il y a un plafond) : une personne décide (bouton « Livrer »).
    if (input.maxAutoLevel != null && (input.riskLevel == null || input.riskLevel > input.maxAutoLevel)) {
      // Délai d'opposition : la PR part d'elle-même à l'échéance annoncée, sauf blocage par une personne.
      const veto = input.veto;
      const vetoable = input.riskLevel != null && input.vetoMaxLevel != null && input.riskLevel <= input.vetoMaxLevel && !input.vetoSuspended && !veto?.blocked;
      if (!vetoable) return { action: 'approval', level: input.riskLevel ?? null, reviewSessionId: approved.sessionId };
      if (!veto?.until) return { action: 'announce', level: input.riskLevel!, reviewSessionId: approved.sessionId };
      if ((input.now ?? new Date()) < veto.until) return { action: 'wait', reason: `part ${parisTime(veto.until)} sauf objection`, until: veto.until };
    }
    return { action: 'merge', reviewSessionId: approved.sessionId };
  }
  // Une relecture de ce commit a déjà conclu sans accord : on attend un nouveau commit (corrections), pas une autre relecture.
  if (current.some((r) => r.done && !r.error)) return { action: 'wait', reason: 'relecture défavorable : en attente de corrections' };
  if (input.reviews.filter((r) => r.auto).length >= MAX_AUTO_REVIEWS) return { action: 'wait', reason: `${MAX_AUTO_REVIEWS} relectures automatiques déjà faites : une personne prend la main` };
  return { action: 'review' };
}
