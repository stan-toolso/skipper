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

  it('un contrôle par commit ; une erreur se reprend, un résultat jamais', async () => {
    const input = { projectId: project, sha: 'abc', branch: 'b', pullRequestId: prId, command: './test.sh ci', instanceId: 'i1' };
    const c = await repo.claim(input);
    expect(c).toMatchObject({ status: 'running', attempts: 1, source: 'skipper' });
    expect(await repo.claim(input)).toBeNull();
    await repo.finish(c!.id, { status: 'error', error: 'git' });
    const again = await repo.claim(input);
    expect(again).toMatchObject({ status: 'running', attempts: 2, error: null });
    await repo.finish(again!.id, { status: 'failed', seconds: 12, log: 'FAIL' });
    expect(await repo.claim(input)).toBeNull();
    expect(await repo.failedCount(prId)).toBe(1);
    expect(await repo.latestForPullRequest(prId)).toMatchObject({ sha: 'abc', status: 'failed', seconds: 12 });
    expect((await repo.latestForPullRequests([prId])).get(prId)?.sha).toBe('abc');
  });

  it('pr_open : n’écrase rien, puis rattaché à la PR ; contrôles orphelins passés en erreur', async () => {
    await repo.recordFromPrOpen({ projectId: project, sha: 'abc', branch: 'b', command: 'x', passed: true, seconds: 1, log: null });
    expect((await repo.find(project, 'abc'))?.status).toBe('failed');
    await repo.recordFromPrOpen({ projectId: project, sha: 'def', branch: 'b', command: './test.sh ci', passed: true, seconds: 90, log: null });
    await repo.attachToPullRequest(project, 'def', prId);
    expect(await repo.find(project, 'def')).toMatchObject({ status: 'passed', source: 'pr_open', pullRequestId: prId });
    await repo.claim({ projectId: project, sha: 'ghi', branch: 'b', pullRequestId: prId, command: 'c', instanceId: 'disparue' });
    expect(await repo.failStale(['i1'], 90)).toBe(1);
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
