import { afterEach, describe, expect, it } from 'vitest';
import { config, parseForgejoRemotes } from '../config.js';
import { projectForgeRepo, remoteForgeGitAuthArgs, remoteForgeOf, remoteForgeRepo } from './forgejo.js';

const saved = config.forgejo.remotes;
afterEach(() => {
  config.forgejo.remotes = saved;
});

describe('forges Forgejo distantes', () => {
  it('lit FORGEJO_REMOTES (url|jeton, virgules ou sauts de ligne)', () => {
    expect(parseForgejoRemotes('https://a.example/forge/|tok1, https://b.example|tok2\nmauvais|x\nhttps://c.example|')).toEqual([
      { url: 'https://a.example/forge', token: 'tok1' },
      { url: 'https://b.example', token: 'tok2' },
    ]);
    expect(parseForgejoRemotes('')).toEqual([]);
  });

  it('reconnaît le dépôt d’une forge distante et son authentification git', () => {
    config.forgejo.remotes = [{ url: 'https://skipper-2.example/forge', token: 'secret' }];
    expect(remoteForgeOf('https://github.com/a/b.git')).toBeNull();
    const repo = remoteForgeRepo('https://skipper-2.example/forge/skipper/skipper.git');
    expect(repo).toMatchObject({ owner: 'skipper', name: 'skipper', forge: { url: 'https://skipper-2.example/forge', apiUrl: 'https://skipper-2.example/forge', local: false } });
    expect(projectForgeRepo({ gitUrl: 'https://skipper-2.example/forge/skipper/skipper.git', gitHosted: false, slug: 'skipper' })?.name).toBe('skipper');
    const args = remoteForgeGitAuthArgs(repo!.forge!);
    expect(args[0]).toBe('-c');
    expect(args[1]).toBe(`http.https://skipper-2.example/forge/.extraheader=AUTHORIZATION: basic ${Buffer.from('skipper:secret').toString('base64')}`);
  });
});
