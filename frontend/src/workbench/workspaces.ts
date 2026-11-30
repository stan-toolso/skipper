import type { ProjectRole, SessionActivity, SessionStatus, TerminalStatus } from '../graphql/operations';

/**
 * Dossiers de travail : chaque session a le sien (sa work session — un git worktree sur sa propre branche, notion
 * technique que l'interface ne nomme jamais), et le checkout principal d'un projet (« primary ») n'en garde un que pour
 * les sessions et terminaux d'avant les work sessions. Tout ce qui s'ouvre *dans* le dossier d'une session (la
 * session, son navigateur, ses fichiers, ses terminaux) vit dans un seul onglet du workbench, celui de la session,
 * avec une sous-barre qui liste ce qui y est ouvert.
 */

export interface SidebarTask {
  id: string;
  title: string;
  /** Catégorie du statut (TODO, IN_PROGRESS, DONE, CANCELLED). */
  status: string;
  statusTag?: string | null;
  /** Libellé du statut dans le projet (« À valider »…) et s'il attend une personne. */
  stateLabel?: string | null;
  stateAttention?: boolean | null;
  /** Créée d'office par Skipper au premier fichier modifié (titre provisoire). */
  autoCreated?: boolean | null;
  /** « En attente » (réveil daté, agent qui a dit ce qu'il attend) : pas dans la sidebar tant qu'une session ne tourne pas. */
  waitingSince?: string | null;
}

/** Dossier de travail d'une session (sa work session) : branche, présence sur le disque, tâche. */
export interface SidebarWorksession {
  id: string;
  name: string;
  branch: string;
  exists: boolean;
  task: SidebarTask | null;
}

/** Page partagée publiée depuis une session : onglet dans la sous-barre de son dossier. */
export interface SidebarPage {
  id: string;
  title: string;
  /** Commentaires non traités. */
  openComments: number;
}

/** Chemin d'une page partagée ouverte dans le dossier de la session qui l'a publiée ; `/shared/<id>` reste son lien à part entière. */
export const sessionPagePath = (sessionId: string, pageId: string) => `/sessions/${sessionId}/pages/${pageId}`;

export interface SidebarSession {
  id: string;
  name: string;
  status: SessionStatus;
  activity: SessionActivity | null;
  pendingRequestCount: number;
  /** Session archivée : n'est listée que parce qu'elle attend une réponse (demande d'accord qui survit à l'archivage). */
  archivedAt?: string | null;
  browserActive: boolean;
  /** Sous-agents du CLI en cours (outil Agent, dans le processus de la session) ; absent : pas encore chargé. */
  subagents?: CliSubagent[];
  /** Pages partagées publiées depuis la session et visibles de la personne (absent : pas encore chargé). */
  pages?: SidebarPage[];
  /** Coût cumulé de la session (unité d'affichage), montré dans l'infobulle de sa ligne. */
  costUsd?: number;
  /** Modèle de la session (sa configuration, sinon le défaut de son propriétaire) ; absent ou null : inconnu. */
  model?: string | null;
  /** Contexte de l'agent : au-delà du seuil serveur, une pastille invite à le nettoyer. */
  context: { tokens: number | null; overThreshold: boolean };
  owner: { id: string; name: string; avatarUrl: string | null; kind?: 'PERSON' | 'AGENT' } | null;
  /** Personne qui a demandé la session quand son propriétaire est un agent de projet. */
  requestedBy?: { id: string } | null;
  /** Agent de projet qui joue la session (pastille à la place des initiales du propriétaire). */
  agent?: { id: string; name: string; avatar: { emoji: string | null; color: string | null } } | null;
  /** Session d'agent qui a lancé celle-ci (outil MCP sessions.create) ; null pour une session lancée par un humain. */
  parentSession: { id: string } | null;
  /** Planification qui a lancé la session (session d'une exécution) : la sidebar la range sous la ligne de sa planification. */
  schedule?: { id: string; name: string; enabled: boolean } | null;
  /** Dossier de travail ; null pour une session d'avant les work sessions (checkout principal) ou dont le dossier a été supprimé. */
  worksession?: SidebarWorksession | null;
  /** Session de relecture (« Faire relire par un agent », politique de livraison) : null pour une session ordinaire. */
  review?: SidebarReview | null;
}

/** Relecture portée par une session : rapport publié ou non, verdict. */
export interface SidebarReview {
  reportedAt: string | null;
  /** approved, changes, blocking ; null : pas encore conclu, ou illisible. */
  verdict: string | null;
  error: string | null;
}

