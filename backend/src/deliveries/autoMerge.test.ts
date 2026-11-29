import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeliveryPolicy } from './policy.js';

const m = vi.hoisted(() => ({
  policy: null as DeliveryPolicy | null,
  saved: [] as Array<{ rules: unknown; userId: string; opts?: unknown }>,
  deleted: 0,
  prs: [] as Array<Record<string, unknown>>,
  tasks: {} as Record<string, { id: string; tags: string[] }>,
  sessions: [] as Array<Record<string, unknown>>,
  deliveries: [] as Array<{ status: string }>,
  role: 'admin' as string | null,
  head: 'abc' as string | null,
  reviewsRequested: [] as Array<{ target: unknown; userId: string; opts: unknown }>,
  delivered: [] as Array<Record<string, unknown>>,
  deliverError: null as string | null,
  notified: [] as Array<{ type: string }>,
  checkConfig: null as { command: string; timeoutSeconds: number } | null,
  checks: {} as Record<string, { status: string; attempts: number; pullRequestId: string | null }>,
  failedChecks: 0,
  started: [] as Array<{ sha: string; command: string }>,
  sent: [] as Array<{ id: string; text: string }>,
  taskUpdates: [] as Array<{ id: string; input: unknown }>,
  devSession: { id: 'dev1' } as { id: string } | null,
  riskConfig: null as unknown,
  rulesRisk: { level: 0, reasons: [] } as { level: number; reasons: string[] },
  risks: {} as Record<string, Record<string, unknown> & { approvalAskedAt: Date | null }>,
  deployConfig: null as unknown,
  comments: [] as Array<{ id: string; body: string }>,
  files: [] as string[],
  bumpDirs: [] as string[],
  bumped: new Set<string>(),
  regressions: [] as Array<{ taskId: string; taskTitle: string; pullRequestId: string; files: string[]; recent?: boolean }>,
  autoMergedCount: 0,
  vetoSuspended: [] as string[],
  digestClaims: [] as string[],
  posted: [] as Array<{ id: string; body: string }>,
  states: [] as Array<{ id: string; action: string; reason: string; until: Date | null }>,
}));

