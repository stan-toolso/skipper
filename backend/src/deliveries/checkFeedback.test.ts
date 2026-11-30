import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  sent: [] as Array<{ id: string; text: string; opts: Record<string, unknown> }>,
  sessions: {} as Record<string, Record<string, unknown>>,
  users: {} as Record<string, { kind: string }>,
  pr: { id: 'pr1', status: 'open', number: 12, title: 'Écran', headBranch: 'task/x' } as Record<string, unknown>,
  developer: null as Record<string, unknown> | null,
  failed: 1,
  listener: null as null | ((c: unknown) => Promise<void>),
}));

vi.mock('../sessions/service.js', () => ({ sessionService: { sendMessage: async (id: string, text: string, _f: unknown, opts: Record<string, unknown>) => void m.sent.push({ id, text, opts }) } }));
vi.mock('../sessions/repository.js', () => ({ sessionRepository: { findById: async (id: string) => m.sessions[id] ?? null } }));
vi.mock('../users/repository.js', () => ({ userRepository: { findById: async (id: string) => m.users[id] ?? null } }));
vi.mock('../pullRequests/service.js', () => ({ trackedPullRequestService: { get: async () => m.pr } }));
vi.mock('../pullRequests/conflicts.js', () => ({ pullRequestSession: async () => m.developer }));
vi.mock('./attestedChecks.js', () => ({
  STATUS_LABELS: { queued: 'en file', running: 'en cours', passed: 'vert', failed: 'rouge', error: "n'a pas pu s'exécuter", cancelled: 'annulé' },
  attestedChecks: {
    failedCount: async () => m.failed,
    onFinished: (_n: string, fn: (c: unknown) => Promise<void>) => void (m.listener = fn),
  },
}));

const { registerCheckFeedback } = await import('./checkFeedback.js');
registerCheckFeedback();

const check = (over: Record<string, unknown> = {}) => ({ id: 'c1', sha: 'abc1234567', branch: 'task/x', command: './test.sh ci', seconds: 180, log: 'FAIL back/plan.test.ts', error: null, status: 'failed', trigger: 'push', pullRequestId: 'pr1', requestedBySessionId: null, ...over });

beforeEach(() => {
  m.sent = [];
  m.sessions = { agentSession: { id: 'agentSession', ownerId: 'emil', takenOverById: null, archivedAt: null }, humanSession: { id: 'humanSession', ownerId: 'stan', takenOverById: null, archivedAt: null } };
  m.users = { emil: { kind: 'agent' }, stan: { kind: 'human' } };
  m.developer = m.sessions.agentSession;
  m.failed = 1;
});

describe('retour du résultat des contrôles aux sessions', () => {
  it('la session qui a demandé le contrôle reçoit le résultat, vert comme rouge', async () => {
    await m.listener!(check({ status: 'passed', trigger: 'agent', requestedBySessionId: 'humanSession', pullRequestId: null }));
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]).toMatchObject({ id: 'humanSession' });
    expect(m.sent[0].text).toContain('[Contrôle]');
    expect(m.sent[0].text).toContain('vert');
  });

  it('un commit poussé rouge revient à la session de la PR menée par un agent, une seule fois', async () => {
    await m.listener!(check());
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].id).toBe('agentSession');
    expect(m.sent[0].text).toContain('[Contrôle attesté]');
    expect(m.sent[0].text).toContain('FAIL back/plan.test.ts');
    // Demandé par cette même session : un seul message (le résultat).
    m.sent = [];
    await m.listener!(check({ trigger: 'agent', requestedBySessionId: 'agentSession' }));
    expect(m.sent).toHaveLength(1);
  });

  it('pas d’instruction automatique à une session menée par une personne, sauf politique de livraison', async () => {
    m.developer = m.sessions.humanSession;
    await m.listener!(check());
    expect(m.sent).toEqual([]);
    await m.listener!(check({ trigger: 'policy' }));
    expect(m.sent).toHaveLength(1);
  });

  it('au-delà de la limite de commits rouges, plus rien n’est renvoyé', async () => {
    m.failed = 6;
    await m.listener!(check());
    expect(m.sent).toEqual([]);
  });
});
