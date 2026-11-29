import { describe, expect, it } from 'vitest';
import { assessRisk, combineRisk, globToRegExp, parseRiskConfig, reviewRiskLevel } from './risk.js';
import { parseNumstat } from './riskService.js';

const config = parseRiskConfig(JSON.stringify({
  rules: [
    { paths: ['back/migrations/**'], level: 2, reason: 'migration SQL' },
    { paths: ['**/*OAuth*', 'back/src/auth/**'], level: 2, reason: 'authentification' },
    { paths: ['front/src/**/*.tsx'], level: 1, reason: 'écran' },
    { paths: ['infra/**'], level: 3, reason: 'infrastructure' },
  ],
  ignore: ['**/*.test.ts', 'front/build/**', 'docs/**'],
  size: [{ lines: 200, level: 1 }, { lines: 800, level: 2 }],
}));

describe('niveau de risque', () => {
  it('motifs glob', () => {
    expect(globToRegExp('back/migrations/**').test('back/migrations/2026/1.sql')).toBe(true);
    expect(globToRegExp('back/migrations/**').test('back/migrationsX/1.sql')).toBe(false);
    expect(globToRegExp('**/*OAuth*').test('back/src/StravaOAuthService.ts')).toBe(true);
    expect(globToRegExp('*.md').test('docs/a/b.md')).toBe(true);
    expect(globToRegExp('front/src/*.tsx').test('front/src/a/b.tsx')).toBe(false);
    expect(globToRegExp('a?.ts').test('ab.ts')).toBe(true);
  });

  it('règles : le niveau le plus haut, avec ses raisons', () => {
    expect(assessRisk(config, [{ path: 'back/src/x.ts', added: 3, deleted: 1 }])).toEqual({ level: 0, reasons: [] });
    const r = assessRisk(config, [{ path: 'front/src/Home.tsx', added: 5, deleted: 0 }, { path: 'back/migrations/20261129_x.sql', added: 4, deleted: 0 }]);
    expect(r.level).toBe(2);
    expect(r.reasons.join(' ')).toContain('migration SQL');
    expect(r.reasons.join(' ')).toContain('écran');
    expect(assessRisk(config, [{ path: 'infra/nginx.conf', added: 1, deleted: 1 }]).level).toBe(3);
  });

  it('taille : seules les lignes applicatives comptent', () => {
    expect(assessRisk(config, [{ path: 'back/src/a.ts', added: 150, deleted: 60 }]).level).toBe(1);
    expect(assessRisk(config, [{ path: 'back/src/a.ts', added: 900, deleted: 0 }]).level).toBe(2);
    expect(assessRisk(config, [{ path: 'back/src/a.test.ts', added: 900, deleted: 0 }, { path: 'front/build/x.js', added: 5000, deleted: 0 }, { path: 'img.png', added: null, deleted: null }]).level).toBe(0);
  });

  it('fichier invalide : message lisible', () => {
    expect(() => parseRiskConfig('{')).toThrow(/JSON/);
    expect(() => parseRiskConfig('{"rules":[{"paths":["a"],"level":5}]}')).toThrow(/level/);
    expect(() => parseRiskConfig('{"rules":[{"level":1}]}')).toThrow(/paths/);
    expect(() => parseRiskConfig('{"size":[{"lines":0,"level":1}]}')).toThrow(/taille/);
    expect(parseRiskConfig('{}')).toEqual({ rules: [], ignore: [], size: [] });
  });

  it('niveau du relecteur : dernière ligne « Niveau de risque », combiné au plus haut', () => {
    expect(reviewRiskLevel('✅ Rien de bloquant\n\n…\n\n**Niveau de risque : 1** — écran de réglages')).toEqual({ level: 1, reason: 'écran de réglages' });
    expect(reviewRiskLevel('Niveau de risque : 0\nNiveau de risque : 2 — migration')).toMatchObject({ level: 2 });
    expect(reviewRiskLevel('✅ Rien de bloquant')).toBeNull();
    expect(combineRisk({ level: 1, reasons: ['écran'] }, { level: 2, reason: 'paiement' })).toEqual({ level: 2, reasons: ['écran', 'relecteur : niveau 2 — paiement'] });
    expect(combineRisk({ level: 2, reasons: ['migration'] }, { level: 0, reason: '' })?.level).toBe(2);
    expect(combineRisk(null, null)).toBeNull();
  });

  it('numstat, renommages compris', () => {
    expect(parseNumstat('3\t1\tback/a.ts\n-\t-\timg.png\n2\t0\tfront/{old => new}/b.tsx\n1\t1\tx.ts => y.ts\n')).toEqual([
      { path: 'back/a.ts', added: 3, deleted: 1 },
      { path: 'img.png', added: null, deleted: null },
      { path: 'front/new/b.tsx', added: 2, deleted: 0 },
      { path: 'y.ts', added: 1, deleted: 1 },
    ]);
  });
});
