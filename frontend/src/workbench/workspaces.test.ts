import { describe, expect, it } from 'vitest';
import { WorkspaceIndex, attachedElsewhere, reviewHosts, reviewState, cliSubagentsLabel, filesKey, ownerGroups, runLabel, scheduleGroups, sessionGroups, sessionTree, sidebarTaskVisible, subagentsSummary, taskCardRank, taskCardStatus, waitingCommandsHint } from './workspaces';

const s = (id: string, parent: string | null = null) => ({ id, name: `Session ${id}`, parentSession: parent ? { id: parent } : null });

describe('sessionTree', () => {
  it('laisse à plat des sessions lancées par des humains', () => {
    const tree = sessionTree([s('a'), s('b')]);
    expect(tree.map((n) => [n.session.id, n.depth, n.byAgent, n.parentName])).toEqual([
      ['a', 0, false, null],
      ['b', 0, false, null],
    ]);
  });

  it('range chaque session fille sous sa parente, dans l’ordre de la liste', () => {
    const tree = sessionTree([s('c1', 'p'), s('p'), s('x'), s('c2', 'p'), s('cc', 'c1')]);
    expect(tree.map((n) => [n.session.id, n.depth, n.parentName])).toEqual([
      ['p', 0, null],
      ['c1', 1, 'Session p'],
      ['cc', 2, 'Session c1'],
      ['c2', 1, 'Session p'],
      ['x', 0, null],
    ]);
    expect(tree.find((n) => n.session.id === 'c1')?.byAgent).toBe(true);
  });

  it('garde au premier niveau une session dont la parente n’est pas listée, en la marquant', () => {
    const tree = sessionTree([s('orphan', 'elsewhere')]);
    expect(tree).toEqual([{ session: s('orphan', 'elsewhere'), depth: 0, byAgent: true, parentName: null }]);
  });

  it('ne boucle pas sur une session qui se référence elle-même', () => {
    expect(sessionTree([s('loop', 'loop')]).map((n) => n.session.id)).toEqual(['loop']);
  });
});

describe('sessionGroups', () => {
  it('regroupe chaque session de premier niveau avec ses descendants', () => {
    const groups = sessionGroups([s('p'), s('c1', 'p'), s('cc', 'c1'), s('x'), s('orphan', 'elsewhere')]);
    expect(groups.map((g) => [g.root.session.id, g.children.map((c) => c.session.id)])).toEqual([
      ['p', ['c1', 'cc']],
      ['x', []],
      ['orphan', []],
    ]);
    expect(groups[2].root.byAgent).toBe(true);
  });

  it('cherche les descendants dans le pool du projet : un sous-agent d’un autre dossier se range sous sa parente', () => {
    const pool = [s('p'), s('c-here', 'p'), s('c-there', 'p'), s('gc-there', 'c-there'), s('x')];
    const here = sessionGroups([s('p'), s('c-here', 'p'), s('x')], pool);
    expect(here.map((g) => [g.root.session.id, g.children.map((c) => [c.session.id, c.depth])])).toEqual([
      ['p', [['c-here', 1], ['c-there', 1], ['gc-there', 2]]],
      ['x', []],
    ]);
    // Dans l'autre dossier, c-there est de premier niveau, marquée sous-agent de « p », avec son propre descendant.
    const there = sessionGroups([s('c-there', 'p'), s('gc-there', 'c-there')], pool);
    expect(there).toHaveLength(1);
    expect(there[0].root.byAgent).toBe(true);
    expect(there[0].root.parentName).toBe('Session p');
    expect(there[0].children.map((c) => [c.session.id, c.depth])).toEqual([['gc-there', 1]]);
  });
});

describe('attachedElsewhere', () => {
  const pool = new Map([s('p'), s('c-here', 'p'), s('c-there', 'p'), s('gc-there', 'c-there'), s('orphan', 'gone')].map((x) => [x.id, x]));
  it('cache dans un dossier les sous-agents dont la parente ou une aïeule est dans un autre dossier du projet', () => {
    const there = new Set(['c-there', 'gc-there']);
    expect(attachedElsewhere(s('c-there', 'p'), there, pool)).toBe(true);
    expect(attachedElsewhere(s('gc-there', 'c-there'), there, pool)).toBe(true); // parente ici, mais aïeule ailleurs
    const home = new Set(['p', 'c-here']);
    expect(attachedElsewhere(s('c-here', 'p'), home, pool)).toBe(false);
    expect(attachedElsewhere(s('p'), home, pool)).toBe(false);
    expect(attachedElsewhere(s('orphan', 'gone'), new Set(['orphan']), pool)).toBe(false); // parente inconnue : reste visible, avec son robot
  });
});

