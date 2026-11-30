import { gql } from '@apollo/client';

/** Contrôle d'une tâche : une exécution, par Skipper, du contrôle déclaré par le dépôt (.skipper/ci.json de la base). */
export type CheckStatus = 'QUEUED' | 'RUNNING' | 'PASSED' | 'FAILED' | 'ERROR' | 'CANCELLED';
export type CheckTrigger = 'PUSH' | 'POLICY' | 'AGENT' | 'MANUAL' | 'PR_OPEN' | 'DEPLOY';

export interface TaskCheck {
  id: string;
  sha: string;
  branch: string | null;
  status: CheckStatus;
  trigger: CheckTrigger;
  command: string | null;
  timeoutSeconds: number | null;
  seconds: number | null;
  exitCode: number | null;
  log: string | null;
  error: string | null;
  attempts: number;
  queuePosition: number | null;
  requestedBy: { id: string; name: string } | null;
  requestedBySession: { id: string; name: string } | null;
  cancelledBy: { id: string; name: string } | null;
  pullRequest: { id: string; number: number | null } | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

const CHECK_FIELDS = gql`
  fragment TaskCheckFields on AttestedCheck {
    id
    sha
    branch
    status
    trigger
    command
    timeoutSeconds
    seconds
    exitCode
    log
    error
    attempts
    queuePosition
    requestedBy {
      id
      name
    }
    requestedBySession {
      id
      name
    }
    cancelledBy {
      id
      name
    }
    pullRequest {
      id
      number
    }
    createdAt
    startedAt
    finishedAt
  }
`;

export const TASK_CHECKS = gql`
  ${CHECK_FIELDS}
  query TaskChecks($id: ID!, $limit: Int) {
    task(id: $id) {
      id
      checkConfigured
      checks(limit: $limit) {
        ...TaskCheckFields
      }
    }
  }
`;

export const RUN_TASK_CHECK = gql`
  ${CHECK_FIELDS}
  mutation RunTaskCheck($taskId: ID!, $rerun: Boolean) {
    runTaskCheck(taskId: $taskId, rerun: $rerun) {
      ...TaskCheckFields
    }
  }
`;

export const CANCEL_TASK_CHECK = gql`
  ${CHECK_FIELDS}
  mutation CancelTaskCheck($taskId: ID!, $id: ID!) {
    cancelTaskCheck(taskId: $taskId, id: $id) {
      ...TaskCheckFields
    }
  }
`;

export const CHECK_STATUS: Record<CheckStatus, { icon: string; cls: string; label: string }> = {
  QUEUED: { icon: 'bi-clock', cls: 'text-secondary', label: 'en file' },
  RUNNING: { icon: 'bi-hourglass-split', cls: 'text-primary', label: 'en cours' },
  PASSED: { icon: 'bi-shield-check', cls: 'text-success', label: 'vert' },
  FAILED: { icon: 'bi-shield-x', cls: 'text-danger', label: 'rouge' },
  ERROR: { icon: 'bi-shield-exclamation', cls: 'text-warning', label: "n'a pas pu s'exécuter" },
  CANCELLED: { icon: 'bi-slash-circle', cls: 'text-secondary', label: 'annulé' },
};

export const CHECK_TRIGGER: Record<CheckTrigger, string> = {
  PUSH: 'commit poussé',
  POLICY: 'politique de livraison',
  AGENT: 'demandé par un agent',
  MANUAL: 'lancé à la main',
  PR_OPEN: "à l'ouverture de la PR",
  DEPLOY: 'mise en production',
};

/** Durée lisible : « 45 s », « 12 min 3 s ». */
export function checkDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
}
