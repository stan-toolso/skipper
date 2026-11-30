import { createContext, useContext, type ReactNode } from 'react';
import { Badge, Button, Nav } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { useQuery } from '@apollo/client';
import { PROJECT_UNREAD_MESSAGES } from '../graphql/conversations';
import { PROJECT_TABS, type ProjectPageInfo, type ProjectTabsSetting } from '../graphql/board';
import { effectiveTabs } from '../lib/projectTabs';
import { usePollingQuery } from '../lib/usePollingQuery';
import { useSessionLauncher } from './SessionLauncher';
import { openProjectWindow, projectWindowId } from '../lib/projectWindow';
import { useIsMobile } from '../lib/useMediaQuery';
import PagePicker from './PagePicker';

export type ProjectTab = 'overview' | 'conversations' | 'chats' | 'repo' | 'files' | 'tasks' | 'artifacts' | 'agents' | 'pullRequests' | 'deliveries' | 'context' | 'vault' | 'env' | 'schedules' | 'workflows' | 'history' | 'audit' | 'usage' | 'members' | 'settings' | 'edit' | 'pages' | 'taskStatuses' | `page:${string}`;

export interface ProjectTabItem {
  key: ProjectTab;
  label: string;
  path: string;
  icon: string;
  title?: string;
  absolute?: boolean;
  /** Réservé aux administrateurs du projet (masqué du menu de la configuration pour les autres). */
  adminOnly?: boolean;
}

/**
 * Onglets du projet : le travail de tous les jours (tableau de bord, puis les pages ajoutées par l'équipe, puis les
 * pages natives). La gestion et le paramétrage du projet sont rangés à part, dans la configuration (CONFIG_GROUPS).
 */
export const WORK_TABS: ProjectTabItem[] = [
  { key: 'overview', label: 'Tableau de bord', path: '', icon: 'bi-speedometer2', title: 'Ce qui attend une réponse, l’équipe au travail, le flux des tâches et la consommation du projet' },
  { key: 'conversations', label: 'Conversations', path: '/conversations', icon: 'bi-chat-left-text', title: 'Canaux de conversation d’équipe : mentionnez les personnes et les agents du projet, qui répondent dans le fil' },
  { key: 'tasks', label: 'Tâches', path: '/tasks', icon: 'bi-check2-square' },
  { key: 'pullRequests', label: 'Pull requests', path: '/pull-requests', icon: 'bi-git', title: 'Pull requests suivies : à fusionner, fusionnées' },
  { key: 'deliveries', label: 'Livraisons', path: '/deliveries', icon: 'bi-rocket-takeoff', title: 'Livraisons et déploiements : CI de la branche principale, mise en production sous verrou, historique (qui, quel commit, durée, résultat)' },
  { key: 'artifacts', label: 'Artefacts', path: '/artifacts', icon: 'bi-collection', title: 'Artefacts du projet : pages, tableaux de bord et diapositives publiés par les agents ; en créer un, en mettre en favori' },
  { key: 'repo', label: 'Dépôt', path: '/repo', icon: 'bi-code-square', title: 'Dépôt git : branches, commits et fichiers ; dépôt hébergé par Skipper et ses sauvegardes' },
  { key: 'files', label: 'Fichiers', path: '/files', icon: 'bi-folder2-open', title: 'Dossier du projet sur le serveur : parcourir, lire et modifier ses fichiers (projets sans dépôt git ; ceux d’un dépôt se lisent dans Dépôt)' },
];

