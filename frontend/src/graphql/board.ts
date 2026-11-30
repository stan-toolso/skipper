import { gql } from '@apollo/client';
import type { Layout, ScopeKind, WidgetDef } from '../board/types';

/** Un artefact épinglé, tel que la personne connectée le voit. */
export interface BoardArtifactInfo {
  id: string;
  viewable: boolean;
  title: string | null;
  kind: 'PAGE' | 'DATA' | 'SLIDES' | null;
  version: number | null;
  dataRefreshedAt: string | null;
  linkAccess: boolean | null;
  projectAccess: boolean | null;
  owner: { id: string; name: string } | null;
  canManage: boolean;
  /** Artefact de données : intervalle du rafraîchissement automatique (null : à la demande). */
  refreshMinutes: number | null;
  /** Une source agent est en cours de calcul par une session. */
  refreshing: boolean;
  failingSources: number;
}

/** Un artefact qu'on peut épingler (catalogue du mode « Personnaliser »). */
export interface PinnablePage {
  id: string;
  title: string;
  kind: 'PAGE' | 'DATA' | 'SLIDES';
  linkAccess: boolean;
  projectAccess: boolean;
  updatedAt: string;
  owner: { id: string; name: string };
  viewerAccess: { admin: boolean };
}

export interface BoardLayoutData {
  scope: string;
  kind: ScopeKind;
  projectId: string | null;
  layout: Layout;
  version: number;
  isDefault: boolean;
  canEdit: boolean;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
  catalog: WidgetDef[];
  artifacts: BoardArtifactInfo[];
  warnings: string[];
}

export interface BoardLayoutVersion {
  version: number;
  layout: Layout;
  reset: boolean;
  author: { id: string; name: string } | null;
  sessionId: string | null;
  note: string | null;
  createdAt: string;
}

export const BOARD_LAYOUT_FIELDS = gql`
  fragment BoardLayoutFields on BoardLayout {
    scope
    kind
    projectId
    layout
    version
    isDefault
    canEdit
    updatedAt
    updatedBy {
      id
      name
    }
    catalog {
      key
      label
      description
      region
      regions
      singleton
      params {
        key
        label
        type
        description
        min
        max
        options {
          value
          label
        }
        default
      }
    }
    artifacts {
      id
      viewable
      title
      kind
      version
      dataRefreshedAt
      linkAccess
      projectAccess
      owner {
        id
        name
      }
      canManage
      refreshMinutes
      refreshing
      failingSources
    }
    warnings
  }
`;

export const BOARD_LAYOUT = gql`
  ${BOARD_LAYOUT_FIELDS}
  query BoardLayout($scope: String!) {
    boardLayout(scope: $scope) {
      ...BoardLayoutFields
    }
  }
`;

export const BOARD_LAYOUT_HISTORY = gql`
  query BoardLayoutHistory($scope: String!) {
    boardLayoutHistory(scope: $scope) {
      version
      layout
      reset
      author {
        id
        name
      }
      sessionId
      note
      createdAt
    }
  }
`;

export const UPDATE_BOARD_LAYOUT = gql`
  ${BOARD_LAYOUT_FIELDS}
  mutation UpdateBoardLayout($scope: String!, $layout: JSON!, $note: String) {
    updateBoardLayout(scope: $scope, layout: $layout, note: $note) {
      ...BoardLayoutFields
    }
  }
`;

export const RESET_BOARD_LAYOUT = gql`
  ${BOARD_LAYOUT_FIELDS}
  mutation ResetBoardLayout($scope: String!) {
    resetBoardLayout(scope: $scope) {
      ...BoardLayoutFields
    }
  }
`;

export const RESTORE_BOARD_LAYOUT = gql`
  ${BOARD_LAYOUT_FIELDS}
  mutation RestoreBoardLayout($scope: String!, $version: Int!) {
    restoreBoardLayout(scope: $scope, version: $version) {
      ...BoardLayoutFields
    }
  }
`;

export const PIN_ARTIFACT_TO_BOARD = gql`
  ${BOARD_LAYOUT_FIELDS}
  mutation PinArtifactToBoard($scope: String!, $artifactId: ID!, $region: String, $title: String) {
    pinArtifactToBoard(scope: $scope, artifactId: $artifactId, region: $region, title: $title) {
      ...BoardLayoutFields
    }
  }
`;

/** Artefacts épinglables : ceux du projet (visibles par la personne), ou les siens et ses favoris sur l'accueil. */
export const BOARD_PINNABLE_PAGES = gql`
  query BoardPinnablePages($projectId: ID) {
    sharedPages(projectId: $projectId) {
      id
      title
      kind
      linkAccess
      projectAccess
      updatedAt
      owner {
        id
        name
      }
      viewerAccess {
        admin
      }
    }
  }
`;

export const OPEN_PAGE_TO_PROJECT = gql`
  mutation OpenSharedPageToProject($id: ID!) {
    updateSharedPage(id: $id, input: { projectAccess: true }) {
      id
      projectAccess
    }
  }
`;

// ---- Pages personnalisées et onglets d'un projet (lot 5) ---------------------------------------------------------------

export interface ProjectPageInfo {
  id: string;
  slug: string;
  title: string;
  icon: string | null;
  position: number;
}

export interface ProjectTabsSetting {
  hidden: string[];
  order: string[];
}

/** Onglets et pages d'un projet, lus par l'en-tête (cache partagé entre les pages du projet). */
export const PROJECT_TABS = gql`
  query ProjectTabs($id: ID!) {
    project(id: $id) {
      id
      gitUrl
      tabs
      pages {
        id
        slug
        title
        icon
        position
      }
    }
  }
`;

export const CREATE_PROJECT_PAGE = gql`
  mutation CreateProjectPage($projectId: ID!, $title: String!, $icon: String, $slug: String) {
    createProjectPage(projectId: $projectId, title: $title, icon: $icon, slug: $slug) {
      id
      slug
      title
      icon
      position
    }
  }
`;

export const UPDATE_PROJECT_PAGE = gql`
  mutation UpdateProjectPage($id: ID!, $title: String, $icon: String, $position: Int) {
    updateProjectPage(id: $id, title: $title, icon: $icon, position: $position) {
      id
      slug
      title
      icon
      position
    }
  }
`;

export const DELETE_PROJECT_PAGE = gql`
  mutation DeleteProjectPage($id: ID!) {
    deleteProjectPage(id: $id)
  }
`;

export const UPDATE_PROJECT_TABS = gql`
  mutation UpdateProjectTabs($projectId: ID!, $tabs: JSON!) {
    updateProjectTabs(projectId: $projectId, tabs: $tabs) {
      id
      tabs
    }
  }
`;