vi.mock('../git/service.js', () => ({ headCommitOf: async () => m.head }));
vi.mock('../notifications/service.js', () => ({ notificationService: { notify: async (n: { type: string }) => void m.notified.push(n) } }));
vi.mock('../projects/service.js', () => ({ projectService: { get: async () => ({ id: 'p', name: 'Curso', slug: 'curso', gitUrl: 'https://github.com/acme/app.git' }) } }));
vi.mock('../pullRequests/service.js', () => ({
  projectRepoName: () => 'acme/app',
  foreignRepoOf: (pr: { repo: string }, repo: string) => (pr.repo.toLowerCase() === repo ? null : { owner: 'x', name: 'y' }),
  trackedPullRequestService: { list: async () => m.prs, get: async (id: string) => m.prs.find((p) => p.id === id) },
}));
vi.mock('../reviews/service.js', () => ({
  reviewService: {
    onReported: () => undefined,
    request: async (target: unknown, userId: string, opts: unknown) => {
      m.reviewsRequested.push({ target, userId, opts });
      return { id: 'rs-new' };
    },
  },
}));
vi.mock('../sessions/repository.js', () => ({ sessionRepository: { list: async () => m.sessions } }));
vi.mock('../sessions/service.js', () => ({ sessionService: { sendMessage: async (id: string, text: string) => void m.sent.push({ id, text }) } }));
vi.mock('../pullRequests/conflicts.js', () => ({ pullRequestSession: async () => m.devSession }));
vi.mock('../tasks/repository.js', () => ({ taskRepository: { findById: async (id: string) => m.tasks[id] ?? null } }));
vi.mock('../tasks/service.js', () => ({
  taskService: {
    update: async (id: string, input: unknown) => void m.taskUpdates.push({ id, input }),
    addComment: async (id: string, body: string) => void m.comments.push({ id, body }),
  },
}));
vi.mock('./riskService.js', () => ({
  riskService: {
    configFor: async () => m.riskConfig,
    assessRules: async () => m.rulesRisk,
    changes: async () => m.files.map((path) => ({ path, added: 1, deleted: 0 })),
    activeBumpDirs: async () => m.bumpDirs,
    announceVeto: async (id: string, _sha: string, until: Date) => {
      if (m.risks[id]?.vetoUntil) return false;
      m.risks[id].vetoUntil = until;
      return true;
    },
    markAutoMerged: async (id: string) => void (m.risks[id] && (m.risks[id].autoMergedAt = new Date())),
    block: async (id: string, userId: string, reason: string | null) => (m.risks[id] ? Object.assign(m.risks[id], { blockedAt: new Date(), blockedById: userId, blockedReason: reason }) : null),
    unblock: async () => null,
    regressionsOfAutoMerges: async (_p: string, days: number) => (days >= 14 ? m.regressions : m.regressions.filter((r) => r.recent)),
    addBumps: async (_p: string, taskId: string, prId: string, dirs: string[]) => {
      const key = `${taskId}:${prId}`;
      if (m.bumped.has(key)) return 0;
      m.bumped.add(key);
      m.bumpDirs.push(...dirs);
      return dirs.length;
    },
    autoMergedCount: async () => m.autoMergedCount,
    openOfProject: async () => [],
    autoMergedSince: async () => [{ number: 501, title: 'Texte', level: 0 }],
    saveState: async (id: string, action: string, reason: string, until: Date | null) => void m.states.push({ id, action, reason, until }),
    get: async (id: string) => m.risks[id] ?? null,
    save: async (input: { pullRequestId: string }) => (m.risks[input.pullRequestId] = { ...input, approvalAskedAt: null, vetoUntil: null, blockedAt: null, autoMergedAt: null }),
    markApprovalAsked: async (id: string) => {
      if (m.risks[id]?.approvalAskedAt) return false;
      m.risks[id].approvalAskedAt = new Date();
      return true;
    },
  },
}));
vi.mock('../conversations/service.js', () => ({
  conversationService: {
    resolve: async () => ({ id: 'general' }),
    post: async (id: string, body: string) => void m.posted.push({ id, body }),
  },
}));
vi.mock('./attestedChecks.js', () => ({
  attestedChecks: {
    configFor: async () => m.checkConfig,
    find: async (_p: string, sha: string) => m.checks[sha] ?? null,
    failedCount: async () => m.failedChecks,
    attachToPullRequest: async () => undefined,
    busy: () => false,
    recover: async () => undefined,
    start: async (_project: unknown, input: { sha: string; config: { command: string } }) => {
      m.started.push({ sha: input.sha, command: input.config.command });
      return { id: 'c1' };
    },
  },
}));
vi.mock('../users/service.js', () => ({ userService: { memberRoleFor: async () => m.role, get: async (id: string) => ({ id, email: 'stan@example.com' }) } }));
vi.mock('../worksessions/repository.js', () => ({
  worksessionRepository: { findById: async (id: string) => ({ id, name: 'feature', branch: 'feature', archivedAt: null }), findByBranch: async () => null },
}));
vi.mock('../worksessions/service.js', () => ({ worksessionPath: () => '/ws/feature' }));
vi.mock('./repository.js', () => ({
  deliveryRepository: {
    getPolicy: async () => m.policy,
    autoMergeProjects: async () => (m.policy ? [m.policy] : []),
    setPolicy: async (projectId: string, rules: unknown, userId: string, opts: unknown) => {
      m.saved.push({ rules, userId, opts });
      return { projectId, rules, mergeUserId: userId, updatedAt: new Date() };
    },
    deletePolicy: async () => void (m.deleted += 1),
    list: async () => m.deliveries,
    getConfig: async () => m.deployConfig,
    suspendVeto: async (projectId: string) => {
      if (m.vetoSuspended.includes(projectId)) return false;
      m.vetoSuspended.push(projectId);
      return true;
    },
    claimDigest: async (_p: string, day: string) => {
      if (m.digestClaims.includes(day)) return false;
      m.digestClaims.push(day);
      return true;
    },
  },
}));
vi.mock('./service.js', () => ({
  deliveryService: {
    deliver: async (input: Record<string, unknown>) => {
      if (m.deliverError) throw new Error(m.deliverError);
      m.delivered.push(input);
      return { id: 'd1' };
    },
  },
}));

const { deliveryPolicyService, stateOf } = await import('./autoMerge.js');

