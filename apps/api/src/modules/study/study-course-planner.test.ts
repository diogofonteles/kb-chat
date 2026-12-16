import { describe, expect, it } from 'vitest';
import {
  chooseGoal,
  courseWeek,
  type CourseGoal,
  type CourseInput,
} from './study-course-planner.js';

// Wednesday 16 Dec 2026, 10:00 in Recife.
const NOW = '2026-12-16T13:00:00.000Z';
const DAY_MS = 24 * 60 * 60 * 1000;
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

  it('R3: over many random grids, a deadline shown as covered is met by following the plan', () => {
    let seed = 7;
    const random = () =>
      (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = (n: number) => Math.floor(random() * n);
    const start = Date.parse(NOW);
    const results = Array.from({ length: 200 }, () => {
      const days = [0, 1, 2, 3, 4, 5, 6].filter(() => random() < 0.6);
      const block = {
        days: days.length ? days : [1],
        minutes: 10 + pick(80),
        device: 'desktop' as const,
      };
      const goals = Array.from({ length: 1 + pick(4) }, (_, n) =>
        goal(`g${n}`, {
          weight: 1 + pick(3),
          left: 1 + pick(60),
          lesson: 5 + pick(20),
          deadlines: Array.from({ length: pick(3) }, () => ({
            kind: random() < 0.5 ? ('exam' as const) : ('delivery' as const),
            date: new Date(start + pick(40) * DAY_MS)
              .toISOString()
              .slice(0, 10),
            title: '',
          })),
        }),
      );
      return followPlan(goals, block);
    });
    expect(results.reduce((sum, one) => sum + one.checked, 0)).toBeGreaterThan(
      50,
    );
    expect(results.flatMap((one) => one.broken)).toEqual([]);
  }, 60_000);

  it("R3-01: when a goal's first deadline does not fit, its later one says what is missing", () => {
    const week = courseWeek(
      input(
        [
          goal('g1', {
            weight: 4,
            left: 45,
            lesson: 22,
            deadlines: [
              { kind: 'exam', date: '2026-12-29', title: '' },
              { kind: 'exam', date: '2027-01-14', title: '' },
            ],
          }),
        ],
        { blocks: [{ days: [4, 6], minutes: 26, device: 'desktop' }] },
      ),
    );
    expect(week.goals[0]?.deadlines.map((one) => one.covered)).toEqual([
      false,
      false,
    ]);
  });
});

interface Block {
  days: number[];
  minutes: number;
  device: 'desktop';
}

/**
 * Follows "Estudar agora" for 45 days from NOW, a lesson at a time inside the block, and
 * says which deadlines the first week showed as covered still had lessons left on their day.
 */
function followPlan(
  start: CourseGoal[],
  block: Block,
): { checked: number; broken: string[] } {
  let goals = start;
  const claimed = courseWeek(input(goals, { blocks: [block] })).goals.flatMap(
    (one) =>
      one.deadlines
        .filter((deadline) => deadline.covered)
        .map((deadline) => ({ key: one.key, date: deadline.date })),
  );
  const out = { checked: 0, broken: [] as string[] };
  const carry = new Map<string, number>();
  for (let day = 0; day < 45; day += 1) {
    const at = new Date(Date.parse(NOW) + day * DAY_MS);
    const today = claimed.filter(
      (one) => one.date === at.toISOString().slice(0, 10),
    );
    out.checked += today.length;
    out.broken.push(
      ...today
        .filter((one) => (goals.find((g) => g.key === one.key)?.left ?? 0) > 0)
        .map((one) => `${one.key}:${one.date}`),
    );
    const minutes = block.days.includes(at.getUTCDay()) ? block.minutes : 0;
    goals = studyDay(goals, { at: at.toISOString(), minutes, block, carry });
  }
  return out;
}

/** One day of following the plan: each lesson goes to the goal chosen for now. */
function studyDay(
  goals: CourseGoal[],
  day: {
    at: string;
    minutes: number;
    block: Block;
    carry: Map<string, number>;
  },
): CourseGoal[] {
  let left = day.minutes;
  let now = goals;
  while (left > 0) {
    const chosen = chooseGoal(input(now, { blocks: [day.block], now: day.at }));
    if (!chosen) break;
    const spent = Math.min(left, chosen.lesson);
    left -= spent;
    const total = (day.carry.get(chosen.key) ?? 0) + spent;
    const lessons = Math.floor(total / chosen.lesson);
    day.carry.set(chosen.key, total - lessons * chosen.lesson);
    now = now.map((g) =>
      g.key === chosen.key ? { ...g, left: Math.max(0, g.left - lessons) } : g,
    );
  }
  return now;
}