describe('subagentsSummary', () => {
  const child = (status: string, activity: string | null = null, pendingRequestCount = 0) => ({ status, activity, pendingRequestCount }) as Parameters<typeof subagentsSummary>[0][number];
  it('résume le lot : libellé, état dominant, demandes en attente, phrase', () => {
    expect(subagentsSummary([child('RUNNING', 'BUSY'), child('COMPLETED')])).toEqual({ label: '2 sous-agents', state: 'busy', pending: 0, hint: '1 au travail' });
    expect(subagentsSummary([child('RUNNING', 'IDLE', 2)])).toEqual({ label: '1 sous-agent', state: 'ask', pending: 2, hint: null });
    expect(subagentsSummary([child('COMPLETED'), child('FAILED')])).toEqual({ label: '2 sous-agents', state: null, pending: 0, hint: 'terminés' });
    expect(subagentsSummary([child('QUEUED')])).toEqual({ label: '1 sous-agent', state: 'idle', pending: 0, hint: "en file d'attente" });
    expect(subagentsSummary([child('RUNNING', 'IDLE'), child('RUNNING', 'IDLE'), child('QUEUED')])).toEqual({ label: '3 sous-agents', state: 'idle', pending: 0, hint: '2 en attente' });
  });
});

describe('WorkspaceIndex', () => {
  const session = (id: string, worksession: { id: string; branch: string } | null, parent: string | null = null) => ({
    id,
    name: `Session ${id}`,
    status: 'RUNNING' as const,
    activity: null,
    pendingRequestCount: 0,
    browserActive: false,
    context: { tokens: null, overThreshold: false },
    owner: null,
    parentSession: parent ? { id: parent } : null,
    worksession: worksession ? { ...worksession, name: worksession.branch, exists: true, task: null as { id: string; title: string; status: string } | null } : null,
  });
  const project = (sessions: ReturnType<typeof session>[], terminals: { id: string; name: string; status: 'RUNNING'; worksession: { id: string } | null }[] = []) => ({
    id: 'p',
    name: 'Projet',
    slug: 'projet',
    gitUrl: 'git@github.com:x/y.git',
    gitBranch: 'main',
    isMember: true,
    isPersonal: false,
    myRole: 'ADMIN' as const,
    sessions,
    terminals,
  });

  it('fait un dossier par session, clé /sessions/:id, avec la branche et les terminaux de son dossier', () => {
    const index = new WorkspaceIndex([project([session('a', { id: 'w1', branch: 'feat/a' }), session('b', { id: 'w2', branch: 'feat/b' })], [{ id: 't1', name: 'T1', status: 'RUNNING', worksession: { id: 'w2' } }])]);
    const a = index.get('/sessions/a')!;
    expect(a).toMatchObject({ worksessionId: 'w1', name: 'Session a', branch: 'feat/a', primary: false, terminals: [] });
    expect(index.get('/sessions/b')!.terminals.map((t) => t.id)).toEqual(['t1']);
    expect(index.ofProject('p').map((ws) => ws.key)).toEqual(['/projects/p/files', '/sessions/a', '/sessions/b']);
  });

  it('range la session, ses fichiers, son navigateur et ses terminaux dans le même onglet', () => {
    const index = new WorkspaceIndex([project([session('a', { id: 'w1', branch: 'feat/a' })], [{ id: 't1', name: 'T1', status: 'RUNNING', worksession: { id: 'w1' } }])]);
    expect(index.keyOf('/sessions/a')).toBe('/sessions/a');
    expect(index.keyOf('/sessions/a/files/src/index.ts')).toBe('/sessions/a');
    expect(index.keyOf('/sessions/a/browser')).toBe('/sessions/a');
    expect(index.keyOf('/sessions/a/pages/p1')).toBe('/sessions/a');
    expect(index.keyOf('/terminals/t1')).toBe('/sessions/a');
    expect(index.keyOf('/sessions/inconnue')).toBeNull();
    expect(index.keyOf('/projects/p/files/README.md')).toBe('/projects/p/files');
  });

  it('ouvre un sous-agent (et ses fichiers, terminaux) dans l’onglet de sa session racine', () => {
    const index = new WorkspaceIndex([
      project(
        [session('a', { id: 'w1', branch: 'feat/a' }), session('c', { id: 'w2', branch: 'feat/c' }, 'a'), session('g', { id: 'w3', branch: 'feat/g' }, 'c'), session('o', { id: 'w4', branch: 'feat/o' }, 'archivee')],
        [{ id: 't2', name: 'T2', status: 'RUNNING', worksession: { id: 'w2' } }],
      ),
    ]);
    expect(index.keyOf('/sessions/c')).toBe('/sessions/a');
    expect(index.keyOf('/sessions/c/files/README.md')).toBe('/sessions/a');
    expect(index.keyOf('/terminals/t2')).toBe('/sessions/a');
    expect(index.keyOf('/sessions/g')).toBe('/sessions/a');
    // Parente absente de la sidebar (archivée) : le sous-agent garde son onglet.
    expect(index.keyOf('/sessions/o')).toBe('/sessions/o');
  });

  it('garde les sessions et terminaux sans dossier (d’avant les work sessions) dans le checkout principal', () => {
    const index = new WorkspaceIndex([project([session('old', null)], [{ id: 't0', name: 'T0', status: 'RUNNING', worksession: null }])]);
    const primary = index.get('/projects/p/files')!;
    expect(primary.primary).toBe(true);
    expect(primary.sessions.map((s) => s.id)).toEqual(['old']);
    expect(primary.terminals.map((t) => t.id)).toEqual(['t0']);
    expect(index.keyOf('/sessions/old')).toBe('/projects/p/files');
  });

  it('attache les terminaux d’un dossier partagé (données anciennes) à sa première session seulement', () => {
    const index = new WorkspaceIndex([project([session('a', { id: 'w1', branch: 'x' }), session('b', { id: 'w1', branch: 'x' })], [{ id: 't1', name: 'T1', status: 'RUNNING', worksession: { id: 'w1' } }])]);
    expect(index.get('/sessions/a')!.terminals.map((t) => t.id)).toEqual(['t1']);
    expect(index.get('/sessions/b')!.terminals).toEqual([]);
  });

  it('un dossier de tâche prend la clé de la tâche (/tasks/:id), son titre, et range sa fiche, sa session et ses fichiers dans le même onglet', () => {
    const t = { id: 'task1', title: 'Bandeau cookies', status: 'IN_PROGRESS' };
    const withTask = { ...session('a', { id: 'w1', branch: 'feat/a' }), worksession: { id: 'w1', branch: 'feat/a', name: 'feat-a', exists: true, task: t } };
    const index = new WorkspaceIndex([project([withTask, session('b', { id: 'w2', branch: 'feat/b' })], [{ id: 't1', name: 'T1', status: 'RUNNING', worksession: { id: 'w1' } }])]);
    const ws = index.get('/tasks/task1')!;
    expect(ws).toMatchObject({ key: '/tasks/task1', sessionPath: '/sessions/a', name: 'Bandeau cookies', worksessionId: 'w1', task: t });
    expect(index.keyOf('/tasks/task1')).toBe('/tasks/task1');
    expect(index.keyOf('/sessions/a')).toBe('/tasks/task1');
    expect(index.keyOf('/sessions/a/files/src/x.ts')).toBe('/tasks/task1');
    expect(index.keyOf('/terminals/t1')).toBe('/tasks/task1');
    expect(index.keyOf('/tasks/inconnue')).toBeNull();
    expect(filesKey(ws)).toBe('/sessions/a/files');
    expect(index.ofProject('p').map((w) => w.key)).toEqual(['/projects/p/files', '/tasks/task1', '/sessions/b']);
  });

  it('une tâche n’a qu’un onglet : un second dossier actif de la même tâche garde la clé de sa session', () => {
    const t = { id: 'task1', title: 'Même tâche', status: 'IN_PROGRESS' };
    const a = { ...session('a', { id: 'w1', branch: 'feat/a' }), worksession: { id: 'w1', branch: 'feat/a', name: 'feat-a', exists: true, task: t } };
    const b = { ...session('b', { id: 'w2', branch: 'feat/b' }), worksession: { id: 'w2', branch: 'feat/b', name: 'feat-b', exists: true, task: t } };
    const index = new WorkspaceIndex([project([a, b])]);
    expect(index.ofProject('p').map((w) => w.key)).toEqual(['/projects/p/files', '/tasks/task1', '/sessions/b']);
    expect(index.keyOf('/sessions/b')).toBe('/sessions/b');
  });
  it('range les relectures sous la session de leur dossier, sans carte à part, et les ouvre dans son onglet', () => {
    const review = (id: string, ws: { id: string; branch: string }, verdict: string | null = null) => ({ ...session(id, ws), review: { reportedAt: verdict ? '2026-11-29T10:00:00Z' : null, verdict, error: null } });
    // Ordre de la requête : la plus récente d'abord ; une relecture listée avant sa session compte aussi.
    const index = new WorkspaceIndex([project([review('r2', { id: 'w1', branch: 'feat/a' }), session('a', { id: 'w1', branch: 'feat/a' }), review('r1', { id: 'w1', branch: 'feat/a' }, 'approved'), review('seule', { id: 'w9', branch: 'pr-autre' })])]);
    expect(index.ofProject('p').map((ws) => ws.key)).toEqual(['/projects/p/files', '/sessions/a', '/sessions/seule']);
    expect(index.get('/sessions/a')!.reviews.map((s) => s.id)).toEqual(['r2', 'r1']);
    expect(index.keyOf('/sessions/r1')).toBe('/sessions/a');
    // Relecture seule dans son dossier (PR ouverte par quelqu'un d'autre) : elle garde sa carte.
    expect(index.get('/sessions/seule')!.reviews).toEqual([]);
    expect(index.keyOf('/sessions/seule')).toBe('/sessions/seule');
  });

  it('range les relectures sous le dossier d’une tâche, qui garde la clé de la tâche', () => {
    const t = { id: 'task1', title: 'Bandeau cookies', status: 'IN_PROGRESS' };
    const w = { id: 'w1', branch: 'feat/a', name: 'feat-a', exists: true, task: t };
    const index = new WorkspaceIndex([project([{ ...session('a', { id: 'w1', branch: 'feat/a' }), worksession: w }, { ...session('r', { id: 'w1', branch: 'feat/a' }), worksession: w, review: { reportedAt: null, verdict: null, error: null } }] as never)]);
    expect(index.ofProject('p').map((ws) => ws.key)).toEqual(['/projects/p/files', '/tasks/task1']);
    expect(index.get('/tasks/task1')!.reviews.map((s) => s.id)).toEqual(['r']);
    expect(index.keyOf('/sessions/r')).toBe('/tasks/task1');
  });
});

