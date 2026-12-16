import type {
  StudyBlock,
  StudyDevice,
  StudyEstimates,
  StudyPlanKind,
  StudyPlanned,
  StudyPlanReason,
  StudyWeek,
} from '@kb-chat/contracts';
import { startOfAppDay } from '../../app-calendar.js';

/**
 * KBC-206: the plan by time and device, a pure function of what it is given (no AI, no
 * clock of its own). BR-3 orders what comes first, BR-4 fits the format to the block,
 * BR-5 replans a week gone astray, BR-6 learns how long each kind takes the person.
 */

/** BR-6: what each kind takes before the person's own history says otherwise (minutes). */
export const DEFAULT_ESTIMATES: Readonly<Record<StudyPlanKind, number>> = {
  cards: 0.5,
  quick: 3,
  short_lesson: 12,
  exercise: 8,
  lesson: 15,
  interleaved: 20,
  case: 15,
};

/** BR-6: the person's history takes over from three measurements on; the last ten count. */
export const OWN_FROM = 3;
const RECENT = 10;

export interface Timing {
  readonly kind: StudyPlanKind;
  readonly minutes: number;
}

/** BR-6: per kind, the mean of the last measurements once there are enough, else the default. */
export function estimatesOf(timings: readonly Timing[]): StudyEstimates {
  const out: Record<string, number> = { ...DEFAULT_ESTIMATES };
  for (const kind of Object.keys(DEFAULT_ESTIMATES) as StudyPlanKind[]) {
    const own = timings.filter((one) => one.kind === kind).slice(-RECENT);
    if (own.length >= OWN_FROM)
      out[kind] = round(
        own.reduce((sum, one) => sum + one.minutes, 0) / own.length,
      );
  }
  return out as StudyEstimates;
}

const round = (n: number): number => Math.round(n * 10) / 10;

export interface PlanSubject {
  readonly node: string;
  readonly name: string;
  readonly goals: readonly number[];
  readonly unlocked: boolean;
  readonly done: boolean;
}

export interface PlanInput {
  readonly now: string;
  /** The time chosen now; `null` is "livre". */
  readonly minutes: number | null;
  readonly device: StudyDevice;
  readonly due: number;
  /** The path in order (or, without one, the subjects in the map's order). */
  readonly subjects: readonly PlanSubject[];
  readonly examDate: string | null;
  readonly weights: Readonly<Record<string, number>>;
  readonly estimates: StudyEstimates;
}

/** BR-3: an exam this close puts its subjects first. */
export const EXAM_CLOSE_DAYS = 7;

/** FR-2: the one activity for now, or `null` when nothing is left and nothing is due. */
export function nextPlanned(input: PlanInput): StudyPlanned | null {
  const budget = input.minutes ?? Number.POSITIVE_INFINITY;
  if (input.due > 0) return cardsFor(input, budget);
  const chosen = subjectFor(input);
  if (!chosen) return null;
  const kind = kindFor(budget, input.device, input.estimates);
  return {
    kind,
    node: chosen.subject.node,
    name: chosen.subject.name,
    minutes: Math.ceil(input.estimates[kind] ?? DEFAULT_ESTIMATES[kind]),
    reason: chosen.reason,
    cards: null,
  };
}

/** BR-3, AC-1: due reviews first, as many as fit. */
function cardsFor(input: PlanInput, budget: number): StudyPlanned {
  const each = input.estimates.cards ?? DEFAULT_ESTIMATES.cards;
  const fit = Math.max(1, Math.min(input.due, Math.floor(budget / each)));
  return {
    kind: 'cards',
    node: null,
    name: null,
    minutes: Math.max(1, Math.ceil(fit * each)),
    reason: 'reviews_due',
    cards: fit,
  };
}

/** BR-3: with an exam close, the path's next; else the next of the heaviest goal line. */
function subjectFor(
  input: PlanInput,
): { subject: PlanSubject; reason: StudyPlanReason } | null {
  const open = input.subjects.filter((one) => one.unlocked && !one.done);
  const first = open[0];
  if (!first) return null;
  if (examClose(input.examDate, input.now))
    return { subject: first, reason: 'exam_close' };
  const weightOf = (one: PlanSubject) =>
    Math.max(1, ...one.goals.map((line) => input.weights[String(line)] ?? 1));
  const heaviest = open.reduce(
    (best, one) => (weightOf(one) > weightOf(best) ? one : best),
    first,
  );
  return heaviest === first
    ? { subject: first, reason: 'next_on_path' }
    : { subject: heaviest, reason: 'goal_weight' };
}