/** Configuration du projet, par groupes : menu de gauche de ProjectConfigShell. */
export const CONFIG_GROUPS: { label: string; items: ProjectTabItem[] }[] = [
  {
    label: 'Général',
    items: [
      { key: 'settings', label: 'Réglages', path: '/settings', icon: 'bi-gear', title: 'Dossier de travail, conteneur, autorisations mémorisées, disque, clés d’API, canaux de notification, sessions en cours' },
      { key: 'edit', label: 'Informations', path: '/edit', icon: 'bi-pencil', title: 'Nom, description, instructions permanentes, modèles, dépôt git et conteneur', adminOnly: true },
      { key: 'pages', label: 'Onglets et pages', path: '/tabs', icon: 'bi-layout-text-window', title: 'Onglets affichés dans le projet, leur ordre et les pages personnalisées' },
      { key: 'taskStatuses', label: 'Statuts des tâches', path: '/task-statuses', icon: 'bi-kanban', title: 'Statuts que prennent les tâches du projet (colonnes du kanban), leurs libellés et leur ordre' },
    ],
  },
  {
    label: 'Équipe',
    items: [
      { key: 'members', label: 'Membres', path: '/members', icon: 'bi-people', title: 'Personnes et agents du projet : rôles, invitations par e-mail, retraits' },
      { key: 'agents', label: 'Agents', path: '/agents', icon: 'bi-robot', title: 'Agents du projet (Product Manager, Developer…) : membres qui ne sont pas des personnes, avec leurs comptes, instructions et déclencheurs' },
    ],
  },
  {
    label: 'Ce que voient les agents',
    items: [
      { key: 'context', label: 'Contexte', path: '/context', icon: 'bi-journal-text', title: 'Bibliothèque d’instructions consultée par les agents' },
      { key: 'vault', label: 'Coffre', path: '/vault', icon: 'bi-shield-lock', title: 'Serveurs, bases, API, sites et comptes utilisables par les agents' },
      { key: 'env', label: 'Environnement', path: '/env', icon: 'bi-file-earmark-lock', title: 'Fichiers .env (ou autres) écrits dans chaque nouvelle session, avec des valeurs du coffre' },
    ],
  },
  {
    label: 'Automatisations',
    items: [
      { key: 'schedules', label: 'Tâches récurrentes', path: '/schedules', icon: 'bi-alarm', title: 'Tâches créées et confiées à une session à heures fixes : prochaines échéances, historique des exécutions' },
      { key: 'workflows', label: 'Workflows', path: '/workflows', icon: 'bi-diagram-3', title: 'Workflows : enchaînements d’appels de modèle, de sessions et de tâches' },
    ],
  },
  {
    label: 'Suivi',
    items: [
      { key: 'usage', label: 'Consommation', path: '/usage', icon: 'bi-bar-chart-line', title: 'Coût du projet par jour, semaine, modèle et session ; budget mensuel' },
      { key: 'audit', label: 'Journal', path: '/audit', icon: 'bi-list-check', title: 'Journal d’audit : qui a fait quoi, personnes et agents (sessions, demandes, tâches, membres, coffre, git…), avec filtres et export CSV' },
      { key: 'history', label: 'Historique', path: '/history', icon: 'bi-clock-history', title: 'Sessions et work sessions archivées' },
    ],
  },
];

export const CONFIG_ITEMS: ProjectTabItem[] = CONFIG_GROUPS.flatMap((g) => g.items);

/** Toutes les pages d'un projet (travail et configuration). */
export const TABS: ProjectTabItem[] = [...WORK_TABS, ...CONFIG_ITEMS];

/** Dans l'espace Configuration (ProjectConfigShell), l'en-tête d'une page se réduit au titre de la section et à ses actions. */
export const ProjectConfigContext = createContext(false);

/** Non-lus des canaux du projet, sur l'onglet Conversations (relevé toutes les 30 s). */
function UnreadBadge({ projectId }: { projectId: string }) {
  const { data } = usePollingQuery<{ project: { id: string; unreadMessages: number } | null }>(PROJECT_UNREAD_MESSAGES, { variables: { id: projectId }, pollInterval: 30_000 });
  const n = data?.project?.unreadMessages ?? 0;
  if (!n) return null;
  return (
    <Badge bg="primary" pill className="ms-1 project-tab-badge">
      {n}
    </Badge>
  );
}

/** Onglets d'un invité du projet (conversations et artefacts partagés seulement) : les conversations, rien d'autre. */
const GUEST_TABS: ProjectTabItem[] = TABS.filter((t) => t.key === 'conversations');