describe('tâches dans la sidebar', () => {
  const s = (status: string, activity: string | null = null, pendingRequestCount = 0) => ({ status, activity, pendingRequestCount }) as never;
  const ws = (task: Partial<{ status: string; stateAttention: boolean; waitingSince: string | null }> | null, ...sessions: never[]) => ({ task: task ? { id: 't', title: 'T', status: 'IN_PROGRESS', ...task } : null, sessions });
  const pr = (stage: 'PENDING' | 'DRAFT' | 'TO_MERGE' | 'MERGED' | 'CANCELLED') => ({ stage });

  it('sidebarTaskVisible : en cours ou en attente d’une intervention seulement', () => {
    expect(sidebarTaskVisible(ws(null, s('RUNNING', 'BUSY')), null)).toBe(false); // pas de tâche
    expect(sidebarTaskVisible(ws({}, s('COMPLETED')), null)).toBe(true); // en cours sans agent : à traiter
    expect(sidebarTaskVisible(ws({ waitingSince: '2026-11-29T10:00:00Z' }, s('COMPLETED')), null)).toBe(false); // en attente d'une date
    expect(sidebarTaskVisible(ws({ waitingSince: '2026-11-29T10:00:00Z' }, s('RUNNING', 'BUSY')), null)).toBe(true); // mais une session tourne
    expect(sidebarTaskVisible(ws({ status: 'TODO' }, s('COMPLETED')), null)).toBe(false);
    expect(sidebarTaskVisible(ws({ status: 'TODO' }, s('QUEUED')), null)).toBe(true);
    expect(sidebarTaskVisible(ws({ status: 'DONE' }, s('COMPLETED')), pr('MERGED'))).toBe(false);
    expect(sidebarTaskVisible(ws({ status: 'DONE' }, s('COMPLETED')), pr('TO_MERGE'))).toBe(true); // terminée mais à livrer
    expect(sidebarTaskVisible(ws({ status: 'DONE' }, s('COMPLETED')), pr('PENDING'))).toBe(false); // restes non commités après la fusion
    expect(sidebarTaskVisible(ws({ status: 'DONE' }, s('COMPLETED')), pr('DRAFT'))).toBe(false);
    expect(sidebarTaskVisible(ws({ status: 'TODO' }, s('COMPLETED')), pr('PENDING'))).toBe(true); // à faire mais déjà commencée
    expect(sidebarTaskVisible(ws({ status: 'CANCELLED' }, s('COMPLETED')), pr('PENDING'))).toBe(false);
    expect(sidebarTaskVisible(ws({ status: 'CANCELLED' }, s('COMPLETED', null, 1)), null)).toBe(true); // une demande attend
    expect(sidebarTaskVisible(ws({ status: 'DONE' }, s('COMPLETED')), null, { current: true })).toBe(true);
    expect(sidebarTaskVisible(ws({ status: 'DONE' }, s('COMPLETED')), null, { siblings: [{ sessions: [s('RUNNING', 'IDLE')] }] })).toBe(true);
  });

  it('taskCardRank : a besoin de vous, au travail, à valider, le reste', () => {
    expect(taskCardRank(ws({}, s('RUNNING', 'BUSY', 1)), null)).toBe(0);
    expect(taskCardRank(ws({}, s('RUNNING', 'BUSY')), null)).toBe(1);
    expect(taskCardRank(ws({ stateAttention: true }, s('COMPLETED')), null)).toBe(2);
    expect(taskCardRank(ws({}, s('COMPLETED')), pr('TO_MERGE'))).toBe(2);
    expect(taskCardRank(ws({}, s('COMPLETED')), pr('PENDING'))).toBe(3);
    expect(taskCardRank(ws({}, s('COMPLETED')), null, [{ sessions: [s('RUNNING', 'BUSY')] }])).toBe(1);
  });
});