/** Days from today (the app's calendar) to the exam's day; `null` without one. */
export function daysToExam(
  examDate: string | null,
  now: string,
): number | null {
  if (!examDate || !/^\d{4}-\d{2}-\d{2}$/u.test(examDate)) return null;
  const today = startOfAppDay(new Date(now));
  const exam = startOfAppDay(new Date(`${examDate}T12:00:00.000Z`));
  return Math.round((exam.getTime() - today.getTime()) / DAY);
}

/** America/Recife has no daylight saving time: the app's days are always 24 h long. */
export const DAY = 24 * 60 * 60 * 1000;

function examClose(examDate: string | null, now: string): boolean {
  const days = daysToExam(examDate, now);
  return days !== null && days >= 0 && days <= EXAM_CLOSE_DAYS;
}

/** The formats each block allows, longest first (BR-4). */
const LONG: readonly StudyPlanKind[] = ['lesson', 'short_lesson', 'quick'];
const MIDDLE: readonly StudyPlanKind[] = ['short_lesson', 'exercise', 'quick'];
const SHORT: readonly StudyPlanKind[] = ['quick'];
/** BR-4: on a phone in a short block, nothing that asks for a long typed answer. */
const NO_TYPING = new Set<StudyPlanKind>(['exercise', 'case']);
const PHONE_SHORT = 15;

/**
 * BR-4: up to 10 min a quick question; 10 to 30 a short lesson or an exercise; 30 or more a
 * full lesson. The first format that fits the person's own estimate (BR-6) is the one.
 */
export function kindFor(
  budget: number,
  device: StudyDevice,
  estimates: StudyEstimates,
): StudyPlanKind {
  const allowed = budget <= 10 ? SHORT : budget < 30 ? MIDDLE : LONG;
  const typing = device === 'phone' && budget <= PHONE_SHORT;
  const fits = allowed.filter(
    (kind) =>
      !(typing && NO_TYPING.has(kind)) &&
      (estimates[kind] ?? DEFAULT_ESTIMATES[kind]) <= budget,
  );
  return fits[0] ?? 'quick';
}

export interface WeekInput {
  readonly now: string;
  readonly blocks: readonly StudyBlock[];
  readonly subjects: readonly PlanSubject[];
  /** When each subject's lesson was first closed. */
  readonly closedAt: ReadonlyMap<string, string>;
  readonly examDate: string | null;
  readonly estimates: StudyEstimates;
  /** When the week's blocks were first saved: no time before it was ever planned. */
  readonly since: string | null;
}

/**
 * FR-3, BR-5: this week (Monday to Sunday, the app's calendar). Planned: the subjects not
 * studied before Monday that the week's blocks held, in the path's order. What the days already
 * behind asked for and was not done is postponed while it still fits before the exam, cut once
 * it does not; nothing piles up as a debt. Covered: what is left fits the blocks until the exam.
 */
export function weekOf(whole: WeekInput): StudyWeek {
  const input = withoutKnown(whole);
  const monday = mondayOf(input.now);
  const nextMonday = monday + 7 * DAY;
  const lesson = input.estimates.lesson ?? DEFAULT_ESTIMATES.lesson;
  const available = minutesBetween(input.blocks, monday, nextMonday);
  const before = (node: string) => {
    const at = input.closedAt.get(node);
    return at !== undefined && Date.parse(at) < monday;
  };
  const open = input.subjects.filter((one) => !before(one.node));
  const planned = open.slice(0, Math.floor(available / lesson));
  const doneNow = (node: string) => input.closedAt.has(node);
  const missed = owedBy(input, { monday, lesson }).filter(
    (one) => !doneNow(one.node),
  );
  const left = input.subjects.filter((one) => !doneNow(one.node));
  const until = untilExam(input);
  const { postponed, cut } = splitMissed(missed, left, { until, lesson });
  return {
    available,
    planned: planned.map((one) => one.name),
    done: doneSince(input, monday),
    postponed,
    cut,
    examCovered: until === null ? null : left.length * lesson <= until,
    examDate: until === null ? null : input.examDate,
  };
}

