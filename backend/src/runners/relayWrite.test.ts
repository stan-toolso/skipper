import { mkdtemp, readFile, stat, readdir, writeFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeExecutableAtomically } from './relayWrite.js';

describe('writeExecutableAtomically', () => {
  it('écrit un script exécutable sans laisser de fichier temporaire', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'relay-'));
    const file = path.join(dir, 'claude');
    await writeExecutableAtomically(file, '#!/bin/sh\necho a\n');
    expect(await readFile(file, 'utf8')).toBe('#!/bin/sh\necho a\n');
    expect((await stat(file)).mode & 0o777).toBe(0o755);
    expect(await readdir(dir)).toEqual(['claude']);
  });

  it('ne réécrit pas un relais identique (même inode) et remplace par un nouvel inode sinon', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'relay-'));
    const file = path.join(dir, 'claude');
    await writeExecutableAtomically(file, 'v1');
    const ino = (await stat(file)).ino;
    await writeExecutableAtomically(file, 'v1');
    expect((await stat(file)).ino).toBe(ino);
    await writeExecutableAtomically(file, 'v2');
    expect((await stat(file)).ino).not.toBe(ino);
    expect(await readFile(file, 'utf8')).toBe('v2');
  });

  it('rend exécutable un relais identique mais sans droit d’exécution', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'relay-'));
    const file = path.join(dir, 'claude');
    await writeFile(file, 'v1');
    await chmod(file, 0o644);
    await writeExecutableAtomically(file, 'v1');
    expect((await stat(file)).mode & 0o777).toBe(0o755);
  });

  it('supporte des écritures concurrentes', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'relay-'));
    const file = path.join(dir, 'claude');
    await Promise.all(Array.from({ length: 10 }, (_, i) => writeExecutableAtomically(file, i % 2 ? 'a' : 'b')));
    expect(['a', 'b']).toContain(await readFile(file, 'utf8'));
    expect(await readdir(dir)).toEqual(['claude']);
  });
});