describe('reviewHosts / reviewState', () => {
  const ws = { id: 'w1' };
  it('associe une relecture à la première session ordinaire de son dossier', () => {
    const hosts = reviewHosts([
      { id: 'r', worksession: ws, review: { reportedAt: null, verdict: null, error: null } },
      { id: 'a', worksession: ws, review: null },
      { id: 'b', worksession: ws, review: null },
      { id: 'x', worksession: { id: 'w2' }, review: { reportedAt: null, verdict: null, error: null } },
    ]);
    expect([...hosts]).toEqual([['r', 'a']]);
  });
  it('dit l’état d’une relecture d’après son verdict', () => {
    const st = (review: { reportedAt: string | null; verdict: string | null; error: string | null }, status: 'RUNNING' | 'COMPLETED' = 'COMPLETED') => reviewState({ status, activity: null, review }).cls;
    expect(st({ reportedAt: null, verdict: null, error: null }, 'RUNNING')).toBe('running');
    expect(st({ reportedAt: 'x', verdict: 'approved', error: null })).toBe('approved');
    expect(st({ reportedAt: 'x', verdict: 'changes', error: null })).toBe('changes');
    expect(st({ reportedAt: 'x', verdict: 'blocking', error: null })).toBe('blocking');
    expect(st({ reportedAt: 'x', verdict: null, error: 'vide' })).toBe('failed');
  });
});

