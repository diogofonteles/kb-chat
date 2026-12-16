import type {
  StudyBlock,
  StudyDeadline,
  StudyCoursePlan,
} from '@kb-chat/contracts';
import { startOfAppDay } from '../../app-calendar.js';
import { DAY, minutesBetween, mondayOf } from './study-planner.js';

/**
 * KBC-207, the plan across goals, by rules (NFR-1, no AI): which goal now (E6), each goal's
 * share of the week by its weight (BR-4) and whether each deadline is covered.
 */

/** One discipline of the grid as the plan sees it. */
export interface CourseGoal {
  readonly key: string;
  readonly name: string;
  readonly topic: string | null;
  readonly weight: number;
  readonly access: 'ok' | 'removed' | null;
  /** Subjects of its collection not studied yet. */
  readonly left: number;
  /** Review cards due in its collection. */
  readonly due: number;
  /** Minutes of a full lesson for this person (KBC-206 estimate). */
  readonly lesson: number;
  readonly deadlines: readonly StudyDeadline[];
}

export interface CourseInput {
  readonly now: string;
  readonly blocks: readonly StudyBlock[];
  readonly goals: readonly CourseGoal[];
}

/** An exam this close puts its goal ahead of the weights (as KBC-206's EXAM_CLOSE_DAYS). */
export const COURSE_URGENT_DAYS = 7;
/** A goal with no deadline counts as this far away. */
const NO_DEADLINE_DAYS = 365;

type GoalPlan = StudyCoursePlan['goals'][number];

const dayOf = (date: string): number =>
  startOfAppDay(new Date(`${date}T12:00:00.000Z`)).getTime();

const todayOf = (now: string): number => startOfAppDay(new Date(now)).getTime();

/** A goal the plan can give time to: a collection the person sees, with something to do. */
const active = (goal: CourseGoal): boolean =>
  goal.topic !== null && goal.access === 'ok' && goal.left + goal.due > 0;

