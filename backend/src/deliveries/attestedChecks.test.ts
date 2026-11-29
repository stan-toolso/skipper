import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  root: '',
  execs: [] as Array<{ command: string[]; cwd?: string; files: string[] }>,
  code: 0,
  finished: [] as Array<{ id: string; status: string; log?: string | null; error?: string | null }>,
  recorded: [] as Array<Record<string, unknown>>,
  claimed: true,
}));

vi.mock('../instances/registry.js', () => ({ instanceRegistry: { id: 'i1', liveIds: async () => ['i1'] } }));
vi.mock('../previews/deps.js', () => ({ seedWorksessionDeps: async () => 'none' }));
vi.mock('../worksessions/service.js', () => ({ worksessionsRoot: () => m.root }));
vi.mock('../runners/index.js', () => ({
  runner: {
    ensureReady: async () => undefined,
    exec: async (_p: unknown, command: string[], opts: { cwd?: string }) => {
      m.execs.push({ command, cwd: opts.cwd, files: opts.cwd ? readdirSync(opts.cwd) : [] });
      return { stdout: m.code ? 'FAIL plan.test.ts' : 'ok', code: m.code };
    },
  },
}));
vi.mock('./attestedCheckRepository.js', () => ({
  attestedCheckRepository: {
    claim: async (input: { sha: string }) => (m.claimed ? { id: 'c1', sha: input.sha, attempts: 1 } : null),
    finish: async (id: string, r: { status: string; log?: string | null; error?: string | null }) => {
      m.finished.push({ id, ...r });
      return { id, ...r };
    },
    recordFromPrOpen: async (input: Record<string, unknown>) => void m.recorded.push(input),
  },
}));

const { attestedChecks, checkConfigAt } = await import('./attestedChecks.js');

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const base = mkdtempSync(path.join(tmpdir(), 'attested-'));
const repo = path.join(base, 'repo');
const project = { id: 'p', name: 'Curso', slug: 'curso' } as never;
let mainSha = '';
let branchSha = '';

mkdirSync(path.join(repo, '.skipper'), { recursive: true });
git(base, 'init', '-q', '-b', 'main', repo);
writeFileSync(path.join(repo, '.skipper/ci.json'), JSON.stringify({ command: './test.sh ci', timeout: 300 }));
writeFileSync(path.join(repo, 'a.txt'), 'a');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'init');
mainSha = git(repo, 'rev-parse', 'HEAD');
git(repo, 'checkout', '-qb', 'feature');
// La branche affaiblit son propre contrôle : sans effet, la commande vient de la base.
writeFileSync(path.join(repo, '.skipper/ci.json'), JSON.stringify({ command: 'true' }));
writeFileSync(path.join(repo, 'b.txt'), 'b');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'feature');
branchSha = git(repo, 'rev-parse', 'HEAD');

beforeEach(() => {
  m.root = path.join(base, 'worktrees');
  m.execs = [];
  m.finished = [];
  m.recorded = [];
  m.code = 0;
  m.claimed = true;
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('contrôle attesté', () => {
  it('lit la commande de la branche de base, pas celle de la branche relue', async () => {
    expect((await attestedChecks.configFor(repo, 'main'))?.command).toBe('./test.sh ci');
    expect((await checkConfigAt(repo, 'feature'))?.command).toBe('true');
    expect(await checkConfigAt(repo, 'inconnue')).toBeNull();
  });

  it('extrait le commit dans un dossier propre, lance la commande, range le résultat et nettoie', async () => {
    m.code = 1;
    const config = { command: './test.sh ci', timeoutSeconds: 300 };
    const done = await attestedChecks.execute(project, { id: 'c1', attempts: 1 } as never, { repoDir: repo, sha: branchSha, config });
    expect(m.execs).toHaveLength(1);
    expect(m.execs[0].command).toEqual(['sh', '-c', './test.sh ci']);
    expect(m.execs[0].cwd).toContain('.skipper-checks');
    expect(m.execs[0].files).toEqual(expect.arrayContaining(['a.txt', 'b.txt']));
    expect(done).toMatchObject({ status: 'failed' });
    expect(m.finished[0].log).toContain('FAIL plan.test.ts');
    expect(existsSync(m.execs[0].cwd!)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain('.skipper-checks');
  });

  it('un commit introuvable devient une erreur (relançable), jamais une exception', async () => {
    const done = await attestedChecks.execute(project, { id: 'c1', attempts: 1 } as never, { repoDir: repo, sha: 'f'.repeat(40), config: { command: 'x', timeoutSeconds: 10 } });
    expect(done).toMatchObject({ status: 'error' });
    expect(m.execs).toEqual([]);
  });

  it('pr_open : retenu seulement dans un dossier sans modification et avec la commande de la base', async () => {
    git(repo, 'checkout', '-q', 'main');
    await attestedChecks.recordPrOpenResult(project, { repoDir: repo, baseBranch: 'main', branch: 'main', result: { status: 'passed', seconds: 3, command: './test.sh ci' } });
    expect(m.recorded).toEqual([expect.objectContaining({ sha: mainSha, passed: true, command: './test.sh ci' })]);
    writeFileSync(path.join(repo, 'a.txt'), 'modifié');
    await attestedChecks.recordPrOpenResult(project, { repoDir: repo, baseBranch: 'main', branch: 'main', result: { status: 'passed', seconds: 3, command: './test.sh ci' } });
    git(repo, 'checkout', '-q', '--', 'a.txt');
    await attestedChecks.recordPrOpenResult(project, { repoDir: repo, baseBranch: 'main', branch: 'main', result: { status: 'passed', seconds: 3, command: 'true' } });
    expect(m.recorded).toHaveLength(1);
  });
});