describe('ownerGroups', () => {
  const ws = (id: string, owner: string | null, over: Record<string, unknown> = {}) => ({
    key: id,
    session: { owner: owner ? { id: owner, name: owner === 'a1' ? 'Chris' : `Personne ${owner}`, avatarUrl: null } : null, requestedBy: null, agent: owner === 'a1' ? { id: 'a1', name: 'Chris', avatar: { emoji: null, color: null } } : null, status: 'COMPLETED' as const, activity: null, pendingRequestCount: 0, ...over },
  });

  it('garde à plat les dossiers de la personne et range les autres par propriétaire, les agents toujours', () => {
    const { mine, groups } = ownerGroups([ws('m1', 'me'), ws('x1', 'u2'), ws('c1', 'a1'), ws('c2', 'a1'), ws('legacy', null), ws('asked', 'a1', { requestedBy: { id: 'me' } })], 'me');
    expect(mine.map((w) => w.key)).toEqual(['m1', 'legacy']);
    expect(groups.map((g) => [g.key, g.agent?.name ?? null, g.items.map((w) => w.key)])).toEqual([
      ['a1', 'Chris', ['c1', 'c2', 'asked']],
      ['u2', null, ['x1']],
    ]);
  });

  it('fait passer devant les groupes qui attendent une réponse ou travaillent', () => {
    const { groups } = ownerGroups([ws('c1', 'a1'), ws('x1', 'u2', { status: 'RUNNING', activity: 'BUSY' })], 'me');
    expect(groups.map((g) => g.key)).toEqual(['u2', 'a1']);
  });
});