/** Onglets de l'espace personnel : pas de workflows, mais les chats (qui ont leur propre page). */
const PERSONAL_TABS: ProjectTabItem[] = [
  { key: 'overview', label: 'Aperçu', path: '', icon: 'bi-person-circle' },
  { key: 'chats', label: 'Chats', path: '/chats', icon: 'bi-chat-left-text', title: 'Conversations légères, sans dossier de travail, avec accès à tous vos projets', absolute: true },
  ...(['files', 'tasks', 'artifacts', 'context', 'vault', 'env', 'schedules', 'history'] as const).map((k) => TABS.find((t) => t.key === k)!),
];

export interface ProjectHeaderProject {
  id: string;
  name: string;
  description?: string | null;
  myRole?: 'ADMIN' | 'MEMBER' | 'VIEWER' | 'GUEST';
  /** Espace personnel : en-tête « Mon espace personnel », sans retour aux projets, onglets propres. */
  isPersonal?: boolean;
}

/**
 * En-tête commun des pages d'un projet : retour à la liste, nom, description, actions (nouvelle session, configuration,
 * actions propres à la page), puis la barre d'onglets qui mène aux pages de travail du projet (tableau de bord, tâches,
 * conversations…). Les onglets sont des liens : chaque page garde sa route et son onglet du workbench.
 *
 * Sur mobile (useIsMobile), l'en-tête tient en deux lignes : le nom et « Nouvelle session », puis un sélecteur de page
 * (PagePicker) qui ouvre une feuille listant toutes les pages, avec « Configuration » en bas ; les actions propres à la
 * page viennent en dessous. Ni retour « Projets », ni description, ni fenêtre dédiée : pas la place, et le tiroir de
 * la sidebar mène déjà aux projets.
 */
export default function ProjectHeader({ project, active, actions }: { project: ProjectHeaderProject; active: ProjectTab; actions?: ReactNode }) {
  if (useContext(ProjectConfigContext)) return <ConfigSectionHeader active={active} actions={actions} />;
  return <WorkHeader project={project} active={active} actions={actions} />;
}

/** Titre d'une section de la configuration (le nom du projet et le menu sont dans ProjectConfigShell). */
function ConfigSectionHeader({ active, actions }: { active: ProjectTab; actions?: ReactNode }) {
  const mobile = useIsMobile();
  const item = CONFIG_ITEMS.find((t) => t.key === active);
  // Sur mobile, le sélecteur « Configuration › Section » du cadre nomme déjà la section : seul son sous-titre reste.
  return (
    <div className="d-flex align-items-start justify-content-between flex-wrap gap-2 mb-3 project-config-section">
      <div style={{ flex: '1 1 280px', minWidth: 0 }}>
        {!mobile && <h2 className="h4 mb-0">{item?.label}</h2>}
        {item?.title && <div className="small text-secondary">{item.title}</div>}
      </div>
      {actions && <div className="d-flex gap-2 flex-wrap align-items-center ms-auto">{actions}</div>}
    </div>
  );
}

