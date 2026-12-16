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

/** E6: the goal for now: an exam within 7 days first, else the least time per weight. */
export function chooseGoal(input: CourseInput): CourseGoal | null {
  const today = todayOf(input.now);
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
  const ranked = input.goals
    .filter(active)
    .sort(
      (a, b) =>
        Number(exam(b)) - Number(exam(a)) ||
        (exam(a) && exam(b) ? days(a) - days(b) : 0) ||
        days(a) / a.weight - days(b) / b.weight ||
        b.weight - a.weight ||
        a.name.localeCompare(b.name, 'pt-BR'),
    );
  return ranked[0] ?? null;
}

/** BR-4: this week's minutes, each goal's share by weight and its deadlines' coverage. */
export function courseWeek(input: CourseInput): {
  available: number;
  goals: GoalPlan[];
} {
  const today = todayOf(input.now);
  const monday = mondayOf(input.now);
  const available = minutesBetween(input.blocks, monday, monday + 7 * DAY);
  const weights = input.goals
    .filter(active)
    .reduce((sum, goal) => sum + goal.weight, 0);
  return {
    available,
    goals: input.goals.map((goal) => {
      const share = active(goal) && weights > 0 ? goal.weight / weights : 0;
      return goalPlan(goal, { blocks: input.blocks, today, share, available });
    }),
  };
}

function goalPlan(
  goal: CourseGoal,
  at: Share & { readonly available: number },
): GoalPlan {
  return {
    key: goal.key,
    name: goal.name,
    topic: goal.topic,
    weight: goal.weight,
    access: goal.access,
    minutes: Math.round(at.available * at.share),
    deadlines: ahead(goal, at.today).map((one) => coverageOf(one, goal, at)),
  };
}

interface Share {
  readonly blocks: readonly StudyBlock[];
  readonly today: number;
  readonly share: number;
}

/** A deadline is covered when the goal's share of the blocks until it holds what is left. */
function coverageOf(
  deadline: StudyDeadline,
  goal: CourseGoal,
  at: Share,
): GoalPlan['deadlines'][number] {
  if (goal.topic === null || goal.access !== 'ok')
    return { ...deadline, covered: null, missingMinutes: 0 };
  const until = minutesBetween(at.blocks, at.today, dayOf(deadline.date));
  const need = goal.left * goal.lesson;
  const missing = Math.max(0, Math.ceil(need - until * at.share));
  return { ...deadline, covered: missing === 0, missingMinutes: missing };
}
