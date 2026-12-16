import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ESTIMATES,
  estimatesOf,
  kindFor,
  nextPlanned,
  weekOf,
  type PlanInput,
  type PlanSubject,
} from './study-planner.js';

// Wednesday 16 Dec 2026, 10:00 in Recife.
const NOW = '2026-12-16T13:00:00.000Z';

const subject = (
  node: string,
  over: Partial<PlanSubject> = {},
): PlanSubject => ({
  node,
  name: node[0]?.toUpperCase() + node.slice(1),
  goals: [1],
  unlocked: true,
  done: false,
  ...over,
});

const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  now: NOW,
  minutes: 15,
  device: 'desktop',
  due: 0,
  subjects: [subject('glicolise'), subject('krebs')],
  examDate: null,
  weights: {},
  estimates: DEFAULT_ESTIMATES,
  ...over,
});

describe('the plan by time and device (KBC-206)', () => {
  it('AC-1: 10 min on the phone with 12 cards due is the review, with its time', () => {
    expect(
      nextPlanned(input({ minutes: 10, device: 'phone', due: 12 })),
    ).toEqual({
      kind: 'cards',
      node: null,
      name: null,
      minutes: 6,
      reason: 'reviews_due',
      cards: 12,
    });
  });

  it('BR-3: due cards beyond the time are cut to what fits', () => {
    expect(nextPlanned(input({ minutes: 5, due: 40 }))).toMatchObject({
      kind: 'cards',
      cards: 10,
      minutes: 5,
    });
  });

  it('AC-2: 60 min on the computer, no reviews, an exam in 5 days: a full lesson of the exam’s next subject', () => {
    const plan = nextPlanned(
      input({
        minutes: 60,
        examDate: '2026-12-21',
        weights: { '2': 3 },
        subjects: [
          subject('glicolise', { done: true }),
          subject('krebs'),
          subject('lipidios', { goals: [2] }),
        ],
      }),
    );
    expect(plan).toMatchObject({
      kind: 'lesson',
      node: 'krebs',
      reason: 'exam_close',
      minutes: 15,
    });
  });

  it('BR-3: without an exam close, the heaviest goal line goes first', () => {
    expect(
      nextPlanned(
        input({
          minutes: 60,
          examDate: '2027-03-01',
          weights: { '2': 3 },
          subjects: [subject('krebs'), subject('lipidios', { goals: [2] })],
        }),
      ),
    ).toMatchObject({ node: 'lipidios', reason: 'goal_weight' });
    expect(nextPlanned(input({ minutes: 60 }))).toMatchObject({
      node: 'glicolise',
      reason: 'next_on_path',
    });
  });

  it('BR-4: the block sets the format', () => {
    expect(kindFor(10, 'desktop', DEFAULT_ESTIMATES)).toBe('quick');
    expect(kindFor(15, 'desktop', DEFAULT_ESTIMATES)).toBe('short_lesson');
    expect(kindFor(30, 'desktop', DEFAULT_ESTIMATES)).toBe('lesson');
    expect(kindFor(Number.POSITIVE_INFINITY, 'phone', DEFAULT_ESTIMATES)).toBe(
      'lesson',
    );
  });

  it('AC-5: 5 min on the phone never offers a long open answer', () => {
    for (const minutes of [5, 10, 15]) {
      const plan = nextPlanned(input({ minutes, device: 'phone' }));
      expect(['exercise', 'case', 'lesson', 'interleaved']).not.toContain(
        plan?.kind,
      );
    }
    // A short lesson that no longer fits 15 min on the phone falls to a quick question.
    expect(
      kindFor(15, 'phone', { ...DEFAULT_ESTIMATES, short_lesson: 20 }),
    ).toBe('quick');
  });

  it('nothing left and nothing due: no activity', () => {
    expect(
      nextPlanned(input({ subjects: [subject('glicolise', { done: true })] })),
    ).toBeNull();
    expect(
      nextPlanned(input({ subjects: [subject('krebs', { unlocked: false })] })),
    ).toBeNull();
  });

  it('AC-4: ten lessons of 25 min against 15 estimated raise the estimate, and a 15 min block takes a shorter format', () => {
    const timings = Array.from({ length: 10 }, () => ({
      kind: 'lesson' as const,
      minutes: 25,
    }));
    const estimates = estimatesOf(timings);
    expect(estimates.lesson).toBe(25);
    expect(estimates.quick).toBe(DEFAULT_ESTIMATES.quick);
    expect(kindFor(30, 'desktop', DEFAULT_ESTIMATES)).toBe('lesson');
    expect(kindFor(20, 'desktop', estimates)).toBe('short_lesson');
    expect(nextPlanned(input({ minutes: 60, estimates }))?.minutes).toBe(25);
  });

  it('BR-6: two measurements are not yet enough; the last ten count', () => {
    expect(
      estimatesOf([
        { kind: 'lesson', minutes: 40 },
        { kind: 'lesson', minutes: 40 },
      ]).lesson,
    ).toBe(DEFAULT_ESTIMATES.lesson);
    const old = Array.from({ length: 10 }, () => ({
      kind: 'exercise' as const,
      minutes: 30,
    }));
    const recent = Array.from({ length: 10 }, () => ({
      kind: 'exercise' as const,
      minutes: 6,
    }));
    expect(estimatesOf([...old, ...recent]).exercise).toBe(6);
  });
});

