import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task } from './types.js';
import type { Worksession } from '../worksessions/types.js';

// Une tâche = une branche = une PR : la tâche d'un dossier qui porte des modifications est la sienne, celle de sa
// session, celle de sa branche, ou une tâche créée d'office ; les modifications abandonnées l'annulent ; « Ce n'est pas
// une tâche » la détache pour de bon.
const m = vi.hoisted(() => ({
  tasks: [] as Task[],
  sessions: [] as Array<{ id: string; name: string; kind: string; status: string; worksessionId: string; archivedAt: Date | null; ownerId: string | null; requestedById: string | null; takenOverById: string | null; config: Record<string, unknown> }>,
  charged: {} as Record<string, string[]>,
  worksessions: [] as Worksession[],
  wsUpdates: [] as Array<[string, Record<string, unknown>]>,
  taskUpdates: [] as Array<[string, Record<string, unknown>]>,
  created: [] as Array<Record<string, unknown>>,
  notices: [] as Array<[string, string, Record<string, unknown>]>,
  notes: [] as Array<[string, string, { keep?: boolean } | undefined]>,
  pending: null as { id: string; taskId: string | null } | null,
  prUpdates: [] as Array<[string, Record<string, unknown>]>,
  seq: 0,
}));

const task = (over: Partial<Task> = {}): Task => ({
  id: `t${++m.seq}`,
  projectId: 'p',
  title: 'Tâche',
  summary: null,
  description: '',
  status: 'in_progress',
  state: null,
  statusTag: null,
  tags: [],
  priority: 'medium',
  sessionId: null,
  sessionIds: [],
  branch: null,
  createdByType: 'human',
  createdBySessionId: null,
  dueDate: null,
  customFields: [],
  assignee: null,
  reporter: null,
  commentCount: 0,
  attachmentCount: 0,
  dependsOnIds: [],
  blockedByIds: [],
  dependentIds: [],
  autoStartWhenUnblocked: false,
  autoStartById: null,
  stalledSince: null,
  waitingSince: null,
  wakeAt: null,
  wakeNote: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  completedAt: null,
  startedAt: null,
  cancelledAt: null,
  autoCreatedAt: null,
  ...over,
});

vi.mock('./service.js', () => ({
  taskService: {
    get: async (id: string) => {
      const t = m.tasks.find((x) => x.id === id);
      if (!t) throw new Error('Tâche introuvable');
      return t;
    },
    create: async (projectId: string, input: Record<string, unknown>) => {
      m.created.push({ projectId, ...input });
      const t = task({ projectId, title: input.title as string, status: (input.status as Task['status']) ?? 'todo', sessionId: (input.sessionId as string) ?? null, sessionIds: input.sessionId ? [input.sessionId as string] : [], branch: input.sessionId ? 'feat/x' : null, autoCreatedAt: input.autoCreated ? new Date() : null, assignee: (input.assignee as Task['assignee']) ?? null });
      m.tasks.push(t);
      return t;
    },
    update: async (id: string, patch: Record<string, unknown>) => {
      m.taskUpdates.push([id, patch]);
      const t = m.tasks.find((x) => x.id === id)!;
      Object.assign(t, patch, patch.sessionId ? { sessionIds: [patch.sessionId] } : patch.sessionId === null ? { sessionIds: [] } : {});
      return t;
    },
    tasksInCharge: async (sessionId: string) => m.tasks.filter((t) => (m.charged[sessionId] ?? []).includes(t.id)),
    forBranch: async (projectId: string, branch: string) => m.tasks.find((t) => t.projectId === projectId && t.branch === branch && t.status !== 'cancelled') ?? m.tasks.find((t) => t.projectId === projectId && t.branch === branch) ?? null,
  },
}));
vi.mock('../sessions/repository.js', () => ({
  sessionRepository: { list: async (f: { worksessionId: string }) => m.sessions.filter((s) => s.worksessionId === f.worksessionId && !s.archivedAt) },
}));
vi.mock('../sessions/service.js', () => ({
  sessionService: {
    addSystemNotice: async (id: string, message: string, extra: Record<string, unknown>) => void m.notices.push([id, message, extra]),
    notify: async (id: string, text: string, opts?: { keep?: boolean }) => void m.notes.push([id, text, opts]),
  },
}));
vi.mock('../users/service.js', () => ({
  userService: { get: async (id: string) => (id === 'agent' ? { id, name: 'Ben', email: 'ben@agents', kind: 'agent' } : { id, name: 'Camille', email: 'camille@toolso.io', kind: 'person' }) },
}));
vi.mock('../worksessions/repository.js', () => ({
  worksessionRepository: {
    update: async (id: string, patch: Record<string, unknown>) => {
      m.wsUpdates.push([id, patch]);
      const ws = m.worksessions.find((w) => w.id === id)!;
      Object.assign(ws, patch);
      return ws;
    },
    findByTask: async (taskId: string) => m.worksessions.filter((w) => w.taskId === taskId),
  },
}));
vi.mock('../pullRequests/repository.js', () => ({
  pullRequestRepository: {
    findPendingByWorksession: async () => m.pending,
    update: async (id: string, patch: Record<string, unknown>) => void m.prUpdates.push([id, patch]),
  },
}));