/**
 * Relectures rangées sous la session qui travaille dans le même dossier (celle qui porte la PR) : une session de
 * relecture tourne dans le dossier de la branche relue, à côté de sa session. Renvoie, pour chaque relecture qui a une
 * telle session dans la liste, l'identifiant de cette session (la première session ordinaire du dossier). Une relecture
 * seule dans son dossier (PR ouverte par quelqu'un d'autre) n'y figure pas : elle garde sa carte.
 */
export function reviewHosts(sessions: { id: string; review?: SidebarReview | null; worksession?: { id: string } | null }[]): Map<string, string> {
  const hostOf = new Map<string, string>();
  for (const s of sessions) if (!s.review && s.worksession && !hostOf.has(s.worksession.id)) hostOf.set(s.worksession.id, s.id);
  const out = new Map<string, string>();
  for (const s of sessions) {
    const host = s.review && s.worksession ? hostOf.get(s.worksession.id) : undefined;
    if (host) out.set(s.id, host);
  }
  return out;
}

/** État d'une relecture pour la sidebar : libellé court, icône Bootstrap et classe de couleur. */
export function reviewState(s: Pick<SidebarSession, 'status' | 'activity' | 'review'>): { label: string; icon: string; cls: string } {
  const r = s.review;
  if (r?.error) return { label: 'relecture échouée', icon: 'bi-x-circle', cls: 'failed' };
  if (r?.reportedAt) {
    if (r.verdict === 'approved') return { label: 'relue : rien de bloquant', icon: 'bi-check-circle', cls: 'approved' };
    if (r.verdict === 'changes') return { label: 'relue : à corriger', icon: 'bi-exclamation-triangle', cls: 'changes' };
    if (r.verdict === 'blocking') return { label: 'relue : bloquant', icon: 'bi-x-octagon', cls: 'blocking' };
    return { label: 'relue', icon: 'bi-eye', cls: 'done' };
  }
  if (s.status === 'RUNNING' || s.status === 'QUEUED') return { label: 'relecture en cours', icon: 'bi-eye', cls: 'running' };
  return { label: 'relecture arrêtée', icon: 'bi-eye-slash', cls: 'done' };
}

/** Sous-agent lancé par l'agent d'une session dans son propre processus (outil Agent du CLI) : pas une session Skipper. */
export interface CliSubagent {
  id: string;
  /** `agent` : sous-agent ou workflow ; `command` : commande Bash de fond, que l'agent attend pour reprendre de lui-même. */
  kind?: 'agent' | 'command' | string;
  /** Appel de l'outil Agent qui l'a lancé : son fil s'ouvre sur /sessions/<id>/subagents/<toolUseId>. */
  toolUseId: string | null;
  description: string;
  agentType: string | null;
  background: boolean;
  startedAt: string;
  toolUses: number;
  lastTool: string | null;
  summary: string | null;
}

/** Commandes de fond d'une liste (le reste : sous-agents et workflows). */
export const isBackgroundCommand = (a: Pick<CliSubagent, 'kind'>): boolean => a.kind === 'command';

