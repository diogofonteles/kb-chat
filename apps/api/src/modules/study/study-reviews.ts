import type {
  StudyCardCheck,
  StudyCardInput,
  StudyCardPatch,
  StudyCorrection,
  StudyGrade,
  StudyReview,
  StudyReviewCard,
  StudyReviewSummary,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type { NewCard, StoredCard } from '../../ports/study-cards.js';
import type {
  StoredLesson,
  StudyKey,
  StudyStorePort,
} from '../../ports/study-store.js';
import { parseCorrection } from './study-activities.js';
import { correctionQuestion } from './study-prompts.js';
import {
  cardFromError,
  cardsFromLesson,
  examLimit,
  firstSchedule,
  gradeOf,
  minutesOf,
  nextSchedule,
} from './study-schedule.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';

/** What the review needs from the rest of study mode. */
export interface ReviewHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  /** A document the person may read today (a card citing another stays out of the queue). */
  readonly visible: (topic: string, doc: string, view: LevelView) => boolean;
}

/** Spaced review (KBC-203): the cards, today's queue, grades and the tutor's reading. */
export class StudyReviews {
  constructor(private readonly host: ReviewHost) {}

  /** BR-1: a closed lesson's cards (closing it again adds none). */
  fromLesson(key: StudyKey, lesson: StoredLesson): void {
    this.keep(key, cardsFromLesson(lesson));
  }

  /** BR-1: an error the tutor corrected, as a card. */
  fromError(
    key: StudyKey,
    error: { readonly node: string; readonly correction: StudyCorrection },
  ): void {
    if (!error.correction.errorKind) return;
    const lesson = this.host.store.lesson(key, error.node);
    const activity = lesson?.activities.find(
      (one) => one.id === error.correction.activity,
    );
    if (!lesson || !activity) return;
    this.keep(key, [
      cardFromError({
        node: error.node,
        subject: lesson.name,
        activity,
        comment: error.correction.comment,
        sources: error.correction.sources,
      }),
    ]);
  }

  /** The block on the study page: how many are due and about how long (FR-2). */
  summary(key: StudyKey, view: LevelView): StudyReviewSummary {
    const due = this.dueCards(key, view);
    return {
      due: due.length,
      minutes: minutesOf(due.map((card) => card.kind)),
      total: this.host.store.cards.count(key),
    };
  }

  /** Today's queue (FR-2, BR-5): due, oldest first; what is left today comes first tomorrow. */
  queue(key: StudyKey, view: LevelView): StudyReview {
    const due = this.dueCards(key, view);
    return {
      cards: due.map(shown),
      minutes: minutesOf(due.map((card) => card.kind)),
      examDate: this.examDate(key),
    };
  }

  all(key: StudyKey): StudyReviewCard[] {
    return this.host.store.cards.all(key).map(shown);
  }

  /** FR-3: a card of the person's own, due now. */
  create(key: StudyKey, input: StudyCardInput): StudyReviewCard {
    this.requireGoal(key);
    const [card] = this.keep(key, [
      {
        node: null,
        subject: '',
        kind: input.kind,
        origin: 'own',
        originKey: null,
        front: input.front,
        back: input.back,
        source: null,
      },
    ]);
    if (!card) throw new AppError('INTERNAL', 'The card was not kept');
    return shown(card);
  }

  /** FR-3: edit, suspend or take back a card. */
  patch(key: StudyKey, id: number, patch: StudyCardPatch): StudyReviewCard {
    return shown(this.changed(key, id, patch));
  }

  /** FR-3, AC-5: gone for good. */
  remove(key: StudyKey, id: number): void {
    if (!this.host.store.cards.remove(key, id))
      throw new AppError('NOT_FOUND', 'No such card');
  }

  /** BR-3: FSRS's next date for the grade given; no AI. */
  grade(key: StudyKey, id: number, grade: StudyGrade): StudyReviewCard {
    const card = this.cardOf(key, id);
    const schedule = nextSchedule(card.schedule, grade, {
      now: new Date(this.host.now()),
      examDate: this.examDate(key),
    });
    return shown(this.changed(key, id, { schedule }));
  }

  /** BR-3: an open answer read by the tutor (the person's AI), with the grade it suggests. */
  async check(
    key: StudyKey,
    target: { readonly id: number; readonly answer: string },
    turn: StudyTurn,
  ): Promise<StudyCardCheck> {
    const card = this.cardOf(key, target.id);
    if (card.source && !this.host.visible(key.topic, card.source.id, turn.view))
      throw new AppError('NOT_FOUND', 'No such card');
    const question = correctionQuestion({
      name: card.subject || card.front.slice(0, 80),
      activity: card.front,
      key: card.back,
      answer: target.answer,
    });
    const done = succeeded(await runTurn(key.topic, question, turn));
    const read = done.interrupted ? null : parseCorrection(done.answer);
    if (!read)
      throw new AppError('PROVIDER_UNAVAILABLE', 'The tutor wrote no reading');
    return {
      score: read.score,
      comment: read.comment,
      suggested: gradeOf(read.score),
    };
  }

  /** BR-6: a new exam date brings every later card before it. */
  examChanged(key: StudyKey): void {
    const limit = examLimit(this.examDate(key), new Date(this.host.now()));
    if (limit) this.host.store.cards.capDue(key, limit);
  }

  private keep(key: StudyKey, cards: readonly NewCard[]): StoredCard[] {
    const now = new Date(this.host.now());
    return this.host.store.cards.add(
      key,
      cards.map((card) => ({ card, schedule: firstSchedule(now) })),
    );
  }

  private dueCards(key: StudyKey, view: LevelView): StoredCard[] {
    return this.host.store.cards
      .due(key, this.host.now())
      .filter(
        (card) =>
          !card.source || this.host.visible(key.topic, card.source.id, view),
      );
  }

  private changed(
    key: StudyKey,
    id: number,
    change: Parameters<StudyStorePort['cards']['change']>[2],
  ): StoredCard {
    const card = this.host.store.cards.change(key, id, change);
    if (!card) throw new AppError('NOT_FOUND', 'No such card');
    return card;
  }

  private cardOf(key: StudyKey, id: number): StoredCard {
    const card = this.host.store.cards.card(key, id);
    if (!card) throw new AppError('NOT_FOUND', 'No such card');
    return card;
  }

  private examDate(key: StudyKey): string | null {
    return this.host.store.goal(key)?.answers.examDate || null;
  }

  private requireGoal(key: StudyKey): void {
    if (!this.host.store.goal(key))
      throw new AppError('NOT_FOUND', 'No study goal');
  }
}

/** A card as the page reads it. */
function shown(card: StoredCard): StudyReviewCard {
  return {
    id: card.id,
    node: card.node,
    subject: card.subject,
    kind: card.kind,
    origin: card.origin,
    front: card.front,
    back: card.back,
    source: card.source,
    due: card.schedule.due,
    suspended: card.suspended,
    reps: card.schedule.reps,
  };
}