const { abandonAutoTask, autoTaskNote, dismissAutoTask, taskForWork } = await import('./autoTask.js');

const project = { id: 'p', slug: 'projet', gitUrl: 'https://github.com/acme/app.git' } as never;
const ws = (over: Partial<Worksession> = {}): Worksession => ({ id: 'w1', projectId: 'p', name: 'feat-x', branch: 'feat/x', label: 'Corriger le bandeau cookies', taskId: null, autoTaskOptOutAt: null, archivedAt: null, createdAt: new Date(), ...over });
const work = { branch: 'feat/x', baseBranch: 'main', commits: 0, changes: 2 };
const session = (over: Partial<(typeof m.sessions)[number]> = {}) => ({ id: 's1', name: 'Est-ce que notre bandeau cookies est conforme ?', kind: 'session', status: 'running', worksessionId: 'w1', archivedAt: null, ownerId: 'u1', requestedById: null, takenOverById: null, config: {}, ...over });

beforeEach(() => {
  m.tasks = [];
  m.sessions = [];
  m.charged = {};
  m.worksessions = [];
  m.wsUpdates = [];
  m.taskUpdates = [];
  m.created = [];
  m.notices = [];
  m.notes = [];
  m.pending = null;
  m.prUpdates = [];
  m.seq = 0;
});

describe('taskForWork', () => {
  it('crée une tâche en cours au premier fichier modifié : nom de la session, responsable qui pilote, session en charge, dossier rattaché, agent prévenu', async () => {
    const w = ws();
    m.worksessions.push(w);
    m.sessions.push(session());
    const t = await taskForWork(project, w, work);
    expect(t).toMatchObject({ title: 'Est-ce que notre bandeau cookies est conforme ?', status: 'in_progress', sessionId: 's1', autoCreatedAt: expect.any(Date), assignee: { name: 'Camille', email: 'camille@toolso.io' } });
    expect(m.created[0]).toMatchObject({ projectId: 'p', status: 'in_progress', sessionId: 's1', autoCreated: true });
    expect(m.wsUpdates).toEqual([['w1', { taskId: t!.id }]]);
    expect(m.notices[0]).toEqual(['s1', 'Tâche créée pour cette branche : « Est-ce que notre bandeau cookies est conforme ? »', { reason: 'task_auto_created', taskId: t!.id, title: t!.title, branch: 'feat/x' }]);
    expect(m.notes[0][0]).toBe('s1');
    expect(m.notes[0][1]).toContain('[Tâche créée]');
    expect(m.notes[0][1]).toContain('tasks.update');
    expect(m.notes[0][2]).toEqual({ keep: true });
    expect(m.created[0].description ?? '').toBe('');
  });

  it('session qui a fini son tour (fichiers vus après coup) : la note lui est gardée pour sa prochaine instruction', async () => {
    const w = ws();
    m.worksessions.push(w);
    m.sessions.push(session({ status: 'completed' }));
    const t = await taskForWork(project, w, work);
    expect(t!.sessionId).toBe('s1');
    expect(m.notes).toHaveLength(1);
    expect(m.notes[0]).toEqual(['s1', expect.stringContaining('[Tâche créée]'), { keep: true }]);
  });

  it('sans session en cours : la tâche prend le libellé du dossier, reçoit la branche, et personne n’est prévenu', async () => {
    const w = ws();
    m.worksessions.push(w);
    const t = await taskForWork(project, w, work);
    expect(t).toMatchObject({ title: 'Corriger le bandeau cookies', sessionId: null, branch: 'feat/x' });
    expect(m.taskUpdates).toEqual([[t!.id, { branch: 'feat/x' }]]);
    expect(m.notices).toEqual([]);
    expect(m.notes).toEqual([]);
  });

  it('un agent pour responsable n’est pas un responsable : la tâche reste sans responsable ; une personne qui a demandé la session l’est', async () => {
    const w = ws();
    m.worksessions.push(w);
    m.sessions.push(session({ ownerId: 'agent', requestedById: 'u2' }));
    expect((await taskForWork(project, w, work))!.assignee).toEqual({ name: 'Camille', email: 'camille@toolso.io' });
    m.tasks = [];
    m.worksessions = [ws({ id: 'w2' })];
    m.sessions = [session({ id: 's2', worksessionId: 'w2', ownerId: 'agent', requestedById: null })];
    expect((await taskForWork(project, m.worksessions[0], work))!.assignee).toBeNull();
  });

  it('la tâche que traite déjà la session (créée ou prise avant de modifier des fichiers) devient celle du dossier, avec la branche', async () => {
    const w = ws();
    m.worksessions.push(w);
    m.sessions.push(session());
    const mine = task({ id: 'mine', title: 'Ma tâche', branch: null });
    m.tasks.push(mine);
    m.charged.s1 = ['mine'];
    const t = await taskForWork(project, w, work);
    expect(t!.id).toBe('mine');
    expect(m.taskUpdates).toEqual([['mine', { branch: 'feat/x' }]]);
    expect(m.wsUpdates).toEqual([['w1', { taskId: 'mine' }]]);
    expect(m.created).toEqual([]);
  });

  it('la tâche de la branche (dossier d’une tâche confiée) est reprise sans rien créer', async () => {
    const w = ws();
    m.worksessions.push(w);
    m.tasks.push(task({ id: 'onbranch', branch: 'feat/x' }));
    expect((await taskForWork(project, w, work))!.id).toBe('onbranch');
    expect(m.created).toEqual([]);
    expect(m.wsUpdates).toEqual([['w1', { taskId: 'onbranch' }]]);
  });

  it('la tâche du dossier est rendue telle quelle ; créée d’office puis annulée, elle est réouverte quand le travail revient', async () => {
    const own = task({ id: 'own', branch: 'feat/x' });
    m.tasks.push(own);
    const w = ws({ taskId: 'own' });
    m.worksessions.push(w);
    expect((await taskForWork(project, w, work))!.id).toBe('own');
    expect(m.taskUpdates).toEqual([]);
    Object.assign(own, { status: 'cancelled', autoCreatedAt: new Date(), sessionIds: [] });
    m.sessions.push(session());
    const reopened = await taskForWork(project, w, work);
    expect(reopened!.status).toBe('in_progress');
    expect(m.taskUpdates).toEqual([['own', { status: 'in_progress', branch: 'feat/x', sessionId: 's1' }]]);
  });

  it('un dossier qui a refusé les tâches d’office n’en reçoit plus (mais garde celle de sa session ou de sa branche)', async () => {
    const w = ws({ autoTaskOptOutAt: new Date() });
    m.worksessions.push(w);
    m.sessions.push(session());
    expect(await taskForWork(project, w, work)).toBeNull();
    expect(m.created).toEqual([]);
    m.tasks.push(task({ id: 'onbranch', branch: 'feat/x' }));
    expect((await taskForWork(project, w, work))!.id).toBe('onbranch');
  });

  it('ignore les chats, les relectures et les sessions archivées pour trouver la session du dossier', async () => {
    const w = ws();
    m.worksessions.push(w);
    m.sessions.push(session({ id: 'chat', kind: 'chat' }), session({ id: 'review', config: { review: { branch: 'x', baseBranch: 'main', commits: 1 } } }), session({ id: 'old', status: 'completed' }));
    const t = await taskForWork(project, w, work);
    expect(t!.sessionId).toBe('old');
  });
});

