import type {
  AnswerSource,
  SavedResearchTurn,
  StudyActivity,
  StudyCorrection,
  StudyInterleaved,
  StudyMoreKind,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import {
  INTERLEAVED_NODE,
  type StoredActivity,
  type StoredLesson,
  type StudyKey,
  type StudyStorePort,
} from '../../ports/study-store.js';
import {
  MORE_KINDS,
  inLessonOrder,
  interleavingOffered,
  parseActivities,
  parseCorrection,
  shown,
  withoutKeyStream,
} from './study-activities.js';
import type { MapSubject } from './study-map.js';
import {
  correctionQuestion,
  interleavedQuestion,
  moreQuestion,
} from './study-prompts.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';

/** What practice needs from the rest of study mode. */
export interface PracticeHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  readonly titleOf: (topic: string) => string;
  readonly subject: (
    key: StudyKey,
    node: string,
    view: LevelView,
  ) => Promise<MapSubject>;
  /** Two subjects are related: one needs the other on the path, or they share a parent. */
  readonly related: (
    key: StudyKey,
    view: LevelView,
  ) => Promise<(a: string, b: string) => boolean>;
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
    this.host.store.saveCorrection(key, target.node, correction);
    return correction;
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
    const lesson = this.host.store.lesson(key, target.node);
    if (!lesson) throw new AppError('NOT_FOUND', 'No lesson to add to');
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
      .map((one) => ({ ...one, id: first }));
    if (!added.length) return false;
    this.host.store.addActivities(key, target.node, added);
    return true;
  }

  /** FR-4: the list as the page sees it, and whether it is offered (BR-6). */
  async interleaved(key: StudyKey, view: LevelView): Promise<StudyInterleaved> {
    const offered = await this.offered(key, view);
    const list = this.host.store.interleaved(key);
    return {
      offered,
      activities: offered ? (list?.activities ?? []).map(shown) : [],
      sources: offered ? [...(list?.sources ?? [])] : [],
      corrections: offered
        ? this.host.store.corrections(key, INTERLEAVED_NODE)
        : [],
    };
  }

  /** FR-4: a new list from the subjects studied; refused before two related ones (BR-6). */
  async interleave(key: StudyKey, turn: StudyTurn): Promise<boolean> {
    if (!(await this.offered(key, turn.view)))
      throw new AppError(
        'STUDY_INTERLEAVING_UNAVAILABLE',
        'Two related subjects must be studied first',
      );
    const closed = [...this.host.store.closedNodes(key)];
    const names = closed.map(
      (node) => this.host.store.lesson(key, node)?.name ?? node,
    );
    const question = interleavedQuestion({
      topicTitle: this.host.titleOf(key.topic),
      subjects: names,
    });
    const done = succeeded(await runTurn(key.topic, question, hideKey(turn)));
    if (done.interrupted) return false;
    const activities = parseActivities(done.answer).filter(
      (one) => one.kind !== 'explanation',
    );
    if (!activities.length) return false;
    this.host.store.saveInterleaved(key, {
      activities,
      sources: visibleSources(done.sources),
      at: this.host.now(),
    });
    return true;
  }

  private async offered(key: StudyKey, view: LevelView): Promise<boolean> {
    if (!this.host.store.goal(key)) return false;
    const closed = this.host.store.closedNodes(key);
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
    if (!fromList) await this.host.subject(key, target.node, view);
    const activities = fromList
      ? this.host.store.interleaved(key)?.activities
      : this.host.store.lesson(key, target.node)?.activities;
    const activity = activities?.find((one) => one.id === target.activity);
    if (
      !activity ||
      activity.kind === 'explanation' ||
      activity.kind === 'worked_example'
    )
      throw new AppError('NOT_FOUND', 'No such exercise');
    const name = fromList
      ? this.host.titleOf(key.topic)
      : (this.host.store.lesson(key, target.node)?.name ?? target.node);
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