/** « 5 sous-agents au travail », « 1 commande en arrière-plan », ou les deux : libellé de la ligne et de la puce. */
export function cliSubagentsLabel(list: readonly CliSubagent[]): string {
  const commands = list.filter(isBackgroundCommand).length;
  const agents = list.length - commands;
  return [
    agents ? `${agents} sous-agent${agents > 1 ? 's' : ''} au travail` : null,
    commands ? `${commands} commande${commands > 1 ? 's' : ''} en arrière-plan` : null,
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * Session au repos dont l'agent attend des commandes de fond : il sera réveillé à leur fin. « attend une commande en
 * arrière-plan », ou null.
 */
export function waitingCommandsHint(session: { status: string; activity: string | null; subagents?: readonly Pick<CliSubagent, 'kind'>[] | null }): string | null {
  if (session.status !== 'RUNNING' || session.activity === 'BUSY') return null;
  const n = (session.subagents ?? []).filter(isBackgroundCommand).length;
  return n ? `attend ${n > 1 ? `${n} commandes` : 'une commande'} en arrière-plan` : null;
}

/** Durée écoulée depuis un instant, en toutes lettres courtes : « 40 s », « 12 min », « 1 h 05 ». */
export function elapsedSince(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

/** Détail d'un sous-agent du CLI : « 12 min » (la ligne, étroite), et son infobulle complète. */
export function cliSubagentDetail(a: CliSubagent, now: number = Date.now()): { short: string; title: string } {
  const short = elapsedSince(a.startedAt, now);
  if (isBackgroundCommand(a)) {
    return { short, title: `Commande en arrière-plan « ${a.description} » · depuis ${elapsedSince(a.startedAt, now)} · l'agent reprendra de lui-même à sa fin` };
  }
  const title = [
    `Sous-agent « ${a.description} »`,
    a.agentType ? `type ${a.agentType}` : null,
    a.background ? 'en arrière-plan' : 'au premier plan (l\'agent attend sa fin)',
    `depuis ${elapsedSince(a.startedAt, now)}`,
    a.toolUses ? `${a.toolUses} appel${a.toolUses > 1 ? 's' : ''} d'outils` : null,
    a.lastTool ? `dernier outil : ${a.lastTool}` : null,
    a.summary,
  ]
    .filter(Boolean)
    .join(' · ');
  return { short, title };
}

export interface SidebarTerminal {
  id: string;
  name: string;
  status: TerminalStatus;
  worksession?: { id: string } | null;
}

export interface SidebarProject {
  id: string;
  name: string;
  slug: string;
  gitUrl: string | null;
  gitBranch: string | null;
  isMember: boolean;
  /** Espace personnel de la personne connectée : affiché en tête, à part des projets. */
  isPersonal: boolean;
  /** Rôle de la personne : ADMIN peut modifier et supprimer le projet. */
  myRole: ProjectRole;
  sessions: SidebarSession[];
  terminals: SidebarTerminal[];
}

export interface Workspace {
  /**
   * Clé de l'onglet : /tasks/:id quand le dossier est celui d'une tâche (une tâche = une branche = une PR : tout ce
   * qui s'y fait vit dans l'onglet de la tâche), /sessions/:id (dossier d'une session sans tâche) ou
   * /projects/:id/files (checkout principal).
   */
  key: string;
  /** Chemin de la page de la session du dossier (/sessions/:id), base de ses fichiers et de son navigateur ; primary : /projects/:id/files. */
  sessionPath: string;
  projectId: string;
  projectName: string;
  /** Identifiant technique du dossier (work session), pour les requêtes git et fichiers ; null : checkout principal. */
  worksessionId: string | null;
  /** Tâche : son titre ; session sans tâche : son nom ; primary : branche du projet. */
  name: string;
  branch: string;
  /** La session dont c'est le dossier ; null pour le checkout principal. */
  session: SidebarSession | null;
  primary: boolean;
  task: SidebarTask | null;
  exists: boolean;
  /** Sessions du dossier : la session elle-même (plusieurs seulement pour des données d'avant la règle « une session par dossier ») ; primary : sessions d'avant les work sessions. */
  sessions: SidebarSession[];
  /** Relectures de la branche du dossier (sessions de relecture à côté de la session), la plus récente d'abord : rangées sous elle, sans carte à part. */
  reviews: SidebarSession[];
  terminals: SidebarTerminal[];
}

export type WorkspaceState = 'ask' | 'busy' | 'idle' | null;

/** Clé de l'onglet du dossier principal d'un projet, du dossier d'une session sans tâche (sa page), ou du dossier d'une tâche (sa fiche). */
export const primaryKey = (projectId: string) => `/projects/${projectId}/files`;
export const sessionKey = (sessionId: string) => `/sessions/${sessionId}`;
export const taskKey = (taskId: string) => `/tasks/${taskId}`;
/** Explorateur de fichiers d'un dossier (celui de sa session : /sessions/:id/files). */
export const filesKey = (ws: Pick<Workspace, 'sessionPath' | 'primary'>) => (ws.primary ? ws.sessionPath : `${ws.sessionPath}/files`);

/** Titre de l'onglet d'un dossier : « Titre de la tâche · Projet », « Nom de la session · Projet » (ou « main · Projet » pour le checkout principal). */
export const workspaceTitle = (ws: Pick<Workspace, 'name' | 'projectName'>) => `${ws.name} · ${ws.projectName}`;

/** État résumé d'un dossier d'après ses sessions : une demande en attente, un agent au travail, une session ouverte. */
export function workspaceState(sessions: Pick<SidebarSession, 'status' | 'activity' | 'pendingRequestCount'>[]): WorkspaceState {
  if (sessions.some((s) => s.pendingRequestCount > 0)) return 'ask';
  if (sessions.some((s) => s.status === 'RUNNING' && s.activity === 'BUSY')) return 'busy';
  if (sessions.some((s) => s.status === 'RUNNING' || s.status === 'QUEUED')) return 'idle';
  return null;
}

/** Sessions de la personne d'abord (propriétaire ou sans propriétaire), puis les autres, chaque groupe dans son ordre. */
export function mineFirst<T extends { owner: { id: string } | null }>(sessions: T[], userId: string | null): T[] {
  const mine = sessions.filter((s) => !s.owner || s.owner.id === userId);
  return [...mine, ...sessions.filter((s) => !mine.includes(s))];
}

export const participates = (s: { owner: { id: string } | null; requestedBy?: { id: string } | null }, userId: string | null) => !s.owner || s.owner.id === userId || (Boolean(userId) && s.requestedBy?.id === userId);

/** Une session dans l'arborescence d'un dossier : sa profondeur sous sa session parente, et le nom de celle-ci si elle est dans la même liste. */
export interface SessionNode<T> {
  session: T;
  /** 0 : session de premier niveau ; 1, 2… : lancée par la session qui la précède dans la liste. */
  depth: number;
  /** Lancée par un agent (parentSession non null), que la parente soit listée ici ou non. */
  byAgent: boolean;
  /** Nom de la session parente quand elle est dans la liste. */
  parentName: string | null;
}

/**
 * Sessions d'un dossier rangées en arbre : chaque session lancée par un agent suit sa session parente, indentée,
 * dans l'ordre de la liste. Une session dont la parente n'est pas dans la liste (autre dossier, archivée,
 * masquée par le filtre) reste au premier niveau, marquée « lancée par un agent ». Les cycles ne sont pas
 * possibles en base ; si une parente manque, on ne boucle pas.
 */
export function sessionTree<T extends { id: string; name: string; parentSession: { id: string } | null }>(sessions: T[]): SessionNode<T>[] {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const children = new Map<string, T[]>();
  const roots: T[] = [];
  for (const s of sessions) {
    const parentId = s.parentSession?.id;
    if (parentId && parentId !== s.id && byId.has(parentId)) children.set(parentId, [...(children.get(parentId) ?? []), s]);
    else roots.push(s);
  }
  const out: SessionNode<T>[] = [];
  const seen = new Set<string>();
  const visit = (s: T, depth: number, parentName: string | null) => {
    if (seen.has(s.id)) return;
    seen.add(s.id);
    out.push({ session: s, depth, byAgent: Boolean(s.parentSession), parentName });
    for (const c of children.get(s.id) ?? []) visit(c, depth + 1, s.name);
  };
  for (const r of roots) visit(r, 0, null);
  return out;
}

/** Une session de premier niveau et, à plat, tous ses sous-agents (sessions lancées par son agent, et par les leurs). */
export interface SessionGroup<T> {
  root: SessionNode<T>;
  children: SessionNode<T>[];
}

/**
 * Sessions de premier niveau d'une liste (celles d'un dossier), chacune avec ses descendants cherchés dans `pool`
 * (toutes les sessions du projet) : un sous-agent, qui a son propre dossier, se range ainsi sous sa parente, et une
 * session dont la parente est dans un autre dossier reste de premier niveau ici, avec le nom de sa parente.
 */
export function sessionGroups<T extends { id: string; name: string; parentSession: { id: string } | null }>(sessions: T[], pool: T[] = sessions): SessionGroup<T>[] {
  const poolNodes = sessionTree(pool);
  const index = new Map(poolNodes.map((n, i) => [n.session.id, i]));
  const groups: SessionGroup<T>[] = [];
  for (const node of sessionTree(sessions)) {
    if (node.depth > 0) continue; // ses descendants sont ceux du pool, rangés sous leur parente
    const i = index.get(node.session.id);
    const self = i === undefined ? node : poolNodes[i];
    const children: SessionNode<T>[] = [];
    if (i !== undefined) for (let j = i + 1; j < poolNodes.length && poolNodes[j].depth > self.depth; j++) children.push({ ...poolNodes[j], depth: poolNodes[j].depth - self.depth });
    groups.push({ root: { ...node, parentName: node.parentName ?? self.parentName }, children });
  }
  return groups;
}

/**
 * Vrai pour un sous-agent dont la parente (ou une aïeule) est dans un autre dossier du projet : il n'est listé que
 * sous elle, pas comme session à part dans le dossier où il travaille. `here` : identifiants des sessions du dossier ;
 * `pool` : toutes les sessions du projet par identifiant.
 */
export function attachedElsewhere(s: { parentSession: { id: string } | null }, here: Set<string>, pool: Map<string, { parentSession: { id: string } | null }>): boolean {
  const seen = new Set<string>();
  let current = s;
  while (current.parentSession && pool.has(current.parentSession.id) && !seen.has(current.parentSession.id)) {
    if (!here.has(current.parentSession.id)) return true;
    seen.add(current.parentSession.id);
    current = pool.get(current.parentSession.id)!;
  }
  return false;
}

/** Session racine d'un sous-agent : sa parente, ou l'aïeule la plus haute, présente dans `pool` (la session elle-même sinon). */
export function rootOf<T extends { id: string; parentSession: { id: string } | null }>(s: T, pool: Map<string, T>): T {
  const seen = new Set<string>([s.id]);
  let current = s;
  while (current.parentSession && pool.has(current.parentSession.id) && !seen.has(current.parentSession.id)) {
    seen.add(current.parentSession.id);
    current = pool.get(current.parentSession.id)!;
  }
  return current;
}

/** Résumé d'un lot de sous-agents pour une ligne repliée : « 2 sous-agents », état dominant, demandes en attente. */
export function subagentsSummary(children: Pick<SidebarSession, 'status' | 'activity' | 'pendingRequestCount'>[]): { label: string; state: WorkspaceState; pending: number; hint: string | null } {
  const pending = children.reduce((n, s) => n + s.pendingRequestCount, 0);
  const working = children.filter((s) => s.status === 'RUNNING' && s.activity === 'BUSY').length;
  const idle = children.filter((s) => s.status === 'RUNNING' && s.activity !== 'BUSY').length;
  const queued = children.filter((s) => s.status === 'QUEUED').length;
  const one = children.length === 1;
  const label = `${children.length} sous-agent${one ? '' : 's'}`;
  const hint = pending
    ? null
    : working
      ? one ? 'travaille' : `${working} au travail`
      : idle
        ? one ? 'attend des instructions' : `${idle} en attente`
        : queued
          ? one ? "en file d'attente" : `${queued} en file`
          : one ? 'terminé' : 'terminés';
  return { label, state: workspaceState(children), pending, hint };
}

/** Index des dossiers de travail construit à partir de la requête Sidebar : un dossier par session, plus le checkout principal. */
export class WorkspaceIndex {
  private readonly byKey = new Map<string, Workspace>();
  private readonly byProject = new Map<string, Workspace[]>();
  /** Clé du dossier qui contient chaque session / terminal. */
  private readonly owners = new Map<string, string>();

  constructor(projects: SidebarProject[]) {
    for (const p of projects) {
      const list: Workspace[] = [];
      // Les terminaux d'un dossier vont avec la session qui l'occupe (la première, pour des données d'avant la règle « une session par dossier »).
      const terminalsOf = new Map<string, SidebarTerminal[]>();
      for (const t of p.terminals) if (t.worksession) terminalsOf.set(t.worksession.id, [...(terminalsOf.get(t.worksession.id) ?? []), t]);
      const seen = new Set<string>();
      // Une tâche n'a qu'un onglet : le premier dossier de la tâche (la session la plus récente) porte sa clé ; un
      // second dossier actif de la même tâche (données anciennes, sous-agent sur sa propre branche) garde celle de sa session.
      const taskKeys = new Set<string>();
      const primarySessions: SidebarSession[] = [];
      const hosts = reviewHosts(p.sessions);
      const reviewsOf = new Map<string, SidebarSession[]>();
      for (const [reviewId, hostId] of hosts) reviewsOf.set(hostId, [...(reviewsOf.get(hostId) ?? []), p.sessions.find((s) => s.id === reviewId)!]);
      for (const s of p.sessions) {
        const w = s.worksession;
        if (hosts.has(s.id)) continue; // relecture : sous la session de son dossier
        if (!w) {
          primarySessions.push(s);
          continue;
        }
        const first = !seen.has(w.id);
        seen.add(w.id);
        const ownsTask = Boolean(w.task) && !taskKeys.has(w.task!.id);
        if (ownsTask) taskKeys.add(w.task!.id);
        list.push({
          key: ownsTask ? taskKey(w.task!.id) : sessionKey(s.id),
          sessionPath: sessionKey(s.id),
          projectId: p.id,
          projectName: p.name,
          worksessionId: w.id,
          name: w.task?.title ?? s.name,
          branch: w.branch,
          session: s,
          primary: false,
          task: w.task,
          exists: w.exists,
          sessions: [s],
          reviews: reviewsOf.get(s.id) ?? [],
          terminals: first ? (terminalsOf.get(w.id) ?? []) : [],
        });
      }
      const primary: Workspace = {
        key: primaryKey(p.id),
        sessionPath: primaryKey(p.id),
        projectId: p.id,
        projectName: p.name,
        worksessionId: null,
        name: p.gitUrl ? p.gitBranch || 'main' : 'workspace',
        branch: p.gitUrl ? p.gitBranch || 'main' : 'workspace',
        session: null,
        primary: true,
        task: null,
        exists: true,
        sessions: primarySessions,
        reviews: [],
        // Terminaux sans dossier, ou dont le dossier n'a plus de session listée.
        terminals: p.terminals.filter((t) => !t.worksession || !seen.has(t.worksession.id)),
      };
      list.unshift(primary);
      this.byProject.set(p.id, list);
      for (const ws of list) {
        this.byKey.set(ws.key, ws);
        for (const s of [...ws.sessions, ...ws.reviews]) this.owners.set(`/sessions/${s.id}`, ws.key);
        for (const t of ws.terminals) this.owners.set(`/terminals/${t.id}`, ws.key);
        if (ws.task && ws.key === taskKey(ws.task.id)) this.owners.set(ws.key, ws.key);
      }
      // Un sous-agent (session lancée par l'agent d'une autre session) s'ouvre dans l'onglet de sa session racine, où la
      // sous-barre le montre sous elle, plutôt que dans un onglet à part pour son propre dossier : ses pages (fichiers,
      // navigateur, pages publiées, terminaux) suivent.
      const byId = new Map(p.sessions.map((s) => [s.id, s]));
      const redirect = new Map<string, string>();
      for (const s of p.sessions) {
        const root = rootOf(s, byId);
        if (root === s) continue;
        const from = this.owners.get(`/sessions/${s.id}`);
        const to = this.owners.get(`/sessions/${root.id}`);
        if (from && to && from !== to) redirect.set(from, to);
      }
      if (redirect.size) for (const [path, key] of this.owners) if (redirect.has(key)) this.owners.set(path, redirect.get(key)!);
    }
  }

  get(key: string): Workspace | undefined {
    return this.byKey.get(key);
  }

  ofProject(projectId: string): Workspace[] {
    return this.byProject.get(projectId) ?? [];
  }

  all(): Workspace[] {
    return [...this.byKey.values()];
  }

  /** Clé du dossier auquel appartient un chemin (fiche de tâche, fichiers, session, navigateur, page publiée, fil d'un sous-agent, terminal), ou null. */
  keyOf(pathname: string): string | null {
    const files = pathname.match(/^(\/projects\/[^/]+\/files)(?:\/|$)/);
    if (files) return this.byKey.has(files[1]) ? files[1] : null;
    const task = pathname.match(/^(\/tasks\/[^/]+)$/);
    if (task) return this.owners.get(task[1]) ?? null;
    const session = pathname.match(/^(\/sessions\/[^/]+)(?:\/browser|\/pages\/[^/]+|\/subagents\/[^/]+|\/files(?:\/.*)?)?$/);
    if (session) return this.owners.get(session[1]) ?? null;
    const terminal = pathname.match(/^(\/terminals\/[^/]+)$/);
    if (terminal) return this.owners.get(terminal[1]) ?? null;
    return null;
  }
}

export const EMPTY_INDEX = new WorkspaceIndex([]);

/** Étape de la PR suivie d'un dossier, telle que la sidebar la reçoit. */
export type SidebarPrStage = 'PENDING' | 'DRAFT' | 'TO_MERGE' | 'MERGED' | 'CANCELLED';

/** Sessions d'un dossier de tâche et de ses éventuels autres dossiers actifs (même tâche) : l'état de la carte en découle. */
const sessionsOfTask = (ws: Pick<Workspace, 'sessions'>, siblings: Pick<Workspace, 'sessions'>[]) => [...ws.sessions, ...siblings.flatMap((w) => w.sessions)];

/**
 * Une tâche figure dans la sidebar tant qu'elle est en cours ou qu'elle attend une intervention : une de ses sessions
 * tourne ou attend une réponse ; elle est en cours sans date de réveil (au travail, ou agent arrêté : à traiter) ;
 * sa pull request attend (en préparation, brouillon, à fusionner ; à fusionner seulement pour une tâche terminée) et
 * elle n'est pas annulée. Une tâche à faire, en attente d'une date, terminée (même avec des fichiers restés sur sa
 * branche), ou annulée, n'y est plus (elle reste dans la page Tâches). La tâche de la
 * page affichée reste visible.
 */
export function sidebarTaskVisible(ws: Pick<Workspace, 'task' | 'sessions'>, pr: { stage: SidebarPrStage } | null | undefined, opts: { siblings?: Pick<Workspace, 'sessions'>[]; current?: boolean } = {}): boolean {
  const task = ws.task;
  if (!task) return false;
  if (opts.current) return true;
  const sessions = sessionsOfTask(ws, opts.siblings ?? []);
  if (sessions.some((s) => s.pendingRequestCount > 0 || s.status === 'RUNNING' || s.status === 'QUEUED' || s.status === 'PENDING')) return true;
  if (task.status === 'CANCELLED') return false;
  if (task.status === 'IN_PROGRESS' && !task.waitingSince) return true;
  // Une tâche terminée ne revient que pour une PR à fusionner : des fichiers laissés sur sa branche après la fusion
  // (maquettes, essais) font une PR « en préparation » qui n'attend personne.
  if (task.status === 'DONE') return pr?.stage === 'TO_MERGE';
  return Boolean(pr && (pr.stage === 'PENDING' || pr.stage === 'DRAFT' || pr.stage === 'TO_MERGE'));
}

/** Ton de l'état d'une tâche dans la sidebar (couleur de son icône carrée et de sa pastille). */
export type TaskTone = 'attention' | 'working' | 'waiting' | 'todo' | 'done' | 'cancelled';

/**
 * État d'une tâche tel que l'affiche sa carte dans la sidebar : une icône carrée (jamais ronde, pour ne pas la
 * confondre avec le point d'une session), un ton et un libellé toujours écrit (statut du projet, puis étiquette d'état).
 * Une tâche terminée sur laquelle un agent travaille encore est « reprise ».
 */
export function taskCardStatus(
  task: Pick<SidebarTask, 'status' | 'statusTag' | 'stateLabel' | 'stateAttention' | 'waitingSince'>,
  working = false,
): { tone: TaskTone; icon: string; label: string; tag: string | null } {
  const tag = task.statusTag?.trim() || null;
  const named = (fallback: string) => task.stateLabel?.trim() || fallback;
  if (task.status === 'DONE' && working) return { tone: 'working', icon: 'bi-square-half', label: 'Reprise', tag };
  if (task.status === 'DONE') return { tone: 'done', icon: 'bi-check-square-fill', label: named('Terminée'), tag };
  if (task.status === 'CANCELLED') return { tone: 'cancelled', icon: 'bi-x-square', label: named('Annulée'), tag };
  if (task.stateAttention) return { tone: 'attention', icon: 'bi-exclamation-square-fill', label: named('À valider'), tag };
  if (task.waitingSince && !working) return { tone: 'waiting', icon: 'bi-hourglass-split', label: 'En attente', tag };
  if (task.status === 'IN_PROGRESS') return { tone: 'working', icon: 'bi-square-half', label: named('En cours'), tag };
  return { tone: 'todo', icon: 'bi-square', label: named('À faire'), tag };
}

/**
 * Rang d'une tâche dans la sidebar, par ce qui est attendu : 0 a besoin de vous (demande en attente), 1 au travail,
 * 2 à valider (statut qui attend une personne, PR à fusionner), 3 le reste (au repos, agent arrêté, en file).
 */
export function taskCardRank(ws: Pick<Workspace, 'task' | 'sessions'>, pr: { stage: SidebarPrStage } | null | undefined, siblings: Pick<Workspace, 'sessions'>[] = []): number {
  const sessions = sessionsOfTask(ws, siblings);
  if (sessions.some((s) => s.pendingRequestCount > 0)) return 0;
  if (sessions.some((s) => s.status === 'RUNNING' && s.activity === 'BUSY')) return 1;
  if (ws.task?.stateAttention || pr?.stage === 'TO_MERGE') return 2;
  return 3;
}

/** Identifiants (UUID) présents dans des chemins d'onglets, par type, pour la sidebar d'un super administrateur. */
export function openItemsOf(paths: string[]): { projectIds: string[]; sessionIds: string[]; terminalIds: string[]; taskIds: string[] } {
  const pick = (re: RegExp) => [...new Set(paths.flatMap((p) => [...p.matchAll(re)].map((m) => m[1].toLowerCase())))].filter((id) => /^[0-9a-f-]{36}$/.test(id)).sort();
  return {
    projectIds: pick(/\/projects\/([0-9a-fA-F-]{36})/g),
    sessionIds: pick(/\/sessions\/([0-9a-fA-F-]{36})/g),
    terminalIds: pick(/\/terminals\/([0-9a-fA-F-]{36})/g),
    taskIds: pick(/\/tasks\/([0-9a-fA-F-]{36})/g),
  };
}

/** Sessions d'une personne ou d'un agent, rangées sous une ligne repliable de la sidebar. */
export interface OwnerGroup<T> {
  /** Identifiant du propriétaire (personne ou agent) : clé de l'état déplié. */
  key: string;
  owner: NonNullable<SidebarSession['owner']>;
  agent: SidebarSession['agent'] | null;
  items: T[];
}

/**
 * Sépare les dossiers d'un projet : ceux auxquels la personne participe (et le checkout principal) restent à plat,
 * ceux des autres sont rangés par propriétaire, une personne ou un agent par groupe (les sessions d'un agent toujours,
 * même demandées par la personne), pour ne pas noyer les siens sous
 * le travail des autres. Les groupes qui attendent une réponse ou travaillent passent devant, puis par nom.
 */
export function ownerGroups<T extends { session: Pick<SidebarSession, 'owner' | 'requestedBy' | 'agent' | 'status' | 'activity' | 'pendingRequestCount'> | null }>(
  items: T[],
  userId: string | null,
): { mine: T[]; groups: OwnerGroup<T>[] } {
  const mine: T[] = [];
  const byOwner = new Map<string, OwnerGroup<T>>();
  for (const item of items) {
    const s = item.session;
    // Les sessions d'un agent se rangent toujours sous lui, même lancées à la demande de la personne : sinon le travail
    // d'un agent très sollicité noierait les dossiers de la personne (comme les exécutions d'une planification).
    if (!s || !s.owner || (!s.agent && participates(s, userId))) {
      mine.push(item);
      continue;
    }
    const group = byOwner.get(s.owner.id) ?? { key: s.owner.id, owner: s.owner, agent: s.agent ?? null, items: [] };
    group.items.push(item);
    byOwner.set(s.owner.id, group);
  }
  const RANK: Record<NonNullable<WorkspaceState>, number> = { ask: 0, busy: 1, idle: 2 };
  const rank = (g: OwnerGroup<T>) => {
    const state = workspaceState(g.items.map((i) => i.session!));
    return state ? RANK[state] : 3;
  };
  const groups = [...byOwner.values()].sort((a, b) => rank(a) - rank(b) || (a.agent?.name ?? a.owner.name).localeCompare(b.agent?.name ?? b.owner.name, 'fr'));
  return { mine, groups };
}

/** Planification et les dossiers des sessions qu'elle a lancées (une ligne dans la sidebar, ses exécutions dessous). */
export interface ScheduleGroup<T> {
  key: string;
  schedule: { id: string; name: string; enabled: boolean };
  items: T[];
}

/**
 * Range sous leur planification les dossiers des sessions qu'elle a lancées (sessions d'exécution) : une seule ligne
 * par planification, ses exécutions dessous, la plus récente d'abord (ordre de la liste reçue). Le reste est rendu tel quel.
 */
export function scheduleGroups<T extends { session: Pick<SidebarSession, 'schedule'> | null }>(items: T[]): { rest: T[]; groups: ScheduleGroup<T>[] } {
  const rest: T[] = [];
  const byId = new Map<string, ScheduleGroup<T>>();
  for (const item of items) {
    const schedule = item.session?.schedule;
    if (!schedule) {
      rest.push(item);
      continue;
    }
    const group = byId.get(schedule.id) ?? { key: schedule.id, schedule, items: [] };
    group.items.push(item);
    byId.set(schedule.id, group);
  }
  return { rest, groups: [...byId.values()] };
}

/** Nom d'une session d'exécution sous la ligne de sa planification : « Revue · 07/11 12:35 » devient « 07/11 12:35 ». */
export function runLabel(sessionName: string, scheduleName: string): string {
  const prefix = `${scheduleName} · `;
  return sessionName.startsWith(prefix) && sessionName.length > prefix.length ? sessionName.slice(prefix.length) : sessionName;
}