const policyOf = (over: Partial<DeliveryPolicy> = {}): DeliveryPolicy => ({
  projectId: 'p',
  rules: [],
  defaultMode: 'manual',
  reviewAll: false,
  maxAutoLevel: null,
  autoDeploy: false,
  autoDeploySuspendedAt: null,
  autoDeploySuspendedReason: null,
  vetoMaxLevel: null,
  vetoMinutes: 30,
  vetoHours: '0-24',
  vetoSuspendedAt: null,
  vetoSuspendedReason: null,
  dailyDigest: false,
  mergeUserId: 'admin1',
  updatedAt: new Date(),
  ...over,
});
const pr = (over: Record<string, unknown> = {}) => ({ id: 'pr1', projectId: 'p', repo: 'acme/app', number: 12, headBranch: 'feature', status: 'open', isDraft: false, checksState: 'SUCCESS', taskId: 't1', worksessionId: 'ws1', ...over });
const reviewSession = (review: Record<string, unknown>) => ({ id: 'rs1', status: 'completed', activity: null, archivedAt: null, config: { review: { reportedAt: '2026-11-13T10:00:00Z', headSha: 'abc', verdict: 'approved', auto: true, ...review } } });

beforeEach(() => {
  m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }] });
  m.checkConfig = null;
  m.checks = {};
  m.failedChecks = 0;
  m.devSession = { id: 'dev1' };
  m.riskConfig = null;
  m.rulesRisk = { level: 0, reasons: [] };
  m.risks = {};
  m.deployConfig = null;
  m.comments = [];
  m.files = [];
  m.bumpDirs = [];
  m.bumped = new Set();
  m.regressions = [];
  m.autoMergedCount = 0;
  m.vetoSuspended = [];
  m.digestClaims = [];
  m.posted = [];
  m.states = [];
  m.prs = [pr()];
  m.tasks = { t1: { id: 't1', tags: ['auto', 'backend'] } };
  m.sessions = [];
  m.deliveries = [];
  m.role = 'admin';
  m.head = 'abc';
});
afterEach(() => {
  m.saved = [];
  m.deleted = 0;
  m.reviewsRequested = [];
  m.delivered = [];
  m.deliverError = null;
  m.notified = [];
  m.started = [];
  m.sent = [];
  m.taskUpdates = [];
});

describe('deliveryPolicyService.set', () => {
  it("enregistre la politique avec la personne qui l'active comme compte de fusion ; liste vide : retirée", async () => {
    await deliveryPolicyService.set('p', [{ tag: ' auto ', mode: 'AUTO_MERGE' }], 'admin2');
    expect(m.saved).toEqual([{ rules: [{ tag: 'auto', mode: 'auto_merge' }], userId: 'admin2', opts: { defaultMode: 'manual', reviewAll: false, maxAutoLevel: null, autoDeploy: false, vetoMaxLevel: null, vetoMinutes: 30, vetoHours: '9-19', dailyDigest: false } }]);
    expect(await deliveryPolicyService.set('p', [], 'admin2')).toBeNull();
    expect(m.deleted).toBe(1);
    await expect(deliveryPolicyService.set('p', [{ tag: 'x', mode: 'yolo' }], 'admin2')).rejects.toThrow(/inconnue/);
  });
});

describe('fusion automatique', () => {
  it('demande une relecture du commit courant avec le compte de fusion', async () => {
    await deliveryPolicyService.tick();
    expect(m.reviewsRequested).toEqual([{ target: { projectId: 'p', pullRequestId: 'pr1' }, userId: 'admin1', opts: { auto: true } }]);
    expect(m.delivered).toEqual([]);
  });

  it('livre (sans déploiement) avec le compte de fusion quand la relecture est favorable et la CI verte', async () => {
    m.sessions = [reviewSession({})];
    await deliveryPolicyService.tick();
    expect(m.reviewsRequested).toEqual([]);
    expect(m.delivered).toEqual([{ worksessionId: 'ws1', taskId: 't1', userId: 'admin1', deploy: false, auto: expect.objectContaining({ tag: 'auto', reviewSessionId: 'rs1', prNumber: 12, riskLevel: 3 }) }]);
  });

  it("ne fait rien pour une tâche sans l'étiquette, ou aussi étiquetée en manuel", async () => {
    m.sessions = [reviewSession({})];
    m.tasks.t1.tags = ['backend'];
    await deliveryPolicyService.tick();
    m.tasks.t1.tags = ['auto', 'securite'];
    m.policy!.rules.push({ tag: 'securite', mode: 'manual' });
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.reviewsRequested).toEqual([]);
  });

  it("ne fusionne pas si le compte de fusion n'est plus administrateur du projet (une notification)", async () => {
    m.sessions = [reviewSession({})];
    m.role = 'member';
    await deliveryPolicyService.tick();
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.notified).toHaveLength(1);
  });

  it('ignore les PR sans tâche, d’un autre dépôt, et un refus de livraison immédiat ne remonte pas', async () => {
    m.sessions = [reviewSession({})];
    m.prs = [pr({ taskId: null }), pr({ id: 'pr2', repo: 'other/lib' })];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    m.prs = [pr()];
    m.deliverError = '2 fichier(s) non commité(s)';
    await expect(deliveryPolicyService.tick()).resolves.toBeUndefined();
  });

  it("n'agit pas sans règle de fusion automatique", async () => {
    m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'manual' }] });
    await deliveryPolicyService.evaluateProject('p');
    expect(m.reviewsRequested).toEqual([]);
  });
});

