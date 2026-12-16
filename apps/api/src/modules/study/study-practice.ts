import {
  STUDY_EXERCISE_KINDS,
  type AnswerSource,
  type SavedResearchTurn,
  type StudyActivity,
  type StudyCorrection,
  type StudyInterleaved,
  type StudyActivityKind,
  type StudyMoreKind,
  type StudySupport,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import {
  INTERLEAVED_NODE,
  type StoredActivity,
  type StoredLesson,
  type StoredList,
  type StudyKey,
  type StudyStorePort,
} from '../../ports/study-store.js';
import {
  MAX_ACTIVITIES,
  MAX_LIST,
  MORE_KINDS,
  inLessonOrder,
  interleavingOffered,
  parseActivities,
  parseCorrection,
  shown,
  withoutKeyStream,
} from './study-activities.js';
import {
  correctionQuestion,
  interleavedQuestion,
  moreQuestion,
} from './study-prompts.js';
import { RIGHT_SCORE } from './study-mastery.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';

/** What practice needs from the rest of study mode. */
/**
 * KBC-205 BR-1: how much help an activity gives. A worked or faded example leads the way; a
 * case asks to carry the concept somewhere new; the rest are answered alone.
 */
const SUPPORT_OF: Readonly<Record<StudyActivityKind, StudySupport>> = {
  explanation: 'with',
  worked_example: 'with',
  faded_exercise: 'with',
  open_exercise: 'alone',
  multiple_choice: 'alone',
  retrieval: 'alone',
  case: 'transfer',
};

export interface PracticeHost {
  readonly store: StudyStorePort;
  /** A correction was kept: an error comes back as a review card (KBC-203 BR-1). */
  readonly corrected: (
    key: StudyKey,
    node: string,
    correction: StudyCorrection,
  ) => void;
  readonly now: () => string;
  readonly titleOf: (topic: string) => string;
  /** The kept lesson of a subject the person sees, citing only what they see; else NOT_FOUND. */
  readonly lesson: (
    key: StudyKey,
    node: string,
    view: LevelView,
  ) => Promise<StoredLesson>;
  /** The subjects studied that the person still sees. */
  readonly studied: (key: StudyKey, view: LevelView) => Promise<Set<string>>;
  /** Two subjects are related: one needs the other on the path, or they share a parent. */
  readonly related: (
    key: StudyKey,
    view: LevelView,
  ) => Promise<(a: string, b: string) => boolean>;
  /** Every source is one the person may see today. */
  readonly seesAll: (
    topic: string,
    sources: readonly AnswerSource[],
    view: LevelView,
  ) => boolean;
}

const MAX_LIST_SOURCES = 50;

/** Practice (KBC-202): a lesson's activities, the tutor's corrections, more, interleaving. */
export class StudyPractice {
  constructor(private readonly host: PracticeHost) {}

  /** BR-1: the activities in the order the person's state asks for, and their corrections. */
  lessonParts(
    key: StudyKey,
    lesson: StoredLesson,
  ): { activities: StudyActivity[]; corrections: StudyCorrection[] } {
    const studied = this.host.store.closedNodes(key).has(lesson.node);
    return {
      activities: inLessonOrder(lesson.activities, studied).map(shown),
      corrections: this.host.store.corrections(key, lesson.node),
    };
  }

  /** FR-2: the tutor corrects one answer against the key and the collection (BR-3, BR-4). */
  async correct(
    key: StudyKey,
    target: {
      readonly node: string;
      readonly activity: number;
      readonly answer: string;
    },
    turn: StudyTurn,
  ): Promise<StudyCorrection> {
    const { activity, name } = await this.exercise(key, target, turn.view);
    const done = succeeded(
      await runTurn(
        key.topic,
        correctionQuestion({
          name,
          activity: activity.body,
          key: activity.key,
          answer: target.answer,
        }),
        turn,
      ),
    );
    const correction = this.correctionOf(done, activity.id, target.answer);
    this.kept(key, { node: target.node, kind: activity.kind, correction });
    return correction;
  }

  /**
   * The correction kept; on a subject (not the interleaved list) an error comes back as a card
   * (KBC-203) and the answer is evidence about the subject (KBC-205 FR-1).
   */
  private kept(
    key: StudyKey,
    at: {
      readonly node: string;
      readonly kind: StudyActivityKind;
      readonly correction: StudyCorrection;
    },
  ): void {
    this.host.store.saveCorrection(key, at.node, at.correction);
    if (at.node === INTERLEAVED_NODE) return;
    this.host.corrected(key, at.node, at.correction);
    this.host.store.evidence.add(key, {
      node: at.node,
      kind: 'activity',
      right: at.correction.score >= RIGHT_SCORE,
      support: SUPPORT_OF[at.kind],
      at: this.host.now(),
    });
  }

  private correctionOf(
    done: SavedResearchTurn,
    activity: number,
    answer: string,
  ): StudyCorrection {
    const read = done.interrupted ? null : parseCorrection(done.answer);
    if (!read)
      throw new AppError(
        'PROVIDER_UNAVAILABLE',
        'The tutor wrote no correction',
      );
    return {
      activity,
      answer,
      ...read,
      sources: visibleSources(done.sources),
      at: this.host.now(),
    };
  }

  /** BR-5: one more activity of the kind asked, kept with the lesson; false with none. */
  async more(
    key: StudyKey,
    target: { readonly node: string; readonly kind: StudyMoreKind },
    turn: StudyTurn,
  ): Promise<boolean> {
    const lesson = await this.roomIn(key, target.node, turn.view);
    const question = moreQuestion({
      name: lesson.name,
      kind: target.kind,
      lesson: lesson.activities.map((one) => one.body).join('\n\n'),
    });
    const done = succeeded(await runTurn(key.topic, question, hideKey(turn)));
    if (done.interrupted) return false;
    const wanted = MORE_KINDS[target.kind];
    const first = lesson.activities.length;
    const added = parseActivities(done.answer)
      .filter((one) => one.kind === wanted)
      .slice(0, 1)
      .map((one) => ({ ...one, id: first, added: true }));
    if (!added.length) return false;
    if (
      !this.host.store.addActivities(key, target.node, {
        activities: added,
        max: MAX_ACTIVITIES,
      })
    )
      throw new AppError('STUDY_LESSON_FULL', 'The lesson has all it can hold');
    return true;
  }

  /** The lesson "more" adds to: one the person may open, with room left (the contract's cap). */
  async roomIn(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<StoredLesson> {
    const lesson = await this.host.lesson(key, node, view);
    if (lesson.activities.length >= MAX_ACTIVITIES)
      throw new AppError('STUDY_LESSON_FULL', 'The lesson has all it can hold');
    return lesson;
  }

  /** FR-4: the list as the page sees it, and whether it is offered (BR-6). */
  async interleaved(key: StudyKey, view: LevelView): Promise<StudyInterleaved> {
    const offered = await this.offered(key, view);
    const list = this.visibleList(key, view);
    return {
      offered,
      activities: offered ? (list?.activities ?? []).map(shown) : [],
      sources: offered ? [...(list?.sources ?? [])] : [],
      corrections:
        offered && list
          ? this.host.store.corrections(key, INTERLEAVED_NODE)
          : [],
    };
  }

  /** BR-6: refused before two related subjects were studied (AC-5), before any AI is asked. */
  async requireOffered(key: StudyKey, view: LevelView): Promise<void> {
    if (!(await this.offered(key, view)))
      throw new AppError(
        'STUDY_INTERLEAVING_UNAVAILABLE',
        'Two related subjects must be studied first',
      );
  }

  /** FR-4: a new list from the subjects studied that the person still sees. */
  async interleave(key: StudyKey, turn: StudyTurn): Promise<boolean> {
    await this.requireOffered(key, turn.view);
    const closed = [...(await this.host.studied(key, turn.view))];
    const names = closed.map(
      (node) => this.host.store.lesson(key, node)?.name ?? node,
    );
    const question = interleavedQuestion({
      topicTitle: this.host.titleOf(key.topic),
      subjects: names,
    });
    const done = succeeded(await runTurn(key.topic, question, hideKey(turn)));
    if (done.interrupted) return false;
    const activities = parseActivities(done.answer)
      .filter((one) => one.kind !== 'explanation')
      .slice(0, MAX_LIST)
      .map((one, id) => ({ ...one, id }));
    if (!activities.length) return false;
    this.host.store.saveInterleaved(key, {
      activities,
      sources: visibleSources(done.sources),
      at: this.host.now(),
    });
    return true;
  }

  /** The kept list, unless it cites what the person no longer sees. */
  private visibleList(key: StudyKey, view: LevelView): StoredList | null {
    const list = this.host.store.interleaved(key);
    return list && this.host.seesAll(key.topic, list.sources, view)
      ? list
      : null;
  }

  private async offered(key: StudyKey, view: LevelView): Promise<boolean> {
    if (!this.host.store.goal(key)) return false;
    const closed = await this.host.studied(key, view);
    if (closed.size < 2) return false;
    return interleavingOffered(closed, await this.host.related(key, view));
  }

  /** The exercise answered: of a lesson the person may still open, or of the list. */
  private async exercise(
    key: StudyKey,
    target: { readonly node: string; readonly activity: number },
    view: LevelView,
  ): Promise<{ activity: StoredActivity; name: string }> {
    const fromList = target.node === INTERLEAVED_NODE;
    const lesson = fromList
      ? null
      : await this.host.lesson(key, target.node, view);
    const activities = fromList
      ? this.visibleList(key, view)?.activities
      : lesson?.activities;
    const activity = activities?.find((one) => one.id === target.activity);
    if (!activity || !STUDY_EXERCISE_KINDS.includes(activity.kind))
      throw new AppError('NOT_FOUND', 'No such exercise');
    const name = lesson?.name ?? this.host.titleOf(key.topic);
    return { activity, name };
  }
}

/** The turn, with its stream cut before the answer key (BR-3). */
export function hideKey(turn: StudyTurn): StudyTurn {
  const onEvent = turn.onEvent;
  return onEvent ? { ...turn, onEvent: withoutKeyStream(onEvent) } : turn;
}

function visibleSources(
  sources: readonly (AnswerSource | { readonly restricted: true })[],
): AnswerSource[] {
  return sources
    .filter((source): source is AnswerSource => !('restricted' in source))
    .slice(0, MAX_LIST_SOURCES);
}
