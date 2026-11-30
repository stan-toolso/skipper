import { gql } from '@apollo/client';
import type { TaskStatus } from './operations';

/**
 * Pull requests suivies : l'objet Skipper qui matérialise une PR GitHub (statut, étape, note),
 * rattaché à un projet et le plus souvent à une tâche. La PR GitHub en direct reste `PullRequest` (operations.ts).
 */

export type TrackedPullRequestStatus = 'PENDING' | 'OPEN' | 'MERGED' | 'CLOSED';
export type PullRequestStage = 'PENDING' | 'DRAFT' | 'TO_MERGE' | 'MERGED' | 'CANCELLED';
export const PR_STAGES: PullRequestStage[] = ['PENDING', 'DRAFT', 'TO_MERGE', 'MERGED', 'CANCELLED'];

export interface TrackedPullRequest {
  id: string;
  /** Dépôt GitHub « owner/name » (vide sans GitHub). */
  repo: string;
  /** La PR est dans un autre dépôt que celui du projet. */
  foreignRepo: boolean;
  /** Null tant que la PR est en préparation (pas encore ouverte sur GitHub). */
  number: number | null;
  url: string;
  title: string;
  headBranch: string;
  baseBranch: string;
  status: TrackedPullRequestStatus;
  isDraft: boolean;
  stage: PullRequestStage;
  worksession: { id: string; name: string; branch: string } | null;
  localCommits: number | null;
  localChanges: number | null;
  checksState: string | null;
  reviewDecision: string | null;
  mergeable: string | null;
  syncedAt: string | null;
  mergeSha: string | null;
  note: string;
  createdByType: 'human' | 'agent' | 'system';
  openedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  project: { id: string; name: string };
  task: { id: string; title: string; status: TaskStatus } | null;
  createdBy: { id: string; name: string } | null;
  createdBySession: { id: string; name: string } | null;
  /** Dernier contrôle attesté (contrôle du dépôt lancé par Skipper sur un commit de la PR, dans un dossier propre). */
  attestedCheck?: AttestedCheck | null;
  /** Niveau de risque évalué par la politique de livraison (0 à 3). */
  /** Où en est la politique de livraison pour cette PR (PR ouvertes seulement). */
  policyState?: { action: string; reason: string; until: string | null; updatedAt: string } | null;
  risk?: { level: number; reasons: string[]; sha: string; vetoUntil?: string | null; blockedAt?: string | null; blockedReason?: string | null; autoMergedAt?: string | null } | null;
  /** Session d'agent rattachée (dossier de la branche, sinon session qui a ouvert la PR) : reçoit la demande de résolution des conflits. */
  session: { id: string; name: string; status: string; activity?: string | null } | null;
}

/** PR qu'un agent peut relire : dans le dépôt du projet, ouverte, ou en préparation avec son dossier de travail. */
export const canRequestReview = (pr: Pick<TrackedPullRequest, 'status' | 'foreignRepo' | 'worksession'>) => !pr.foreignRepo && (pr.status === 'OPEN' || (pr.status === 'PENDING' && pr.worksession != null));

/** Une PR ouverte dont GitHub signale des conflits avec la base, et à laquelle une session peut les résoudre. */
export const canResolveConflicts = (pr: Pick<TrackedPullRequest, 'status' | 'mergeable' | 'session'>) => pr.status === 'OPEN' && pr.mergeable === 'CONFLICTING' && pr.session != null;

/** Sous-ensemble porté par une tâche (listes, grille, carte). */
export interface AttestedCheck {
  id: string;
  sha: string;
  status: 'QUEUED' | 'RUNNING' | 'PASSED' | 'FAILED' | 'ERROR' | 'CANCELLED';
  source: 'SKIPPER' | 'PR_OPEN';
  startedAt?: string | null;
  command: string | null;
  seconds: number | null;
  finishedAt: string | null;
}

export type TrackedPullRequestSummary = Pick<TrackedPullRequest, 'attestedCheck' | 'risk' | 'policyState' | 'id' | 'repo' | 'foreignRepo' | 'number' | 'url' | 'title' | 'status' | 'isDraft' | 'stage' | 'checksState' | 'reviewDecision' | 'mergeable' | 'headBranch' | 'baseBranch' | 'note' | 'mergedAt' | 'worksession' | 'localCommits' | 'localChanges'>;

