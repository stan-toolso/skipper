import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** Contrôles attestés et politique de livraison étendue, sur une base PostgreSQL jetable (TEST_DATABASE_URL). */
const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl && process.env.CI) throw new Error('TEST_DATABASE_URL est obligatoire en CI (service PostgreSQL du job)');

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describe.skipIf(!adminUrl)('contrôles attestés (PostgreSQL)', () => {
  const name = `skipper_test_attested_${process.pid}_${Date.now()}`;
  let pool: pg.Pool;
  let repo: typeof import('./attestedCheckRepository.js').attestedCheckRepository;
  let deliveries: typeof import('./repository.js').deliveryRepository;
  let project: string;
  let prId: string;
  let stan: string;
  const id = async (sql: string, args: unknown[]) => (await pool.query<{ id: string }>(sql, args)).rows[0].id;

  beforeAll(async () => {
    await admin((c) => c.query(`CREATE DATABASE ${name}`));
    const u = new URL(adminUrl!);
    u.pathname = `/${name}`;
    vi.resetModules();
    process.env.DATABASE_URL = u.toString();
    const { runMigrations } = await import('../db/migrate.js');
    await runMigrations();
    pool = (await import('../db/pool.js')).pool;
    repo = (await import('./attestedCheckRepository.js')).attestedCheckRepository;
    deliveries = (await import('./repository.js')).deliveryRepository;
    project = await id(`INSERT INTO projects (name, slug) VALUES ('Curso', 'curso') RETURNING id`, []);
    stan = await id(`INSERT INTO users (email, name) VALUES ('stan@example.com', 'Stan') RETURNING id`, []);
    prId = await id(`INSERT INTO pull_requests (project_id, number, url, title, head_branch, status, created_by_type) VALUES ($1, 7, 'u', 'PR', 'b', 'open', 'human') RETURNING id`, [project]);
  });

  afterAll(async () => {
    await pool?.end();
    await admin((c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
  });

  it('file : un contrôle actif par commit, un en cours par projet ; historique gardé, relance sur demande', async () => {
    const task = await id(`INSERT INTO tasks (project_id, title, status, created_by_type) VALUES ($1, 'Écran', 'in_progress', 'human') RETURNING id`, [project]);
    const input = { projectId: project, sha: 'abc', branch: 'b', taskId: task, pullRequestId: prId, worksessionId: null, trigger: 'push' as const, command: './test.sh ci', timeoutSeconds: 600 };
    const first = await repo.enqueue(input);
    expect(first).toMatchObject({ created: true, check: { status: 'queued', attempts: 1, trigger: 'push', taskId: task } });
    // Même commit encore actif : le demandeur s'y rattache, pas de doublon.
    const again = await repo.enqueue({ ...input, trigger: 'agent', requestedByUserId: stan });
    expect(again).toMatchObject({ created: false, check: { id: first.check.id, requestedByUserId: stan } });
    const other = await repo.enqueue({ ...input, sha: 'def' });
    expect(await repo.queuePosition(other.check)).toBe(2);

    const running = await repo.claimNext('i1');
    expect(running).toMatchObject({ id: first.check.id, status: 'running', instanceId: 'i1' });
    expect(running?.startedAt).not.toBeNull();
    // Un seul en cours par projet : le suivant attend.
    expect(await repo.claimNext('i2')).toBeNull();
    await repo.finish(running!.id, { status: 'error', error: 'git' });
    // Une erreur se relance (nouvelle exécution, rang 2), un résultat seulement sur demande.
    const retry = await repo.enqueue({ ...input, trigger: 'policy' });
    expect(retry).toMatchObject({ created: true, check: { attempts: 2 } });
    expect((await repo.cancel(other.check.id, stan))?.status).toBe('cancelled');
    const r2 = await repo.claimNext('i1');
    expect(r2?.id).toBe(retry.check.id);
    await repo.finish(r2!.id, { status: 'failed', seconds: 12, exitCode: 1, log: 'FAIL' });
    expect(await repo.enqueue(input)).toMatchObject({ created: false, check: { status: 'failed' } });
    expect(await repo.enqueue({ ...input, trigger: 'manual', force: true })).toMatchObject({ created: true, check: { attempts: 3 } });
    expect(await repo.failedCount(prId)).toBe(1);
    expect(await repo.latestForPullRequest(prId)).toMatchObject({ sha: 'abc', status: 'queued', attempts: 3 });
    expect((await repo.latestForTasks([task])).get(task)?.attempts).toBe(3);
    expect((await repo.listForTask(task)).map((c) => c.status)).toEqual(['queued', 'failed', 'cancelled', 'error']);
  });

  it('commits poussés dépassés annulés ; pr_open n’écrase rien ; contrôles orphelins passés en erreur', async () => {
    const base = { projectId: project, branch: 'b', taskId: null, pullRequestId: prId, worksessionId: null, command: 'c', timeoutSeconds: 60 };
    await repo.enqueue({ ...base, sha: 'p1', trigger: 'push' });
    await repo.enqueue({ ...base, sha: 'p2', trigger: 'push', requestedBySessionId: null, requestedByUserId: stan });
    expect(await repo.cancelSupersededPushes(prId, 'p3')).toBe(1);
    expect((await repo.find(project, 'p2'))?.status).toBe('queued');

    await repo.recordFromPrOpen({ projectId: project, sha: 'abc', branch: 'b', taskId: null, worksessionId: null, sessionId: null, command: 'x', passed: true, seconds: 1, log: null });
    expect((await repo.find(project, 'abc'))?.source).toBe('skipper');
    await repo.recordFromPrOpen({ projectId: project, sha: 'pro', branch: 'b', taskId: null, worksessionId: null, sessionId: null, command: './test.sh ci', passed: true, seconds: 90, log: null });
    await repo.attachToPullRequest(project, 'pro', prId);
    expect(await repo.find(project, 'pro')).toMatchObject({ status: 'passed', source: 'pr_open', trigger: 'pr_open', pullRequestId: prId });

    // Libère le projet puis réserve un contrôle pour une instance disparue.
    await pool.query(`UPDATE attested_checks SET status = 'cancelled' WHERE project_id = $1 AND status IN ('queued', 'running')`, [project]);
    const lost = await repo.claimNow({ ...base, sha: 'ghi', trigger: 'deploy', instanceId: 'disparue' });
    expect(lost?.status).toBe('running');
    expect(await repo.claimNow({ ...base, sha: 'jkl', trigger: 'deploy', instanceId: 'i1' })).toBeNull();
    expect((await repo.failStale(['i1'], 90)).map((c) => c.sha)).toEqual(['ghi']);
    expect((await repo.find(project, 'ghi'))?.status).toBe('error');
  });

  it('lot 2 : niveau de risque par commit, demande d’accord une fois, déploiement précédent, suspension', async () => {
    const { riskService } = await import('./riskService.js');
    await riskService.save({ pullRequestId: prId, sha: 'abc', level: 2, rulesLevel: 2, reviewerLevel: 1, reasons: ['migration'] });
    expect(await riskService.markApprovalAsked(prId, 'abc')).toBe(true);
    expect(await riskService.markApprovalAsked(prId, 'abc')).toBe(false);
    await riskService.save({ pullRequestId: prId, sha: 'abc', level: 2, rulesLevel: 2, reviewerLevel: 1, reasons: ['migration'] });
    expect((await riskService.get(prId))?.approvalAskedAt).not.toBeNull();
    await riskService.save({ pullRequestId: prId, sha: 'def', level: 1, rulesLevel: 0, reviewerLevel: 1, reasons: [] });
    expect(await riskService.get(prId)).toMatchObject({ sha: 'def', level: 1, approvalAskedAt: null });
    expect((await riskService.getMany([prId])).get(prId)?.reasons).toEqual([]);

    const old = await id(`INSERT INTO deliveries (project_id, kind, status, sha, created_at, finished_at) VALUES ($1, 'deploy', 'succeeded', 'aaa1111', now() - interval '2 hours', now() - interval '2 hours') RETURNING id`, [project]);
    const cur = await id(`INSERT INTO deliveries (project_id, kind, status, sha, created_at, started_at) VALUES ($1, 'deploy', 'running', 'bbb2222', now(), now()) RETURNING id`, [project]);
    expect(old).toBeTruthy();
    expect(await deliveries.previousDeployedSha(project, cur)).toBe('aaa1111');

    const cfg = await deliveries.setConfig(project, { vaultItem: 'curso-2', command: 'deploy.sh', verifyCommand: 'verify', verifyMinutes: 15, rollbackCommand: 'deploy.sh --ref {previous_sha}' }, stan);
    expect(cfg).toMatchObject({ verifyCommand: 'verify', verifyMinutes: 15, rollbackCommand: 'deploy.sh --ref {previous_sha}' });
    await deliveries.setPolicy(project, [], stan, { defaultMode: 'auto_merge', maxAutoLevel: 1, autoDeploy: true });
    expect(await deliveries.suspendAutoDeploy(project, 'retour arrière')).toBe(true);
    expect(await deliveries.suspendAutoDeploy(project, 'encore')).toBe(false);
    expect(await deliveries.getPolicy(project)).toMatchObject({ maxAutoLevel: 1, autoDeploy: true, autoDeploySuspendedReason: 'retour arrière' });
    await deliveries.setPolicy(project, [], stan, { defaultMode: 'auto_merge', maxAutoLevel: 1, autoDeploy: true });
    expect((await deliveries.getPolicy(project))?.autoDeploySuspendedAt).toBeNull();
  });

  it('lot 3 : délai, blocage, régressions des fusions automatiques, dossiers remontés, bilan', async () => {
    const { riskService } = await import('./riskService.js');
    const pr2 = await id(`INSERT INTO pull_requests (project_id, number, url, title, head_branch, status, created_by_type) VALUES ($1, 8, 'u', 'PR auto', 'b2', 'merged', 'human') RETURNING id`, [project]);
    await riskService.save({ pullRequestId: pr2, sha: 's1', level: 1, rulesLevel: 1, reviewerLevel: 0, reasons: [], files: ['back/src/plan.ts', 'front/a.tsx'] });
    const until = new Date(Date.now() + 3600_000);
    expect(await riskService.announceVeto(pr2, 's1', until)).toBe(true);
    expect(await riskService.announceVeto(pr2, 's1', until)).toBe(false);
    await riskService.save({ pullRequestId: pr2, sha: 's1', level: 1, rulesLevel: 1, reviewerLevel: 0, reasons: [], files: ['back/src/plan.ts', 'front/a.tsx'] });
    expect((await riskService.get(pr2))?.vetoUntil).not.toBeNull();
    expect(await riskService.block(pr2, stan, 'non')).toMatchObject({ blockedById: stan, blockedReason: 'non' });
    expect(await riskService.unblock(pr2)).toMatchObject({ blockedAt: null, vetoUntil: null });
    await riskService.markAutoMerged(pr2);
    expect(await riskService.autoMergedCount(project, 7)).toBe(1);
    expect(await riskService.autoMergedSince(project, new Date(Date.now() - 60_000))).toEqual([{ number: 8, title: 'PR auto', level: 1 }]);

    // Livraison de fusion de la PR #8, puis tâche « Régression » rattachée.
    const merge = await id(`INSERT INTO deliveries (project_id, kind, status, pr_number, created_at, finished_at) VALUES ($1, 'merge', 'succeeded', 8, now(), now()) RETURNING id`, [project]);
    const bug = await id(`INSERT INTO tasks (project_id, title, status, created_by_type, tags) VALUES ($1, 'Plan cassé', 'todo', 'human', ARRAY['Régression']) RETURNING id`, [project]);
    await pool.query(`INSERT INTO delivery_tasks (task_id, delivery_id, source) VALUES ($1, $2, 'auto')`, [bug, merge]);
    const other = await id(`INSERT INTO tasks (project_id, title, status, created_by_type, tags) VALUES ($1, 'Qualité coach', 'todo', 'human', ARRAY['qualité']) RETURNING id`, [project]);
    await pool.query(`INSERT INTO delivery_tasks (task_id, delivery_id, source) VALUES ($1, $2, 'auto')`, [other, merge]);
    const links = await riskService.regressionsOfAutoMerges(project, 14);
    expect(links).toEqual([{ taskId: bug, taskTitle: 'Plan cassé', pullRequestId: pr2, files: ['back/src/plan.ts', 'front/a.tsx'] }]);
    expect(await riskService.addBumps(project, bug, pr2, ['back/src', 'front'], new Date(Date.now() + 86_400_000))).toBe(2);
    expect(await riskService.addBumps(project, bug, pr2, ['back/src', 'front'], new Date(Date.now() + 86_400_000))).toBe(0);
    expect((await riskService.activeBumpDirs(project)).sort()).toEqual(['back/src', 'front']);

    await deliveries.setPolicy(project, [], stan, { maxAutoLevel: 1, vetoMaxLevel: 2, vetoMinutes: 20, vetoHours: '8-20', dailyDigest: true });
    expect(await deliveries.getPolicy(project)).toMatchObject({ vetoMaxLevel: 2, vetoMinutes: 20, vetoHours: '8-20', dailyDigest: true });
    expect(await deliveries.suspendVeto(project, 'trop de régressions')).toBe(true);
    expect(await deliveries.suspendVeto(project, 'encore')).toBe(false);
    expect(await deliveries.claimDigest(project, '2026-11-29')).toBe(true);
    expect(await deliveries.claimDigest(project, '2026-11-29')).toBe(false);
    expect(await deliveries.claimDigest(project, '2026-11-30')).toBe(true);
    expect((await deliveries.autoMergeProjects()).map((p) => p.projectId)).toContain(project);
  });

  it('état de la politique par PR : rangé, remplacé, lu en lot', async () => {
    const { riskService } = await import('./riskService.js');
    const until = new Date(Date.now() + 1800_000);
    await riskService.saveState(prId, 'check', 'contrôle attesté lancé', null);
    await riskService.saveState(prId, 'wait', 'part sauf objection', until);
    const states = await riskService.statesOf([prId]);
    expect(states.get(prId)).toMatchObject({ action: 'wait', reason: 'part sauf objection' });
    expect(states.get(prId)?.until?.getTime()).toBe(until.getTime());
  });

  it('politique : mode par défaut et relecture de toutes les PR', async () => {
    await deliveries.setPolicy(project, [], stan, { reviewAll: true });
    expect(await deliveries.getPolicy(project)).toMatchObject({ rules: [], defaultMode: 'manual', reviewAll: true, mergeUserId: stan });
    expect((await deliveries.autoMergeProjects()).map((p) => p.projectId)).toEqual([project]);
    await deliveries.setPolicy(project, [], stan, {});
    expect(await deliveries.autoMergeProjects()).toEqual([]);
    await deliveries.setPolicy(project, [], stan, { defaultMode: 'auto_merge' });
    expect((await deliveries.autoMergeProjects()).map((p) => p.defaultMode)).toEqual(['auto_merge']);
  });
});