/**
 * BR-5: what the blocks already behind asked for, from last Monday (or the day after the week
 * was first saved, if later) to today: the first subjects, in the path's order, that were still
 * open when that time began. A week just saved owes nothing.
 */
function owedBy(
  input: WeekInput,
  at: { readonly monday: number; readonly lesson: number },
): readonly PlanSubject[] {
  if (input.since === null) return [];
  const today = startOfAppDay(new Date(input.now)).getTime();
  // The day after the save: the day the week was set up is never owed.
  const saved = startOfAppDay(new Date(input.since)).getTime() + DAY;
  const from = Math.max(at.monday - 7 * DAY, saved);
  if (from >= today) return [];
  const owed = Math.floor(
    minutesBetween(input.blocks, from, today) / at.lesson,
  );
  return input.subjects
    .filter((one) => {
      const closed = input.closedAt.get(one.node);
      return closed === undefined || Date.parse(closed) >= from;
    })
    .slice(0, owed);
}

/**
 * A subject known without a lesson (the path's "já sei", a diagnostic or the tutor, KBC-205)
 * is not studied this week, owed or left for the exam.
 */
function withoutKnown(input: WeekInput): WeekInput {
  return {
    ...input,
    subjects: input.subjects.filter(
      (one) => !one.done || input.closedAt.has(one.node),
    ),
  };
}

/** The subjects whose lesson was closed since Monday. */
function doneSince(input: WeekInput, monday: number): string[] {
  return input.subjects
    .filter((one) => {
      const at = input.closedAt.get(one.node);
      return at !== undefined && Date.parse(at) >= monday;
    })
    .map((one) => one.name);
}

/** BR-5: in the path's order, what still fits before the exam is postponed, the rest cut. */
function splitMissed(
  missed: readonly PlanSubject[],
  left: readonly PlanSubject[],
  at: { readonly until: number | null; readonly lesson: number },
): { postponed: string[]; cut: string[] } {
  if (at.until === null)
    return { postponed: missed.map((one) => one.name), cut: [] };
  const fits = Math.floor(at.until / at.lesson);
  const kept = new Set(left.slice(0, fits).map((one) => one.node));
  return {
    postponed: missed
      .filter((one) => kept.has(one.node))
      .map((one) => one.name),
    cut: missed.filter((one) => !kept.has(one.node)).map((one) => one.name),
  };
}

/** The blocks' minutes from today to the exam's day (the exam's day not counted); `null` without one. */
function untilExam(input: WeekInput): number | null {
  const days = daysToExam(input.examDate, input.now);
  if (days === null) return null;
  const today = startOfAppDay(new Date(input.now)).getTime();
  return minutesBetween(input.blocks, today, today + Math.max(0, days) * DAY);
}

/** The blocks' minutes on each day in [from, to) (instants at the app's midnights). */
export function minutesBetween(
  blocks: readonly StudyBlock[],
  from: number,
  to: number,
): number {
  let total = 0;
  for (let day = from; day < to; day += DAY) total += minutesOn(blocks, day);
  return total;
}

function minutesOn(blocks: readonly StudyBlock[], midnight: number): number {
  const weekday = weekdayOf(midnight);
  return blocks
    .filter((block) => block.days.includes(weekday))
    .reduce((sum, block) => sum + block.minutes, 0);
}

/**
 * The weekday (0 = Sunday) of an app-calendar day: at its local noon the UTC date is the same
 * day for any zone within twelve hours of UTC.
 */
const weekdayOf = (midnight: number): number =>
  new Date(midnight + 12 * 60 * 60 * 1000).getUTCDay();

/** Monday 00:00 of the week `now` falls in, in the app's calendar. */
export function mondayOf(now: string): number {
  const today = startOfAppDay(new Date(now)).getTime();
  const back = (weekdayOf(today) + 6) % 7;
  return today - back * DAY;
}
