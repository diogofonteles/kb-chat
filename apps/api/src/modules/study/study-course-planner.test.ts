import { describe, expect, it } from 'vitest';
import {
  chooseGoal,
  courseWeek,
  type CourseGoal,
  type CourseInput,
} from './study-course-planner.js';

// Wednesday 16 Dec 2026, 10:00 in Recife.
const NOW = '2026-12-16T13:00:00.000Z';
const WEEKDAYS = [
  { days: [1, 2, 3, 4, 5], minutes: 60, device: 'desktop' as const },
];

const goal = (key: string, over: Partial<CourseGoal> = {}): CourseGoal => ({
  key,
  name: key,
  topic: key,
  weight: 1,
  access: 'ok',
  left: 2,
  due: 0,
  lesson: 15,
  deadlines: [],
  ...over,
});

const input = (goals: CourseGoal[], over: Partial<CourseInput> = {}) => ({
  now: NOW,
  blocks: WEEKDAYS,
  goals,
  ...over,
});

describe('the plan across goals (KBC-207)', () => {
  it('AC-3: two exams in the same week and weights 2:1 split the week and both are covered', () => {
    const week = courseWeek(
      input([
        goal('bioquimica', {
          weight: 2,
          deadlines: [{ kind: 'exam', date: '2026-12-24', title: 'P1' }],
        }),
        goal('anatomia', {
          weight: 1,
          deadlines: [{ kind: 'exam', date: '2026-12-25', title: 'P1' }],
        }),
      ]),
    );
    // Mon to Fri, 60 min: 300 min this week, two thirds and one third.
    expect(week.available).toBe(300);
    expect(week.goals.map((one) => one.minutes)).toEqual([200, 100]);
    expect(week.goals.map((one) => one.deadlines[0]?.covered)).toEqual([
      true,
      true,
    ]);
  });

  it('AC-4: two exams on the same day with time for one say which is not covered and by how much', () => {
    const week = courseWeek(
      input([
        goal('anatomia', {
          left: 6,
          deadlines: [{ kind: 'exam', date: '2026-12-18', title: '' }],
        }),
        goal('bioquimica', {
          left: 6,
          deadlines: [{ kind: 'exam', date: '2026-12-18', title: '' }],
        }),
      ]),
    );
    // Wed and Thu before Friday's exams: 120 min; each needs 6 × 15 = 90. Equal weights: the
    // first by name is covered, the other is 60 short. Nothing is dropped from the list.
    const [anatomy, bio] = week.goals;
    expect(anatomy?.deadlines[0]).toMatchObject({
      covered: true,
      missingMinutes: 0,
    });
    expect(bio?.deadlines[0]).toMatchObject({
      covered: false,
      missingMinutes: 60,
    });
  });

  it('BR-4: on the same day the heavier goal is covered first; a goal covered early needs nothing at its later deadline', () => {
    const week = courseWeek(
      input([
        goal('anatomia', {
          left: 6,
          deadlines: [{ kind: 'exam', date: '2026-12-18', title: '' }],
        }),
        goal('bioquimica', {
          left: 6,
          weight: 3,
          deadlines: [
            { kind: 'exam', date: '2026-12-18', title: '' },
            { kind: 'delivery', date: '2026-12-30', title: '' },
          ],
        }),
      ]),
    );
    const [anatomy, bio] = week.goals;
    expect(bio?.deadlines.map((one) => one.covered)).toEqual([true, true]);
    expect(anatomy?.deadlines[0]).toMatchObject({ missingMinutes: 60 });
  });

  it('E6: an exam within 7 days goes first; otherwise the least time per weight', () => {
    const near = goal('anatomia', {
      weight: 1,
      deadlines: [{ kind: 'exam', date: '2026-12-21', title: '' }],
    });
    const heavy = goal('bioquimica', {
      weight: 3,
      deadlines: [{ kind: 'delivery', date: '2027-01-10', title: '' }],
    });
    expect(chooseGoal(input([heavy, near]))?.key).toBe('anatomia');
    const far = {
      ...near,
      deadlines: [{ kind: 'exam' as const, date: '2027-02-20', title: '' }],
    };
    // 25 days / 3 against 66 days / 1.
    expect(chooseGoal(input([far, heavy]))?.key).toBe('bioquimica');
  });

  it('BR-5, no collection, nothing to do: none of them is chosen or given time', () => {
    const goals = [
      goal('removida', { access: 'removed' }),
      goal('sem-acervo', {
        topic: null,
        access: null,
        deadlines: [{ kind: 'exam', date: '2026-12-20', title: '' }],
      }),
      goal('pronta', { left: 0, due: 0 }),
    ];
    expect(chooseGoal(input(goals))).toBeNull();
    const week = courseWeek(input(goals));
    expect(week.goals.map((one) => one.minutes)).toEqual([0, 0, 0]);
    expect(week.goals[1]?.deadlines[0]).toMatchObject({
      covered: null,
      missingMinutes: 0,
    });
  });

  it('a deadline already past is not listed; cards due keep a finished goal in the plan', () => {
    const week = courseWeek(
      input([
        goal('a', {
          left: 0,
          due: 5,
          deadlines: [{ kind: 'exam', date: '2026-12-01', title: '' }],
        }),
      ]),
    );
    expect(week.goals[0]?.deadlines).toEqual([]);
    expect(week.goals[0]?.minutes).toBe(300);
  });

  it('NFR-1: 12 goals and 40 deadlines in under 150 ms', () => {
    const goals = Array.from({ length: 12 }, (_, n) =>
      goal(`g${n}`, {
        weight: (n % 3) + 1,
        deadlines: Array.from({ length: n < 4 ? 4 : 3 }, (_, d) => ({
          kind: 'exam' as const,
          date: `2027-0${(d % 6) + 1}-1${n % 9}`,
          title: '',
        })),
      }),
    );
    expect(goals.flatMap((one) => one.deadlines)).toHaveLength(40);
    const started = performance.now();
    chooseGoal(input(goals));
    courseWeek(input(goals));
    expect(performance.now() - started).toBeLessThan(150);
  });

  it('R2-01: an exam shown as covered is covered by following the plan day by day', () => {
    // A: weight 1, 400 min, exam 30 Dec; B: weight 3, 600 min, exam 15 Jan.
    const goals = new Map([
      [
        'a',
        goal('a', {
          lesson: 20,
          left: 20,
          deadlines: [{ kind: 'exam', date: '2026-12-30', title: '' }],
        }),
      ],
      [
        'b',
        goal('b', {
          lesson: 20,
          left: 30,
          weight: 3,
          deadlines: [{ kind: 'exam', date: '2027-01-15', title: '' }],
        }),
      ],
    ]);
    const first = courseWeek(input([...goals.values()]));
    expect(first.goals.map((one) => one.deadlines[0]?.covered)).toEqual([
      true,
      true,
    ]);
    let toA = 0;
    for (let day = 16; day <= 29; day += 1) {
      const now = `2026-12-${String(day).padStart(2, '0')}T13:00:00.000Z`;
      const weekday = new Date(now).getUTCDay();
      if (weekday === 0 || weekday === 6) continue;
      const chosen = chooseGoal(input([...goals.values()], { now }));
      if (!chosen) break;
      // One day's block (60 min) is three lessons of 20.
      goals.set(chosen.key, { ...chosen, left: Math.max(0, chosen.left - 3) });
      if (chosen.key === 'a') toA += 60;
    }
    expect(toA).toBeGreaterThanOrEqual(400);
    // While there is time to spare, the heavier goal is studied first.
    expect(
      chooseGoal(
        input([
          goal('a', {
            lesson: 20,
            left: 20,
            deadlines: [{ kind: 'exam', date: '2026-12-30', title: '' }],
          }),
          goal('b', {
            lesson: 20,
            left: 30,
            weight: 3,
            deadlines: [{ kind: 'exam', date: '2027-01-15', title: '' }],
          }),
        ]),
      )?.key,
    ).toBe('b');
  });

  it('R2-01: the week gives first what the deadlines cannot spare', () => {
    const week = courseWeek(
      input([
        goal('a', {
          lesson: 20,
          left: 9,
          deadlines: [{ kind: 'exam', date: '2026-12-21', title: '' }],
        }),
        goal('b', { weight: 3, left: 10 }),
      ]),
    );
    // Wed to Fri before Monday's exam: 180 min, all owed to A; B shares only what is left.
    expect(week.goals.map((one) => one.minutes)).toEqual([180 + 30, 90]);
  });

  it('R1-06: a goal with nothing that fits now is never chosen', () => {
    const near = goal('anatomia', {
      deadlines: [{ kind: 'exam', date: '2026-12-18', title: '' }],
    });
    const other = goal('bioquimica');
    expect(
      chooseGoal(input([near, other]), (one) => one.key !== 'anatomia')?.key,
    ).toBe('bioquimica');
    expect(chooseGoal(input([near, other]), () => false)).toBeNull();
  });
});