/** Its deadlines from today on, nearest first. */
function ahead(goal: CourseGoal, today: number): StudyDeadline[] {
  return goal.deadlines
    .filter((one) => dayOf(one.date) >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * E6: the goal for now. When the deadlines have no time to spare (the least slack of the
 * date-order reservation fits in today's blocks), the goal of the nearest deadline still owed
 * goes first: following that every day is what makes "coberta" true (AC-4). Otherwise an exam
 * within 7 days first, else the least time per weight. `fits`: has an activity now (R1-06).
 */
export function chooseGoal(
  input: CourseInput,
  fits: (goal: CourseGoal) => boolean = () => true,
): CourseGoal | null {
  const today = todayOf(input.now);
  const open = (goal: CourseGoal) => active(goal) && fits(goal);
  const plan = reserve(input, today);
  if (plan.slack <= minutesBetween(input.blocks, today, today + DAY)) {
    const owed = plan.owed.find(open);
    if (owed) return owed;
  }
  return input.goals.filter(open).sort(byUrgency(today))[0] ?? null;
}

function byUrgency(today: number) {
  const days = (goal: CourseGoal) => {
    const next = ahead(goal, today)[0];
    return next
      ? Math.round((dayOf(next.date) - today) / DAY)
      : NO_DEADLINE_DAYS;
  };
  const exam = (goal: CourseGoal) =>
    ahead(goal, today).some(
      (one) =>
        one.kind === 'exam' &&
        dayOf(one.date) - today <= COURSE_URGENT_DAYS * DAY,
    );
  return (a: CourseGoal, b: CourseGoal) =>
    Number(exam(b)) - Number(exam(a)) ||
    (exam(a) && exam(b) ? days(a) - days(b) : 0) ||
    days(a) / a.weight - days(b) / b.weight ||
    b.weight - a.weight ||
    a.name.localeCompare(b.name, 'pt-BR');
}

/**
 * BR-4: this week's minutes and each deadline's coverage. What the deadlines need from this
 * week (what is left of it beyond their slack) goes to their goals in date order; the rest is
 * split by weight, so the week shown is the one that covers what it says is covered.
 */
export function courseWeek(input: CourseInput): {
  available: number;
  goals: GoalPlan[];
} {
  const today = todayOf(input.now);
  const monday = mondayOf(input.now);
  const available = minutesBetween(input.blocks, monday, monday + 7 * DAY);
  const plan = reserve(input, today);
  const minutesOf = weekShare(input, plan, {
    available,
    left: minutesBetween(input.blocks, today, monday + 7 * DAY),
  });
  return {
    available,
    goals: input.goals.map((goal) => ({
      key: goal.key,
      name: goal.name,
      topic: goal.topic,
      weight: goal.weight,
      access: goal.access,
      minutes: minutesOf(goal),
      deadlines: ahead(goal, today).map(
        (deadline) => plan.coverage.get(deadline) ?? unmeasured(deadline),
      ),
    })),
  };
}

type Covered = GoalPlan['deadlines'][number];

/** A deadline of a discipline with no collection the person sees: only its date. */
const unmeasured = (deadline: StudyDeadline): Covered => ({
  ...deadline,
  covered: null,
  missingMinutes: 0,
});

/** Every deadline of a goal the plan measures, by date, the heavier goal first on a day. */
function deadlinesInOrder(goals: readonly CourseGoal[], today: number) {
  return goals
    .filter((goal) => goal.topic !== null && goal.access === 'ok')
    .flatMap((goal) =>
      ahead(goal, today).map((deadline) => ({ goal, deadline })),
    )
    .sort(
      (a, b) =>
        a.deadline.date.localeCompare(b.deadline.date) ||
        b.goal.weight - a.goal.weight ||
        a.goal.name.localeCompare(b.goal.name, 'pt-BR'),
    );
}

interface Reservation {
  readonly coverage: Map<StudyDeadline, Covered>;
  /** Goals with a deadline still owed time, nearest deadline first. */
  readonly owed: CourseGoal[];
  /** What each owed goal needs, in the same order. */
  readonly needs: Map<CourseGoal, number>;
  /** The least time to spare before a deadline (negative: one is not covered). */
  readonly slack: number;
}

/**
 * BR-4, AC-4: the deadlines in date order (the heavier goal first on the same day) take the
 * blocks' minutes until their day; a goal's later deadlines need only what is still left.
 * What does not fit is said with how much is missing, never dropped.
 */
function reserve(input: CourseInput, today: number): Reservation {
  const coverage = new Map<StudyDeadline, Covered>();
  const needs = new Map<CourseGoal, number>();
  // What the reservation has given each goal so far: its next deadline needs only the rest.
  const given = new Map<CourseGoal, number>();
  let used = 0;
  let slack = Number.POSITIVE_INFINITY;
  for (const { goal, deadline } of deadlinesInOrder(input.goals, today)) {
    const until = minutesBetween(input.blocks, today, dayOf(deadline.date));
    const need = Math.max(0, goal.left * goal.lesson - (given.get(goal) ?? 0));
    const taken = Math.max(0, Math.min(need, until - used));
    slack = Math.min(slack, until - used - need);
    used += taken;
    given.set(goal, (given.get(goal) ?? 0) + taken);
    // A deadline today gets no time from the reservation, so it puts its goal in no one's way.
    if (need > 0 && !needs.has(goal) && dayOf(deadline.date) > today)
      needs.set(goal, need);
    const missing = Math.ceil(need - taken);
    coverage.set(deadline, {
      ...deadline,
      covered: missing === 0,
      missingMinutes: missing,
    });
  }
  return { coverage, owed: [...needs.keys()], needs, slack };
}

/** A goal's minutes this week: what its deadlines cannot spare, then its weight's share. */
function weekShare(
  input: CourseInput,
  plan: Reservation,
  week: { readonly available: number; readonly left: number },
): (goal: CourseGoal) => number {
  const forced = forcedThisWeek(plan, week.left);
  const free =
    week.available - [...forced.values()].reduce((sum, one) => sum + one, 0);
  const weights = input.goals
    .filter(active)
    .reduce((sum, goal) => sum + goal.weight, 0);
  return (goal) =>
    Math.round(
      (forced.get(goal) ?? 0) +
        (active(goal) && weights > 0 ? (free * goal.weight) / weights : 0),
    );
}

/** This week's minutes the deadlines cannot spare, given to their goals in date order. */
function forcedThisWeek(
  plan: Reservation,
  weekLeft: number,
): Map<CourseGoal, number> {
  let left = Math.min(weekLeft, Math.max(0, weekLeft - plan.slack));
  const out = new Map<CourseGoal, number>();
  for (const goal of plan.owed) {
    const given = Math.min(left, plan.needs.get(goal) ?? 0);
    if (given > 0) out.set(goal, given);
    left -= given;
  }
  return out;
}
