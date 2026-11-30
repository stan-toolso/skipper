import { describe, expect, it } from 'vitest';
import { recurringTaskInstructions, validTaskTemplate } from './task.js';

describe('validTaskTemplate', () => {
  it('laisse inchangé ce qui est absent', () => {
    expect(validTaskTemplate({})).toEqual({});
    expect(validTaskTemplate({ taskPriority: null, taskTags: null })).toEqual({});
  });

  it('accepte la priorité de GraphQL (majuscules)', () => {
    expect(validTaskTemplate({ taskPriority: 'HIGH' as never })).toEqual({ priority: 'high' });
  });

  it('refuse une priorité inconnue', () => {
    expect(() => validTaskTemplate({ taskPriority: 'critique' as never })).toThrow(/Priorité inconnue/);
  });

  it('nettoie les étiquettes : vides retirées, doublons sans casse, 40 caractères', () => {
    expect(validTaskTemplate({ taskTags: [' rapport ', '', 'Rapport', 'x'.repeat(50)] })).toEqual({ tags: ['rapport', 'x'.repeat(40)] });
    expect(validTaskTemplate({ taskTags: [] })).toEqual({ tags: [] });
  });

  it('refuse plus de 20 étiquettes', () => {
    expect(() => validTaskTemplate({ taskTags: Array.from({ length: 21 }, (_, i) => `t${i}`) })).toThrow(/Trop d'étiquettes/);
  });
});

describe('recurringTaskInstructions', () => {
  it('nomme la tâche récurrente et demande de clore la tâche', () => {
    const text = recurringTaskInstructions('Rapport du lundi');
    expect(text).toContain('« Rapport du lundi »');
    expect(text).toContain('done');
  });
});
