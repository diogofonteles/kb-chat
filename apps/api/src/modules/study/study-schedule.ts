import {
  STUDY_OPEN_KINDS,
  type AnswerSource,
  type StudyActivityKind,
  type StudyCardSource,
  type StudyGrade,
  type StudyReviewKind,
} from '@kb-chat/contracts';
import {
  Rating,
  createEmptyCard,
  fsrs,
  type Card,
  type Grade,
  type State,
} from 'ts-fsrs';
import type { NewCard, Schedule } from '../../ports/study-cards.js';
import type { KeptActivity } from './study-activities.js';

/**
 * Spaced review (KBC-203), pure: the cards a closed lesson or a corrected error gives (BR-1,
 * BR-2, BR-4), FSRS's next date for a grade (BR-3), the exam's limit (BR-6) and the time a
 * queue takes (BR-5).
 */

/** At most this many cards from one lesson (BR-1). */
export const MAX_LESSON_CARDS = 8;

/** Default parameters and no fuzz: the same grades always give the same dates (AC-2). */
const SCHEDULER = fsrs({ enable_fuzz: false });

const RATINGS: Readonly<Record<StudyGrade, Grade>> = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
};

export function firstSchedule(now: Date): Schedule {
  return toSchedule(createEmptyCard(now));
}

/** FSRS's next schedule for a grade, never after the exam's limit (BR-6). */
export function nextSchedule(
  schedule: Schedule,
  grade: StudyGrade,
  at: { readonly now: Date; readonly examDate: string | null },
): Schedule {
  const next = toSchedule(
    SCHEDULER.next(toCard(schedule), at.now, RATINGS[grade]).card,
  );
  const limit = examLimit(at.examDate, at.now);
  return limit && next.due > limit ? { ...next, due: limit } : next;
}

/**
 * BR-6: the last moment a card may be due with an exam ahead: noon (UTC) of the day before
 * it. Once that has passed, the start of the exam's day: the card was just reviewed before
 * the exam, and must not stay due (it would come back in a loop). Null with no exam, or one
 * already begun.
 */
export function examLimit(examDate: string | null, now: Date): string | null {
  if (!examDate) return null;
  const exam = Date.parse(`${examDate}T00:00:00.000Z`);
  if (Number.isNaN(exam) || exam <= now.getTime()) return null;
  const eve = exam - 12 * 3600 * 1000;
  return new Date(eve > now.getTime() ? eve : exam).toISOString();
}

/**
 * BR-6 when the date is saved: cards due after the exam come to the day before at noon, or
 * to now once that has passed (an exam saved hours before it still brings them forward).
 */
export function examDeadline(
  examDate: string | null,
  now: Date,
): string | null {
  const limit = examLimit(examDate, now);
  if (!limit || !examDate) return limit;
  return limit.startsWith(examDate) ? now.toISOString() : limit;
}

/** BR-3: the grade the tutor's correction suggests; the person may change it. */
export function gradeOf(score: number): StudyGrade {
  if (score >= 1) return 'easy';
  if (score >= 0.75) return 'good';
  if (score >= 0.5) return 'hard';
  return 'again';
}

/** BR-5: about 20 s a card the person grades, a minute one they write. */
export function minutesOf(kinds: readonly StudyReviewKind[]): number {
  const seconds = kinds.reduce(
    (sum, kind) => sum + (STUDY_OPEN_KINDS.includes(kind) ? 60 : 20),
    0,
  );
  return Math.ceil(seconds / 60);
}

/** The card each kind of activity gives (BR-2); explanations give none. */
const CARD_KINDS: Partial<Record<StudyActivityKind, StudyReviewKind>> = {
  open_exercise: 'open',
  case: 'open',
  retrieval: 'open',
  faded_exercise: 'cloze',
  multiple_choice: 'short',
  worked_example: 'explain',
};

/** BR-1: up to 8 cards from a closed lesson's activities, the key on the back (BR-4: its source). */
export function cardsFromLesson(lesson: {
  readonly node: string;
  readonly name: string;
  readonly createdAt: string;
  readonly activities: readonly KeptActivity[];
  readonly sources: readonly AnswerSource[];
}): NewCard[] {
  return lesson.activities
    .flatMap((activity) => {
      const kind = CARD_KINDS[activity.kind];
      return kind ? [{ activity, kind }] : [];
    })
    .slice(0, MAX_LESSON_CARDS)
    .map(({ activity, kind }) => ({
      node: lesson.node,
      subject: lesson.name,
      kind,
      origin: 'lesson' as const,
      // A lesson written again (its sources changed level) gives its own cards.
      originKey: `lesson:${lesson.node}:${lesson.createdAt}:${activity.id}`,
      front:
        kind === 'explain'
          ? `Explique com suas palavras: ${firstLine(activity.body)}`
          : activity.body,
      back: activity.key || activity.body,
      source:
        sourceOf(`${activity.key}\n${activity.body}`, lesson.sources) ?? null,
      docs: lesson.sources.map((one) => one.id),
    }));
}

/** BR-1: an error the tutor corrected comes back as a card, its key and the comment behind. */
export function cardFromError(error: {
  readonly node: string;
  readonly subject: string;
  /** When the lesson was written, and the sources its key draws on. */
  readonly lesson: {
    readonly createdAt: string;
    readonly sources: readonly AnswerSource[];
  };
  readonly activity: KeptActivity;
  readonly comment: string;
  readonly sources: readonly AnswerSource[];
}): NewCard {
  const back = [error.activity.key, error.comment].filter(Boolean).join('\n\n');
  return {
    node: error.node,
    subject: error.subject,
    kind: 'open',
    origin: 'error',
    originKey: `error:${error.node}:${error.lesson.createdAt}:${error.activity.id}`,
    front: error.activity.body,
    back,
    source:
      sourceOf(back, error.sources) ?? sourceOf('', error.sources) ?? null,
    docs: [
      ...new Set(
        [...error.lesson.sources, ...error.sources].map((one) => one.id),
      ),
    ],
  };
}

const CITATION = /\[(\d+)(?:@([^\]]+))?\]/u;

/** The source of the first citation (with its page), else the first source. */
function sourceOf(
  text: string,
  sources: readonly AnswerSource[],
): StudyCardSource | undefined {
  const cited = CITATION.exec(text);
  const n = cited ? Number(cited[1]) : sources[0]?.n;
  const source = sources.find((one) => one.n === n);
  if (!source) return undefined;
  const at = cited?.[2]?.trim();
  const span =
    source.pages?.find((page) => page.at === at) ?? source.pages?.[0] ?? null;
  return {
    id: source.id,
    title: source.title,
    pages: span && { kind: span.kind, from: span.from, to: span.to },
  };
}

function firstLine(text: string): string {
  const line = text.split('\n').find((one) => one.trim()) ?? text;
  return line.trim().slice(0, 300);
}

function toSchedule(card: Card): Schedule {
  return {
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state,
    lastReview: card.last_review?.toISOString() ?? null,
  };
}

function toCard(schedule: Schedule): Card {
  return {
    due: new Date(schedule.due),
    stability: schedule.stability,
    difficulty: schedule.difficulty,
    scheduled_days: schedule.scheduledDays,
    learning_steps: schedule.learningSteps,
    reps: schedule.reps,
    lapses: schedule.lapses,
    state: schedule.state as State,
    ...(schedule.lastReview && { last_review: new Date(schedule.lastReview) }),
  };
}