describe('livraison autonome : contrôle attesté, mode par défaut, relecture de toutes les PR', () => {
  it('sans aucune règle mais avec la relecture de toutes les PR : la politique est gardée', async () => {
    await deliveryPolicyService.set('p', [], 'admin2', { reviewAll: true });
    expect(m.deleted).toBe(0);
    expect(m.saved.at(-1)).toMatchObject({ opts: { defaultMode: 'manual', reviewAll: true } });
    await deliveryPolicyService.set('p', [], 'admin2', { defaultMode: 'AUTO_MERGE' });
    expect(m.saved.at(-1)).toMatchObject({ opts: { defaultMode: 'auto_merge', reviewAll: false } });
  });

  it('lance le contrôle attesté avant toute relecture, avec la commande de la branche de base', async () => {
    m.checkConfig = { command: './test.sh ci', timeoutSeconds: 600 };
    await deliveryPolicyService.tick();
    expect(m.started).toEqual([{ sha: 'abc', command: './test.sh ci' }]);
    expect(m.reviewsRequested).toEqual([]);
  });

  it('contrôle vert sans check sur la forge : relecture, puis fusion', async () => {
    m.checkConfig = { command: './test.sh ci', timeoutSeconds: 600 };
    m.checks = { abc: { status: 'passed', attempts: 1, pullRequestId: 'pr1' } };
    m.prs = [pr({ checksState: null })];
    await deliveryPolicyService.tick();
    expect(m.reviewsRequested).toHaveLength(1);
    m.reviewsRequested = [];
    m.sessions = [reviewSession({})];
    await deliveryPolicyService.tick();
    expect(m.delivered).toHaveLength(1);
  });

  it('mode par défaut en fusion automatique : une tâche sans étiquette est livrée, une étiquette manuelle l’emporte', async () => {
    m.policy = policyOf({ rules: [{ tag: 'decision', mode: 'manual' }], defaultMode: 'auto_merge' });
    m.tasks.t1.tags = ['backend'];
    m.sessions = [reviewSession({})];
    await deliveryPolicyService.tick();
    expect(m.delivered).toHaveLength(1);
    m.delivered = [];
    m.tasks.t1.tags = ['decision'];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
  });

  it('relecture de toutes les PR : une tâche manuelle est relue mais jamais fusionnée', async () => {
    m.policy = policyOf({ reviewAll: true });
    m.tasks.t1.tags = ['backend'];
    await deliveryPolicyService.tick();
    expect(m.reviewsRequested).toHaveLength(1);
    m.sessions = [reviewSession({})];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
  });

  it('une relecture défavorable lancée par la politique revient comme instruction au développeur', async () => {
    const session = { id: 'rs1', projectId: 'p' } as never;
    await deliveryPolicyService.afterReview(session, { auto: true, pullRequestId: 'pr1', verdict: 'changes', report: '⚠️ À corriger avant fusion\n\n- src/a.ts:3 cas vide', headSha: 'abc' } as never);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].id).toBe('dev1');
    expect(m.sent[0].text).toContain('[Relecture]');
    expect(m.sent[0].text).toContain('src/a.ts:3 cas vide');
    // Favorable, ou demandée par une personne : rien n'est envoyé.
    await deliveryPolicyService.afterReview(session, { auto: true, pullRequestId: 'pr1', verdict: 'approved', report: '✅ Rien de bloquant' } as never);
    await deliveryPolicyService.afterReview(session, { auto: false, pullRequestId: 'pr1', verdict: 'blocking', report: '❌ x' } as never);
    expect(m.sent).toHaveLength(1);
  });

  it('un contrôle attesté rouge revient au développeur avec la fin de la sortie', async () => {
    await deliveryPolicyService.afterCheck('p', 'pr1', { status: 'failed', sha: 'abc1234567', command: './test.sh ci', seconds: 180, log: 'FAIL back/plan.test.ts' } as never);
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0].text).toContain('[Contrôle attesté]');
    expect(m.sent[0].text).toContain('FAIL back/plan.test.ts');
  });

  it('trois relectures automatiques défavorables : tâche « bloquée » et administrateur prévenu, une seule fois', async () => {
    m.sessions = [1, 2, 3].map((n) => ({ ...reviewSession({ verdict: 'changes', headSha: `old${n}` }), id: `rs${n}` }));
    await deliveryPolicyService.tick();
    expect(m.taskUpdates).toEqual([{ id: 't1', input: { statusTag: 'bloquée' } }]);
    expect(m.notified).toHaveLength(1);
    await deliveryPolicyService.tick();
    expect(m.notified).toHaveLength(1);
  });
});