describe('the week replanned (KBC-206 FR-3)', () => {
  // Mon to Fri 30 min on the phone; Saturday 2 h on the computer: 270 min a week.
  /** The week was saved long before every case below, unless one says otherwise. */
  const SINCE = '2026-11-01T12:00:00.000Z';
  const blocks = [
    { days: [1, 2, 3, 4, 5], minutes: 30, device: 'phone' as const },
    { days: [6], minutes: 120, device: 'desktop' as const },
  ];
  const path = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((node) =>
    subject(node),
  );

  it('AC-3: a week without study lists what was postponed and cut and whether the exam is covered', () => {
    // Monday 21 Dec, the week before had nothing done; the exam on Friday 25.
    const week = weekOf({
      now: '2026-12-21T13:00:00.000Z',
      blocks,
      subjects: path,
      closedAt: new Map(),
      examDate: '2026-12-25',
      estimates: { ...DEFAULT_ESTIMATES, lesson: 30 },
      since: SINCE,
    });
    expect(week.available).toBe(270);
    // 270 / 30: nine subjects planned this week, none done.
    expect(week.planned).toHaveLength(9);
    expect(week.done).toEqual([]);
    // Mon to Thu before the exam: 4 × 30 min = 4 lessons fit; the rest of the plan is cut.
    expect(week.postponed).toEqual(['A', 'B', 'C', 'D']);
    expect(week.cut).toEqual(['E', 'F', 'G', 'H', 'I']);
    expect(week.examCovered).toBe(false);
    expect(week.examDate).toBe('2026-12-25');
  });

  it('BR-5: what was done this week counts, and without an exam nothing is cut', () => {
    const week = weekOf({
      now: '2026-12-16T13:00:00.000Z',
      blocks,
      subjects: path.slice(0, 3),
      closedAt: new Map([
        ['a', '2026-12-08T13:00:00.000Z'],
        ['b', '2026-12-15T13:00:00.000Z'],
      ]),
      examDate: null,
      estimates: DEFAULT_ESTIMATES,
      since: SINCE,
    });
    expect(week.planned).toEqual(['B', 'C']);
    expect(week.done).toEqual(['B']);
    expect(week.postponed).toEqual(['C']);
    expect(week.cut).toEqual([]);
    expect(week.examCovered).toBeNull();
  });

  it('an exam far enough away is covered', () => {
    const week = weekOf({
      now: '2026-12-16T13:00:00.000Z',
      blocks,
      subjects: path.slice(0, 3),
      closedAt: new Map(),
      examDate: '2027-01-20',
      estimates: DEFAULT_ESTIMATES,
      since: SINCE,
    });
    expect(week.examCovered).toBe(true);
    expect(week.cut).toEqual([]);
  });

  it('BR-5: a week saved today owes nothing yet: nothing is postponed or cut', () => {
    const week = weekOf({
      now: '2026-12-16T13:00:00.000Z',
      blocks,
      subjects: path,
      closedAt: new Map(),
      examDate: '2026-12-21',
      estimates: DEFAULT_ESTIMATES,
      since: '2026-12-16T12:00:00.000Z',
    });
    expect(week.planned.length).toBeGreaterThan(0);
    expect(week.postponed).toEqual([]);
    expect(week.cut).toEqual([]);
    const none = weekOf({
      now: '2026-12-16T13:00:00.000Z',
      blocks,
      subjects: path,
      closedAt: new Map(),
      examDate: null,
      estimates: DEFAULT_ESTIMATES,
      since: null,
    });
    expect(none.postponed).toEqual([]);
  });

  it('BR-5: the days behind since the save are owed, not the whole week', () => {
    // Saved on Sunday 13; Monday 14 and Tuesday 15 passed with nothing done (2 × 30 min).
    const week = weekOf({
      now: '2026-12-16T13:00:00.000Z',
      blocks,
      subjects: path,
      closedAt: new Map(),
      examDate: null,
      estimates: { ...DEFAULT_ESTIMATES, lesson: 30 },
      since: '2026-12-13T15:00:00.000Z',
    });
    expect(week.postponed).toEqual(['A', 'B']);
  });

  it('BR-5: a subject known without a lesson is not planned, owed or left for the exam', () => {
    const known = path.map((one, n) => (n < 2 ? { ...one, done: true } : one));
    const week = weekOf({
      now: '2026-12-21T13:00:00.000Z',
      blocks,
      subjects: known,
      closedAt: new Map(),
      examDate: '2026-12-25',
      estimates: { ...DEFAULT_ESTIMATES, lesson: 30 },
      since: SINCE,
    });
    expect(week.planned).not.toContain('A');
    expect(week.planned).not.toContain('B');
    expect(week.postponed).toEqual(['C', 'D', 'E', 'F']);
    expect(week.cut).toEqual(['G', 'H', 'I', 'J']);
  });

  it('NFR: plans 300 subjects and 2,000 timings in under 100 ms', () => {
    const many = Array.from({ length: 300 }, (_, n) =>
      subject(`s${n}`, { goals: [(n % 5) + 1] }),
    );
    const timings = Array.from({ length: 2000 }, (_, n) => ({
      kind: (['lesson', 'exercise', 'quick'] as const)[n % 3] ?? 'lesson',
      minutes: 5 + (n % 20),
    }));
    const started = performance.now();
    const estimates = estimatesOf(timings);
    nextPlanned(input({ minutes: 60, subjects: many, estimates }));
    weekOf({
      now: NOW,
      blocks,
      subjects: many,
      closedAt: new Map(),
      examDate: '2027-06-30',
      estimates,
      since: SINCE,
    });
    expect(performance.now() - started).toBeLessThan(100);
  });
});