function WorkHeader({ project, active, actions }: { project: ProjectHeaderProject; active: ProjectTab; actions?: ReactNode }) {
  const { openNewSession } = useSessionLauncher();
  const mobile = useIsMobile();
  const canWrite = project.myRole === 'ADMIN' || project.myRole === 'MEMBER';
  const guest = project.myRole === 'GUEST';
  const personal = Boolean(project.isPersonal);
  // Onglets masqués, ordre et pages personnalisées : une requête légère, partagée par toutes les pages du projet (cache).
  // Pas pour un invité (ces champs lui sont fermés) : il n'a que les conversations.
  const { data: tabsData } = useQuery<{ project: { id: string; gitUrl: string | null; tabs: ProjectTabsSetting | null; pages: ProjectPageInfo[] } | null }>(PROJECT_TABS, { variables: { id: project.id }, skip: personal || guest, fetchPolicy: 'cache-first' });
  // « Fichiers » : seulement pour un projet sans dépôt git (sinon « Dépôt » montre les fichiers, et le checkout principal n'est pas où l'on travaille).
  const projectTabs = tabsData?.project && !tabsData.project.gitUrl ? WORK_TABS : WORK_TABS.filter((t) => t.key !== 'files');
  const tabs = personal ? PERSONAL_TABS : guest ? GUEST_TABS : effectiveTabs(projectTabs, tabsData?.project?.tabs, tabsData?.project?.pages ?? []);
  const linkOf = (t: ProjectTabItem) => (t.absolute ? t.path : `/projects/${project.id}${t.path}`);
  const badgeOf = (t: ProjectTabItem) => (t.key === 'conversations' && !personal ? <UnreadBadge projectId={project.id} /> : null);
  const title = personal ? 'Mon espace personnel' : project.name;
  const configLink = !personal && !guest ? `/projects/${project.id}/settings` : null;
  const editLink = personal && project.myRole === 'ADMIN' ? `/projects/${project.id}/edit` : null;
  return (
    <div className="project-head">
      <div className="project-head-row">
        <div className="project-head-title">
          {!mobile &&
            (personal ? (
              <Link to="/" className="small">
                ← Tableau de bord
              </Link>
            ) : projectWindowId || guest ? null : (
              <Link to="/projects" className="small">
                ← Projets
              </Link>
            ))}
          <h1 className="h3 mb-0 project-head-name" title={title}>
            {title}
          </h1>
          {!mobile && (personal ? <div className="text-secondary">Vos sessions, chats et tâches, à vous seul ; les agents y ont accès à tous vos projets.</div> : project.description && <div className="text-secondary">{project.description}</div>)}
        </div>
        <div className="project-head-actions">
          {canWrite && (
            <Button size="sm" onClick={() => openNewSession({ projectId: project.id })}>
              <i className="bi bi-plus-lg me-1" /> Nouvelle session
            </Button>
          )}
          {!mobile && !personal && !projectWindowId && !guest && (
            <Button size="sm" variant="outline-secondary" onClick={() => openProjectWindow(project.id)} title="Ouvrir dans une nouvelle fenêtre dédiée à ce projet : sidebar, notifications, messages et recherche limités au projet" aria-label="Ouvrir dans une nouvelle fenêtre">
              <i className="bi bi-window-plus" />
            </Button>
          )}
          {!mobile && editLink && (
            <Button as={Link as any} to={editLink} size="sm" variant="outline-secondary">
              Modifier
            </Button>
          )}
          {!mobile && configLink && (
            <Button as={Link as any} to={configLink} size="sm" variant="outline-secondary" title="Configuration du projet : réglages, membres, agents, contexte, coffre, tâches récurrentes, consommation…">
              <i className="bi bi-gear me-1" /> Configuration
            </Button>
          )}
          {!mobile && actions}
        </div>
      </div>
      {mobile ? (
        <>
          {/* Une seule page et rien d'autre à proposer (invité : les conversations) : pas de sélecteur. */}
          {(tabs.length > 1 || configLink || editLink) && (
            <PagePicker
              className="project-head-picker"
              title={title}
              active={active}
              groups={[{ items: tabs.map((t) => ({ key: t.key, label: t.label, icon: t.icon, to: linkOf(t), title: t.title, badge: badgeOf(t) })) }]}
              footer={
                configLink ? (
                  <Link to={configLink} className="pnav-item" title="Configuration du projet : réglages, membres, agents, contexte, coffre, tâches récurrentes, consommation…">
                    <i className="bi bi-gear pnav-item-icon" />
                    <span className="pnav-item-label">Configuration</span>
                    <i className="bi bi-chevron-right pnav-item-go" />
                  </Link>
                ) : editLink ? (
                  <Link to={editLink} className="pnav-item">
                    <i className="bi bi-pencil pnav-item-icon" />
                    <span className="pnav-item-label">Modifier</span>
                    <i className="bi bi-chevron-right pnav-item-go" />
                  </Link>
                ) : null
              }
            />
          )}
          {actions && <div className="project-head-page-actions">{actions}</div>}
        </>
      ) : (
        <Nav variant="tabs" className="project-tabs mb-3" activeKey={active}>
          {tabs.map((t) => (
            <Nav.Item key={t.key}>
              <Nav.Link as={Link as any} to={linkOf(t)} eventKey={t.key} title={t.title}>
                <i className={`bi ${t.icon} me-1`} />
                {t.label}
                {badgeOf(t)}
              </Nav.Link>
            </Nav.Item>
          ))}
        </Nav>
      )}
    </div>
  );
}