/** Référence courte : « #42 », « owner/name#42 » dans un autre dépôt, la branche pour une PR en préparation. */
export function prRef(pr: Pick<TrackedPullRequest, 'number' | 'repo' | 'foreignRepo' | 'headBranch'>): string {
  if (pr.number == null) return pr.headBranch;
  return pr.foreignRepo ? `${pr.repo}#${pr.number}` : `#${pr.number}`;
}

/** Forge d'une PR suivie d'après son URL : GitLab (merge request), GitHub, sinon la forge de Skipper. */
export function forgeOfUrl(url: string | null | undefined): string {
  if (!url) return 'la forge';
  if (/\/-\/merge_requests\/\d+/.test(url)) return 'GitLab';
  if (/^https?:\/\/(www\.)?github\.com\//i.test(url)) return 'GitHub';
  return 'Forgejo';
}

/** Travail local d'une PR en préparation : « 3 commits, 2 fichiers non commités ». */
export function localWorkText(pr: Pick<TrackedPullRequest, 'localCommits' | 'localChanges'>): string {
  const parts: string[] = [];
  if (pr.localCommits) parts.push(`${pr.localCommits} commit${pr.localCommits > 1 ? 's' : ''}`);
  if (pr.localChanges) parts.push(`${pr.localChanges} fichier${pr.localChanges > 1 ? 's' : ''} non commité${pr.localChanges > 1 ? 's' : ''}`);
  return parts.join(', ');
}

export const TRACKED_PULL_REQUEST_FIELDS = gql`
  fragment TrackedPullRequestFields on TrackedPullRequest {
    id
    repo
    foreignRepo
    number
    url
    title
    headBranch
    baseBranch
    status
    isDraft
    stage
    worksession {
      id
      name
      branch
    }
    localCommits
    localChanges
    checksState
    policyState {
      action
      reason
      until
      updatedAt
    }
    risk {
      level
      reasons
      sha
      vetoUntil
      blockedAt
      blockedReason
      autoMergedAt
    }
    attestedCheck {
      id
      sha
      status
      source
      command
      seconds
      startedAt
      finishedAt
    }
    reviewDecision
    mergeable
    syncedAt
    mergeSha
    note
    createdByType
    openedAt
    mergedAt
    closedAt
    createdAt
    updatedAt
    project {
      id
      name
    }
    task {
      id
      title
      status
    }
    createdBy {
      id
      name
    }
    createdBySession {
      id
      name
    }
    session {
      id
      name
      status
      activity
    }
  }
`;

/** Champs d'une PR suivie sur une tâche (grille, carte, page de la tâche). */
export const TASK_PULL_REQUEST_FIELDS = gql`
  fragment TaskPullRequestFields on TrackedPullRequest {
    id
    repo
    foreignRepo
    number
    url
    title
    status
    isDraft
    stage
    worksession {
      id
      name
      branch
    }
    localCommits
    localChanges
    checksState
    policyState {
      action
      reason
      until
      updatedAt
    }
    risk {
      level
      reasons
      sha
      vetoUntil
      blockedAt
      blockedReason
      autoMergedAt
    }
    attestedCheck {
      id
      sha
      status
      source
      command
      seconds
      startedAt
      finishedAt
    }
    reviewDecision
    mergeable
    headBranch
    baseBranch
    note
    mergedAt
  }
`;

export const PULL_REQUESTS = gql`
  ${TRACKED_PULL_REQUEST_FIELDS}
  query PullRequests($projectId: ID, $taskId: ID, $status: [TrackedPullRequestStatus!], $stage: [PullRequestStage!], $limit: Int) {
    pullRequests(projectId: $projectId, taskId: $taskId, status: $status, stage: $stage, limit: $limit) {
      ...TrackedPullRequestFields
    }
  }
`;

export const REGISTER_PULL_REQUEST = gql`
  ${TRACKED_PULL_REQUEST_FIELDS}
  mutation RegisterPullRequest($projectId: ID!, $url: String, $number: Int, $taskId: ID, $note: String) {
    registerPullRequest(projectId: $projectId, url: $url, number: $number, taskId: $taskId, note: $note) {
      ...TrackedPullRequestFields
    }
  }
`;

export const UPDATE_PULL_REQUEST = gql`
  ${TRACKED_PULL_REQUEST_FIELDS}
  mutation UpdatePullRequest($id: ID!, $input: UpdateTrackedPullRequestInput!) {
    updatePullRequest(id: $id, input: $input) {
      ...TrackedPullRequestFields
    }
  }
`;

export const DELETE_PULL_REQUEST = gql`
  mutation DeletePullRequest($id: ID!) {
    deletePullRequest(id: $id)
  }
`;

/** Politique de livraison : bloquer (ou débloquer) la fusion automatique d'une PR. */
export const BLOCK_AUTO_MERGE = gql`
  mutation BlockAutoMerge($pullRequestId: ID!, $reason: String) {
    blockAutoMerge(pullRequestId: $pullRequestId, reason: $reason) {
      id
      risk {
        level
        reasons
        sha
        vetoUntil
        blockedAt
        blockedReason
        autoMergedAt
      }
    }
  }
`;
export const UNBLOCK_AUTO_MERGE = gql`
  mutation UnblockAutoMerge($pullRequestId: ID!) {
    unblockAutoMerge(pullRequestId: $pullRequestId) {
      id
      risk {
        level
        reasons
        sha
        vetoUntil
        blockedAt
        blockedReason
        autoMergedAt
      }
    }
  }
`;

export const RESOLVE_PULL_REQUEST_CONFLICTS = gql`
  mutation ResolvePullRequestConflicts($id: ID!) {
    resolvePullRequestConflicts(id: $id) {
      id
      name
      status
    }
  }
`;

/** Revue de code par un agent : branche (dossier de travail) ou PR suivie ; renvoie la session de relecture. */
export const REQUEST_CODE_REVIEW = gql`
  mutation RequestCodeReview($projectId: ID!, $worksessionId: ID, $pullRequestId: ID) {
    requestCodeReview(projectId: $projectId, worksessionId: $worksessionId, pullRequestId: $pullRequestId) {
      id
      name
      status
    }
  }
`;

export const SYNC_PULL_REQUESTS = gql`
  ${TRACKED_PULL_REQUEST_FIELDS}
  mutation SyncPullRequests($projectId: ID!) {
    syncPullRequests(projectId: $projectId) {
      ...TrackedPullRequestFields
    }
  }
`;

/** Ce que la page des pull requests d'un projet doit savoir du projet (en-tête commun, dépôt). */
export const PULL_REQUESTS_PROJECT = gql`
  query PullRequestsProject($id: ID!) {
    project(id: $id) {
      id
      name
      description
      myRole
      isPersonal
      gitUrl
    }
  }
`;

/** Requêtes à rafraîchir après une action sur une PR suivie (page du projet, tâche, grille, tableau de bord). */
export const TRACKED_PR_REFETCH = ['PullRequests', 'TaskPage', 'Tasks', 'Dashboard', 'Inbox', 'InboxCounts'];

/** Ordre d'affichage des étapes : ce qui attend une action d'abord. */
export const STAGE_ORDER: PullRequestStage[] = ['TO_MERGE', 'DRAFT', 'PENDING', 'MERGED', 'CANCELLED'];

export const STAGE_LABELS: Record<PullRequestStage, { label: string; plural: string; icon: string; cls: string; hint: string }> = {
  TO_MERGE: { label: 'à fusionner', plural: 'À fusionner', icon: 'bi-git', cls: 'pr-stage-to_merge', hint: 'Ouverte : à relire et fusionner' },
  DRAFT: { label: 'brouillon', plural: 'Brouillons', icon: 'bi-pencil', cls: 'pr-stage-draft', hint: 'Ouverte en brouillon sur GitHub' },
  PENDING: { label: 'en préparation', plural: 'En préparation', icon: 'bi-code-slash', cls: 'pr-stage-pending', hint: 'La branche porte des modifications, aucune pull request n’est ouverte' },
  MERGED: { label: 'fusionnée', plural: 'Fusionnées', icon: 'bi-check2-circle', cls: 'pr-stage-merged', hint: 'Fusionnée dans la base' },
  CANCELLED: { label: 'annulée', plural: 'Annulées', icon: 'bi-x-circle', cls: 'pr-stage-cancelled', hint: 'Fermée sans fusion' },
};

/**
 * L'onglet actif regarde un projet (useWatchPullRequests) : le serveur synchronise ses PR avec GitHub au plus toutes
 * les 10 s et renvoie les PR en cours et celles terminées récemment. Le cache Apollo, normalisé par identifiant, met
 * à jour toutes les vues qui affichent ces PR (sidebar, fiche et grille des tâches, page des PR).
 */
export const WATCH_PULL_REQUESTS = gql`
  ${TASK_PULL_REQUEST_FIELDS}
  mutation WatchPullRequests($projectId: ID!) {
    watchPullRequests(projectId: $projectId) {
      ...TaskPullRequestFields
      syncedAt
    }
  }
`;