describe('livraison autonome, lot 2 : niveau de risque et mise en production', () => {
  it('au-dessus du plafond : pas de fusion, une seule demande d’accord par commit (fil, étiquette, notification)', async () => {
    m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }], maxAutoLevel: 1 });
    m.riskConfig = { rules: [{ paths: ['back/migrations/**'], level: 2, reason: 'migration SQL' }], ignore: [], size: [] };
    m.files = ['back/migrations/1.sql'];
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 1 — écran' })];
    await deliveryPolicyService.tick();
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.comments).toHaveLength(1);
    expect(m.comments[0].body).toContain('niveau de risque **2');
    expect(m.comments[0].body).toContain('@stan@example.com');
    expect(m.taskUpdates).toEqual([{ id: 't1', input: { statusTag: 'accord MEP' } }]);
    expect(m.notified.filter((n) => n.type === 'delivery.approval')).toHaveLength(1);
  });

  it('sous le plafond : fusion, et mise en production enchaînée si la politique le prévoit et qu’un déploiement est configuré', async () => {
    m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }], maxAutoLevel: 1, autoDeploy: true });
    m.deployConfig = { vaultItem: 'curso-2', command: 'deploy.sh' };
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 1 — texte' })];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([expect.objectContaining({ deploy: true, auto: expect.objectContaining({ riskLevel: 1 }) })]);
  });

  it('mise en production suspendue (retour arrière) : fusion seule', async () => {
    m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }], maxAutoLevel: 1, autoDeploy: true, autoDeploySuspendedAt: new Date() });
    m.deployConfig = { vaultItem: 'curso-2', command: 'deploy.sh' };
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 0' })];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([expect.objectContaining({ deploy: false })]);
  });

  it('plafond sans aucun niveau connu : accord demandé (niveau 3 par prudence)', async () => {
    m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }], maxAutoLevel: 2 });
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant' })];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.risks.pr1).toMatchObject({ level: 3 });
  });
});

