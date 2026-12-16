import { describe, expect, it } from 'vitest';
import { openStudyStore } from './sqlite-study-store.js';

const KEY = { person: 'p-1', topic: 'bioquimica' };
const OTHER = { person: 'p-2', topic: 'bioquimica' };
const AT = '2026-12-15T12:00:00.000Z';
const ANSWERS = {
  purpose: 'prova',
  deadline: '',
  start: '',
  materials: '',
  examDate: '',
};

function withGoal() {
  const store = openStudyStore(':memory:');
  store.saveGoal(KEY, { answers: ANSWERS, card: ['a', 'b', 'c'] }, AT);
  return store;
}

const DIAGNOSTIC = {
  questions: [{ node: 'glicolise', name: 'Glicólise', body: 'Q?', key: '2' }],
  index: 0,
  results: {},
};

describe('SqliteStudyEvidence (KBC-205)', () => {
  it('keeps evidence in order, per person; nothing without a goal', () => {
    const { evidence } = withGoal();
    evidence.add(KEY, {
      node: 'glicolise',
      kind: 'activity',
      right: true,
      support: 'alone',
      at: AT,
    });
    evidence.add(KEY, {
      node: 'goal:2',
      kind: 'external',
      right: true,
      support: 'alone',
      at: AT,
      note: 'Fiz no laboratório.',
    });
    evidence.add(OTHER, {
      node: 'glicolise',
      kind: 'card',
      right: false,
      support: 'alone',
      at: AT,
    });
    expect(evidence.all(KEY)).toEqual([
      {
        node: 'glicolise',
        kind: 'activity',
        right: true,
        support: 'alone',
        at: AT,
        note: null,
      },
      {
        node: 'goal:2',
        kind: 'external',
        right: true,
        support: 'alone',
        at: AT,
        note: 'Fiz no laboratório.',
      },
    ]);
    expect(evidence.all(OTHER)).toEqual([]);
  });

  it('sets, changes and clears a state by hand', () => {
    const { evidence } = withGoal();
    evidence.adjust(KEY, 'glicolise', 'building');
    evidence.adjust(KEY, 'glicolise', 'autonomous');
    expect(evidence.adjustments(KEY).get('glicolise')).toBe('autonomous');
    evidence.adjust(KEY, 'glicolise', null);
    expect(evidence.adjustments(KEY).size).toBe(0);
    evidence.adjust(OTHER, 'glicolise', 'new');
    expect(evidence.adjustments(OTHER).size).toBe(0);
  });

  it('keeps the diagnostic, and refuses a write when it moved since it was read', () => {
    const { evidence } = withGoal();
    expect(evidence.diagnostic(KEY)).toBeNull();
    expect(evidence.saveDiagnostic(KEY, DIAGNOSTIC)).toBe(true);
    const moved = { ...DIAGNOSTIC, index: 1 };
    expect(evidence.saveDiagnostic(KEY, moved, DIAGNOSTIC)).toBe(true);
    expect(evidence.saveDiagnostic(KEY, DIAGNOSTIC, DIAGNOSTIC)).toBe(false);
    expect(evidence.diagnostic(KEY)?.index).toBe(1);
    expect(evidence.saveDiagnostic(OTHER, DIAGNOSTIC)).toBe(false);
  });

  it('a failed diagnostic write leaves nothing half done', () => {
    const { evidence } = withGoal();
    const broken = {
      ...DIAGNOSTIC,
      results: { x: { right: 1n, wrong: 0, last: true } },
    };
    expect(() => evidence.saveDiagnostic(KEY, broken as never, null)).toThrow();
    expect(evidence.diagnostic(KEY)).toBeNull();
  });
});