describe('abandonAutoTask', () => {
  it('annule la tâche créée d’office, en cours et sans message, quand la branche n’a plus rien ; jamais une autre', async () => {
    const auto = task({ id: 'auto', autoCreatedAt: new Date() });
    const human = task({ id: 'human' });
    const discussed = task({ id: 'discussed', autoCreatedAt: new Date(), commentCount: 2 });
    m.tasks.push(auto, human, discussed);
    await abandonAutoTask(ws({ taskId: 'human' }), { openPullRequest: false });
    await abandonAutoTask(ws({ taskId: 'discussed' }), { openPullRequest: false });
    await abandonAutoTask(ws({ taskId: 'auto' }), { openPullRequest: true });
    await abandonAutoTask(ws({ taskId: null }), { openPullRequest: false });
    expect(m.taskUpdates).toEqual([]);
    await abandonAutoTask(ws({ taskId: 'auto' }), { openPullRequest: false });
    expect(m.taskUpdates).toEqual([['auto', { status: 'cancelled', statusTag: 'modifications abandonnées' }]]);
  });
});

describe('dismissAutoTask', () => {
  it('annule la tâche, la détache du dossier (qui ne recevra plus de tâche d’office), de sa branche et de la PR en préparation', async () => {
    const auto = task({ id: 'auto', autoCreatedAt: new Date(), branch: 'feat/x', sessionIds: ['s1'] });
    m.tasks.push(auto);
    m.worksessions.push(ws({ taskId: 'auto' }));
    m.pending = { id: 'pr1', taskId: 'auto' };
    const t = await dismissAutoTask('auto');
    expect(t.status).toBe('cancelled');
    expect(m.taskUpdates).toEqual([['auto', { status: 'cancelled', sessionId: null, branch: null, statusTag: "ce n'est pas une tâche" }]]);
    expect(m.wsUpdates).toEqual([['w1', { taskId: null, autoTaskOptOutAt: expect.any(Date) }]]);
    expect(m.prUpdates).toEqual([['pr1', { taskId: null }]]);
  });

  it('refuse une tâche créée par une personne ou un agent', async () => {
    m.tasks.push(task({ id: 'human' }));
    await expect(dismissAutoTask('human')).rejects.toThrow("n'a pas été créée d'office");
  });
});

describe('autoTaskNote', () => {
  it('nomme la tâche, la branche et ce que l’agent doit faire', () => {
    const text = autoTaskNote(task({ id: 't9', title: 'Bandeau cookies' }), 'feat/x');
    expect(text).toContain('t9');
    expect(text).toContain('feat/x');
    expect(text).toContain('`tasks.claim`');
  });
});