describe('livraison autonome, lot 3 : délai d’opposition, disjoncteur, bilan', () => {
  const vetoPolicy = (over: Partial<DeliveryPolicy> = {}) => policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }], maxAutoLevel: 1, vetoMaxLevel: 2, ...over });

  it('niveau 2 : annonce une fois (fil, « sauf objection », notification), puis part à l’échéance', async () => {
    m.policy = vetoPolicy();
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 2 — OAuth' })];
    await deliveryPolicyService.tick();
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.comments).toHaveLength(1);
    expect(m.comments[0].body).toContain('sauf objection');
    expect(m.taskUpdates).toEqual([{ id: 't1', input: { statusTag: 'sauf objection' } }]);
    expect(m.notified.filter((n) => n.type === 'delivery.veto')).toHaveLength(1);
    m.risks.pr1.vetoUntil = new Date(Date.now() - 1000);
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([expect.objectContaining({ auto: expect.objectContaining({ riskLevel: 2 }) })]);
    expect(m.risks.pr1.autoMergedAt).toBeInstanceOf(Date);
  });

  it('bloquée par une personne : accord explicite, plus de départ', async () => {
    m.policy = vetoPolicy();
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 2' })];
    await deliveryPolicyService.tick();
    await deliveryPolicyService.block('pr1', 'u2', 'à tester sur mon compte');
    m.risks.pr1.vetoUntil = new Date(Date.now() - 1000);
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.comments.some((c) => c.body.includes('Accord demandé'))).toBe(true);
    expect(m.comments.some((c) => c.body.includes('bloquée'))).toBe(true);
  });

  it('disjoncteur : dossiers d’une PR en cause remontés (une fois), délai d’opposition suspendu au-delà du seuil', async () => {
    m.policy = vetoPolicy();
    m.regressions = [1, 2, 3].map((n) => ({ taskId: `bug${n}`, taskTitle: `Bug ${n}`, pullRequestId: `pr${n}`, files: ['back/src/plan.ts'], recent: true }));
    m.autoMergedCount = 10;
    m.prs = [];
    await deliveryPolicyService.tick();
    await deliveryPolicyService.tick();
    expect(m.bumpDirs).toEqual(['back/src', 'back/src', 'back/src']);
    expect(m.vetoSuspended).toEqual(['p']);
    expect(m.notified.filter((n) => n.type === 'delivery.failed')).toHaveLength(1);
  });

  it('un fichier d’un dossier remonté passe d’un niveau', async () => {
    m.policy = vetoPolicy({ vetoMaxLevel: null });
    m.bumpDirs = ['back/src'];
    m.files = ['back/src/plan.ts'];
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 1' })];
    await deliveryPolicyService.tick();
    expect(m.delivered).toEqual([]);
    expect(m.risks.pr1).toMatchObject({ level: 2 });
  });

  it('bilan quotidien : une fois par jour à partir de 8 h (Paris), dans #general', async () => {
    const p = policyOf({ dailyDigest: true });
    expect(await deliveryPolicyService.digest(p, new Date('2026-11-29T05:00:00Z'))).toBe(false);
    expect(await deliveryPolicyService.digest(p, new Date('2026-11-29T08:00:00Z'))).toBe(true);
    expect(await deliveryPolicyService.digest(p, new Date('2026-11-29T15:00:00Z'))).toBe(false);
    expect(m.posted).toHaveLength(1);
    expect(m.posted[0].body).toContain('#501');
    expect(await deliveryPolicyService.digest(policyOf({ dailyDigest: false }), new Date('2026-11-30T08:00:00Z'))).toBe(false);
  });

  it('réglages : le délai d’opposition est au-dessus du plafond, plage valide', async () => {
    await expect(deliveryPolicyService.set('p', [], 'admin1', { defaultMode: 'AUTO_MERGE', maxAutoLevel: 2, vetoMaxLevel: 2 })).rejects.toThrow(/plafond/);
    await expect(deliveryPolicyService.set('p', [], 'admin1', { defaultMode: 'AUTO_MERGE', maxAutoLevel: 1, vetoMaxLevel: 2, vetoHours: '25-3' })).rejects.toThrow(/Plage/);
    await deliveryPolicyService.set('p', [], 'admin1', { defaultMode: 'AUTO_MERGE', maxAutoLevel: 1, vetoMaxLevel: 2, vetoMinutes: 45, dailyDigest: true });
    expect(m.saved.at(-1)).toMatchObject({ opts: { vetoMaxLevel: 2, vetoMinutes: 45, vetoHours: '9-19', dailyDigest: true } });
  });
});

describe('état de la politique affiché sur la PR', () => {
  it('traduit chaque décision ; rien pour une PR hors politique', () => {
    expect(stateOf({ action: 'check' })).toEqual({ reason: 'contrôle attesté lancé', until: null });
    expect(stateOf({ action: 'approval', level: 3, reviewSessionId: 'r' })?.reason).toContain('accord');
    const until = new Date('2026-11-29T15:05:00Z');
    expect(stateOf({ action: 'wait', reason: 'part aujourd’hui à 16:05 sauf objection', until })).toEqual({ reason: 'part aujourd’hui à 16:05 sauf objection', until });
    expect(stateOf({ action: 'skip', reason: 'tâche en livraison manuelle' })).toBeNull();
    expect(stateOf({ action: 'skip', reason: 'relue favorablement ; livraison manuelle' })).not.toBeNull();
  });

  it('rangé seulement quand la décision change, avec l’heure du délai d’opposition', async () => {
    m.policy = policyOf({ rules: [{ tag: 'auto', mode: 'auto_merge' }], maxAutoLevel: 1, vetoMaxLevel: 2 });
    m.prs = [pr({ id: 'pr-state' })];
    m.sessions = [reviewSession({ report: '✅ Rien de bloquant\n\nNiveau de risque : 2' })];
    await deliveryPolicyService.tick();
    await deliveryPolicyService.tick();
    const mine = m.states.filter((x) => x.id === 'pr-state');
    expect(mine).toHaveLength(1);
    expect(mine[0].reason).toMatch(/^part .* sauf objection$/);
    expect(mine[0].until).toBeInstanceOf(Date);
  });
});
