import { describe, expect, it } from 'vitest';
import { sdkClaudeBinary } from './claudeBinary.js';

describe('sdkClaudeBinary', () => {
  const resolveFrom = (present: string[]) => (id: string) => {
    if (present.some((p) => id.startsWith(`${p}/`))) return `/nm/${id}`;
    throw new Error(`Cannot find module ${id}`);
  };

  it('prend le binaire glibc du SDK sous Linux', () => {
    const r = resolveFrom(['@anthropic-ai/claude-agent-sdk-linux-x64', '@anthropic-ai/claude-agent-sdk-linux-x64-musl']);
    expect(sdkClaudeBinary('linux', 'x64', r, () => true)).toBe('/nm/@anthropic-ai/claude-agent-sdk-linux-x64/claude');
  });

  it('retombe sur la variante musl', () => {
    const r = resolveFrom(['@anthropic-ai/claude-agent-sdk-linux-x64-musl']);
    expect(sdkClaudeBinary('linux', 'x64', r, () => true)).toBe('/nm/@anthropic-ai/claude-agent-sdk-linux-x64-musl/claude');
  });

  it('renvoie null sans paquet ni fichier', () => {
    expect(sdkClaudeBinary('linux', 'x64', resolveFrom([]), () => true)).toBeNull();
    expect(sdkClaudeBinary('linux', 'x64', resolveFrom(['@anthropic-ai/claude-agent-sdk-linux-x64']), () => false)).toBeNull();
  });

  it('trouve le binaire réellement installé', () => {
    if (process.platform !== 'linux' || process.arch !== 'x64') return;
    expect(sdkClaudeBinary()).toMatch(/claude-agent-sdk-linux-x64(-musl)?\/claude$/);
  });
});
