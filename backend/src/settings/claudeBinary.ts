import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';

/**
 * Binaire natif livré avec le SDK (`@anthropic-ai/claude-agent-sdk-<plateforme>-<arch>[-musl]/claude`), celui
 * qu'utilisent les sessions quand CLAUDE_BIN n'est pas défini. Les cellules n'installent pas d'autre CLI.
 */
export function sdkClaudeBinary(platform: string = process.platform, arch: string = process.arch, resolve: (id: string) => string = createRequire(import.meta.url).resolve, exists: (p: string) => boolean = existsSync): string | null {
  const base = `@anthropic-ai/claude-agent-sdk-${platform}-${arch}`;
  // glibc d'abord (cas des cellules Ubuntu) ; le SDK fait de même hors musl.
  const candidates = platform === 'linux' ? [base, `${base}-musl`] : [base];
  for (const pkg of candidates) {
    try {
      const p = resolve(`${pkg}/claude${platform === 'win32' ? '.exe' : ''}`);
      if (exists(p)) return p;
    } catch {
      /* paquet absent pour cette plateforme */
    }
  }
  return null;
}

/** Binaire Claude Code pour la connexion : CLAUDE_BIN, sinon le CLI installé pour l'utilisateur système, sinon celui du SDK, sinon `claude` du PATH. */
export function claudeBinary(): string {
  if (config.claudeBin) return config.claudeBin;
  const local = path.join(os.homedir(), '.local', 'bin', 'claude');
  if (existsSync(local)) return local;
  return sdkClaudeBinary() ?? 'claude';
}
