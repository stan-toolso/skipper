import { describe, expect, it } from 'vitest';
import { applyBumps, circuitDecision, digestText, dirOf, parseVetoHours, vetoDeadline } from './veto.js';
import { autoMergeDecision, type ReviewState } from './policy.js';

const approved: ReviewState = { sessionId: 'r1', headSha: 'abc', done: true, verdict: 'approved', error: null, auto: true };
const base = { pr: { status: 'open', isDraft: false, checksState: 'SUCCESS' }, headSha: 'abc', reviews: [approved], authorBusy: false, deliveryActive: false, maxAutoLevel: 1, vetoMaxLevel: 2 };

describe("délai d'opposition", () => {
  it('plage horaire', () => {
    expect(parseVetoHours('9-19')).toEqual({ start: 9, end: 19 });
    expect(() => parseVetoHours('19-9')).toThrow();
    expect(() => parseVetoHours('9h')).toThrow();
  });

  it('échéance : dans la plage, ou à son ouverture (heure de Paris)', () => {
    // 29/11/2026 : heure d'hiver, Paris = UTC+1.
    expect(vetoDeadline(new Date('2026-11-29T10:00:00Z'), 30, '9-19').toISOString()).toBe('2026-11-29T10:30:00.000Z');
    // 22 h à Paris : le lendemain 9 h + 30 min.
    expect(vetoDeadline(new Date('2026-11-29T21:00:00Z'), 30, '9-19').toISOString()).toBe('2026-11-30T08:30:00.000Z');
    // 6 h à Paris : 9 h le jour même.
    expect(vetoDeadline(new Date('2026-11-30T05:00:00Z'), 30, '9-19').toISOString()).toBe('2026-11-30T08:30:00.000Z');
    expect(vetoDeadline(new Date('2026-11-29T21:00:00Z'), 15, '0-24').toISOString()).toBe('2026-11-29T21:15:00.000Z');
  });

  it('décision : annonce, attente, départ ; accord au-delà, ou si bloquée, ou disjoncteur', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(autoMergeDecision({ ...base, riskLevel: 2, veto: { until: null, blocked: false }, now })).toMatchObject({ action: 'announce', level: 2 });
    expect(autoMergeDecision({ ...base, riskLevel: 2, veto: { until: new Date('2026-11-29T12:30:00Z'), blocked: false }, now }).action).toBe('wait');
    expect(autoMergeDecision({ ...base, riskLevel: 2, veto: { until: new Date('2026-11-29T11:30:00Z'), blocked: false }, now })).toMatchObject({ action: 'merge' });
    expect(autoMergeDecision({ ...base, riskLevel: 3, veto: null, now }).action).toBe('approval');
    expect(autoMergeDecision({ ...base, riskLevel: 2, veto: { until: new Date('2026-11-29T11:30:00Z'), blocked: true }, now }).action).toBe('approval');
    expect(autoMergeDecision({ ...base, riskLevel: 2, vetoSuspended: true, veto: null, now }).action).toBe('approval');
    expect(autoMergeDecision({ ...base, riskLevel: 1, veto: null, now }).action).toBe('merge');
  });
});

describe('disjoncteur de confiance', () => {
  it('remonte d’un niveau les dossiers touchés par une régression', () => {
    expect(dirOf('back/src/a.ts')).toBe('back/src');
    expect(dirOf('README.md')).toBe('');
    expect(applyBumps({ level: 0, reasons: [] }, ['back/src/a.ts'], ['back/src'])).toMatchObject({ level: 1 });
    expect(applyBumps({ level: 0, reasons: [] }, ['back/src/x/a.ts'], ['back/src'])).toEqual({ level: 0, reasons: [] });
    expect(applyBumps({ level: 3, reasons: [] }, ['back/src/a.ts'], ['back/src']).level).toBe(3);
  });

  it('suspend le délai d’opposition au-delà du seuil', () => {
    expect(circuitDecision({ autoMerged: 10, regressions: 1 }).trip).toBe(false);
    expect(circuitDecision({ autoMerged: 10, regressions: 3 }).trip).toBe(true);
    expect(circuitDecision({ autoMerged: 8, regressions: 2 }).trip).toBe(true);
    expect(circuitDecision({ autoMerged: 4, regressions: 2 }).trip).toBe(false);
  });
});

describe('bilan quotidien', () => {
  it('rien à dire : pas de message', () => {
    expect(digestText({ projectName: 'Curso', since: new Date(), autoMerges: [], humanMerges: 0, deploys: [], awaitingApproval: [], vetoPending: [], blocked: [], regressions: [], autoShare7d: null, suspended: [] })).toBeNull();
  });
  it('liste fusions, mises en production, accords et délais', () => {
    const text = digestText({
      projectName: 'Curso',
      since: new Date('2026-11-28T07:00:00Z'),
      autoMerges: [{ number: 501, title: 'Texte', level: 0 }],
      humanMerges: 1,
      deploys: [{ sha: 'abcdef12', status: 'succeeded', error: null }, { sha: '12345678', status: 'failed', error: 'vérification en échec' }],
      awaitingApproval: [{ number: 502, title: 'Migration', level: 3 }],
      vetoPending: [{ number: 503, title: 'OAuth', until: new Date('2026-11-29T09:30:00Z') }],
      blocked: [],
      regressions: [],
      autoShare7d: 0.75,
      suspended: [],
    })!;
    expect(text).toContain('Curso');
    expect(text).toContain('#501');
    expect(text).toContain('1 en échec');
    expect(text).toContain('#502');
    expect(text).toContain('10:30');
    expect(text).toContain('75 %');
  });
});