describe('scheduleGroups', () => {
  const revue = { id: 'sc1', name: 'Revue des bases', enabled: true };
  const ws = (key: string, schedule: typeof revue | null) => ({ key, session: { schedule } });

  it('range sous leur planification les sessions qu’elle a lancées, dans l’ordre reçu, et laisse le reste', () => {
    const { rest, groups } = scheduleGroups([ws('a', null), ws('r2', revue), ws('b', null), ws('r1', revue), ws('x', { id: 'sc2', name: 'Autre', enabled: false })]);
    expect(rest.map((w) => w.key)).toEqual(['a', 'b']);
    expect(groups.map((g) => [g.key, g.schedule.name, g.items.map((w) => w.key)])).toEqual([
      ['sc1', 'Revue des bases', ['r2', 'r1']],
      ['sc2', 'Autre', ['x']],
    ]);
  });

  it('runLabel : ne garde que la date quand la session porte le nom de sa planification', () => {
    expect(runLabel('Revue des bases · 07/11 12:35', 'Revue des bases')).toBe('07/11 12:35');
    expect(runLabel('Renommée à la main', 'Revue des bases')).toBe('Renommée à la main');
    expect(runLabel('Revue des bases · ', 'Revue des bases')).toBe('Revue des bases · ');
  });
});

describe('commandes de fond', () => {
  const cmd = { id: 'b', kind: 'command', toolUseId: null, description: './test.sh ci', agentType: null, background: true, startedAt: new Date().toISOString(), toolUses: 0, lastTool: null, summary: null };
  const agent = { ...cmd, id: 'a', kind: 'agent', description: 'Explore' };
  it('libellé des sous-agents et des commandes', () => {
    expect(cliSubagentsLabel([agent, agent])).toBe('2 sous-agents au travail');
    expect(cliSubagentsLabel([agent, cmd])).toBe('1 sous-agent au travail, 1 commande en arrière-plan');
    expect(cliSubagentsLabel([{ ...agent, kind: undefined }])).toBe('1 sous-agent au travail');
  });
  it('session au repos qui attend une commande de fond', () => {
    expect(waitingCommandsHint({ status: 'RUNNING', activity: 'IDLE', subagents: [cmd] })).toBe('attend une commande en arrière-plan');
    expect(waitingCommandsHint({ status: 'RUNNING', activity: 'IDLE', subagents: [cmd, cmd] })).toBe('attend 2 commandes en arrière-plan');
    expect(waitingCommandsHint({ status: 'RUNNING', activity: 'BUSY', subagents: [cmd] })).toBeNull();
    expect(waitingCommandsHint({ status: 'RUNNING', activity: 'IDLE', subagents: [agent] })).toBeNull();
    expect(waitingCommandsHint({ status: 'COMPLETED', activity: 'IDLE', subagents: [cmd] })).toBeNull();
  });
});

describe('taskCardStatus', () => {
  it('nomme toujours le statut, avec son étiquette', () => {
    expect(taskCardStatus({ status: 'IN_PROGRESS', stateLabel: 'En cours', statusTag: 'tests' })).toEqual({ tone: 'working', icon: 'bi-square-half', label: 'En cours', tag: 'tests' });
    expect(taskCardStatus({ status: 'IN_PROGRESS' }).label).toBe('En cours');
  });
  it('fait ressortir un statut qui attend une personne', () => {
    expect(taskCardStatus({ status: 'IN_PROGRESS', stateLabel: 'À valider', stateAttention: true })).toMatchObject({ tone: 'attention', label: 'À valider' });
  });
  it('en attente tant qu\'aucun agent ne travaille', () => {
    expect(taskCardStatus({ status: 'IN_PROGRESS', waitingSince: '2026-11-30T00:00:00Z' }).tone).toBe('waiting');
    expect(taskCardStatus({ status: 'IN_PROGRESS', waitingSince: '2026-11-30T00:00:00Z' }, true).tone).toBe('working');
  });
  it('terminée, annulée, reprise', () => {
    expect(taskCardStatus({ status: 'DONE', stateLabel: 'Terminée' })).toMatchObject({ tone: 'done', icon: 'bi-check-square-fill' });
    expect(taskCardStatus({ status: 'CANCELLED' })).toMatchObject({ tone: 'cancelled', label: 'Annulée' });
    expect(taskCardStatus({ status: 'DONE' }, true)).toMatchObject({ tone: 'working', label: 'Reprise' });
  });
});
