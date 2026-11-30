import { chmod, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';

/**
 * Écrit un script exécutable sans jamais exposer un fichier ouvert en écriture à un `exec` concurrent.
 * Plusieurs sessions d'un projet démarrent parfois dans la même seconde (réveil de tâches) et chacune réécrivait le relais
 * sur place : Linux refuse d'exécuter un fichier ouvert en écriture (`spawn ETXTBSY`, 30/11/2026, session 8cf9a676).
 * Contenu identique et déjà exécutable : rien à faire ; sinon fichier temporaire unique puis `rename` (atomique, nouvel inode).
 */
export async function writeExecutableAtomically(file: string, content: string): Promise<void> {
  const current = await readFile(file, 'utf8').catch(() => null);
  if (current === content) {
    const mode = await stat(file).then((s) => s.mode & 0o777).catch(() => 0);
    if ((mode & 0o755) === 0o755) return;
  }
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tmp, content, { mode: 0o755 });
    await chmod(tmp, 0o755);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

