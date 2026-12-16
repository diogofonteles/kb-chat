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
const WEEK = {
  blocks: [{ days: [1, 2, 3, 4, 5], minutes: 30, device: 'phone' as const }],
  weights: { '2': 3 },
};

function withGoal() {
  const store = openStudyStore(':memory:');
  store.saveGoal(KEY, { answers: ANSWERS, card: ['a', 'b', 'c'] }, AT);
  return store;
}

describe('SqliteStudyPlan (KBC-206)', () => {
  it('keeps the week per person, and nothing without a goal', () => {
    const { plan } = withGoal();
    expect(plan.availability(KEY)).toBeNull();
    const first = '2026-12-14T12:00:00.000Z';
    expect(plan.saveAvailability(KEY, { availability: WEEK, at: first })).toBe(
      true,
    );
    const later = {
      availability: { ...WEEK, weights: {} },
      at: '2026-12-16T12:00:00.000Z',
    };
    expect(plan.saveAvailability(KEY, later)).toBe(true);
    // The week changes; when it was first saved does not (BR-5).
    expect(plan.availability(KEY)).toEqual({
      availability: { ...WEEK, weights: {} },
      since: first,
    });
    expect(
      plan.saveAvailability(OTHER, { availability: WEEK, at: first }),
    ).toBe(false);
    expect(plan.availability(OTHER)).toBeNull();
  });

  it('keeps timings in order, per person', () => {
    const { plan } = withGoal();
    plan.addTiming(KEY, { kind: 'lesson', minutes: 25, at: AT });
    plan.addTiming(KEY, { kind: 'cards', minutes: 0.5, at: AT });
    expect(plan.addTiming(OTHER, { kind: 'lesson', minutes: 1, at: AT })).toBe(
      false,
    );
    expect(plan.timings(KEY)).toEqual([
      { kind: 'lesson', minutes: 25, at: AT },
      { kind: 'cards', minutes: 0.5, at: AT },
    ]);
    expect(plan.timings(OTHER)).toEqual([]);
  });

  it('reads when each lesson was first closed', () => {
    const store = withGoal();
    store.closeLesson(KEY, 'glicolise', AT);
    store.closeLesson(KEY, 'glicolise', '2026-12-16T12:00:00.000Z');
    expect([...store.plan.closedAt(KEY)]).toEqual([['glicolise', AT]]);
    expect(store.plan.closedAt(OTHER).size).toBe(0);
  });
});
