import type {
  StudyCardCheck,
  StudyCardInput,
  StudyCardPatch,
  StudyCorrection,
  StudyGrade,
  StudyOfflineAnswer,
  StudyReview,
  StudyReviewCard,
  StudyReviewSummary,
  StudySync,
  StudySyncSkip,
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
  examDeadline,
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
  /** A document the person may read today. */
  readonly visible: (topic: string, doc: string, view: LevelView) => boolean;
  /** The map's subjects the person sees today (null: the collection has no map). */
  readonly subjects: (
    topic: string,
    view: LevelView,
  ) => Promise<ReadonlySet<string> | null>;
}

/** Whether the person may see a card today: its subject and every document it draws on. */
type Seen = (card: StoredCard) => boolean;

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
        lesson,
      }),
    ]);
  }

  /** The block on the study page: how many are due and about how long (FR-2). */
  async summary(key: StudyKey, view: LevelView): Promise<StudyReviewSummary> {
    const seen = await this.seen(key.topic, view);
    const due = this.dueCards(key, seen);
    return {
      due: due.length,
      minutes: minutesOf(due.map((card) => card.kind)),
      total: this.host.store.cards.all(key).filter(seen).length,
    };
  }

  /** Today's queue (FR-2, BR-5): due, oldest first; what is left today comes first tomorrow. */
  async queue(key: StudyKey, view: LevelView): Promise<StudyReview> {
    const due = this.dueCards(key, await this.seen(key.topic, view));
    return {
      cards: due.map(shown),
      minutes: minutesOf(due.map((card) => card.kind)),
      examDate: this.examDate(key),
    };
  }

  /** FR-3: the cards the person sees today. */
  async all(key: StudyKey, view: LevelView): Promise<StudyReviewCard[]> {
    const seen = await this.seen(key.topic, view);
    return this.host.store.cards.all(key).filter(seen).map(shown);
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
        docs: [],
      },
    ]);
    if (!card) throw new AppError('INTERNAL', 'The card was not kept');
    return shown(card);
  }

  /** FR-3: edit, suspend or take back a card. */
  async patch(
    key: StudyKey,
    target: { readonly id: number; readonly view: LevelView },
    patch: StudyCardPatch,
  ): Promise<StudyReviewCard> {
    await this.cardOf(key, target);
    return shown(this.changed(key, target.id, patch));
  }

  /** FR-3, AC-5: gone for good. */
  async remove(
    key: StudyKey,
    target: { readonly id: number; readonly view: LevelView },
  ): Promise<void> {
    await this.cardOf(key, target);
    this.host.store.cards.remove(key, target.id);
  }

  /** BR-3: FSRS's next date for the grade given; no AI. */
  async grade(
    key: StudyKey,
    target: {
      readonly id: number;
      readonly view: LevelView;
      /** When it was given (an answer from offline); never after now. */
      readonly at?: string;
    },
    grade: StudyGrade,
  ): Promise<StudyReviewCard> {
    const card = await this.cardOf(key, target);
    const at = givenAt(target.at, this.host.now(), card.schedule.lastReview);
    const schedule = nextSchedule(card.schedule, grade, {
      now: new Date(at),
      examDate: this.examDate(key),
    });
    const graded = this.changed(key, target.id, { schedule });
    // KBC-205 FR-1, once the grade is kept: a card recalled is an answer given alone; "again"
    // is a miss.
    if (card.node)
      this.host.store.evidence.add(key, {
        node: card.node,
        kind: 'card',
        right: grade !== 'again',
        support: 'alone',
        at,
      });
    return shown(graded);
  }

  /**
   * KBC-208 BR-2: answers given with no network, applied in the order they were given. An id
   * already taken is never graded again (AC-4); a card gone meanwhile is skipped and said (AC-5).
   */
  async sync(
    key: StudyKey,
    view: LevelView,
    answers: readonly StudyOfflineAnswer[],
  ): Promise<StudySync> {
    const out: {
      applied: number;
      already: number;
      skipped: StudySync['skipped'];
    } = { applied: 0, already: 0, skipped: [] };
    const ordered = [...answers].sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at),
    );
    for (const answer of ordered) {
      const receipts = this.host.store.receipts;
      if (!receipts.claim(key.person, answer.id, this.host.now())) {
        out.already += 1;
        continue;
      }
      const result = await this.applyOne(key, view, answer);
      if (result === 'applied') out.applied += 1;
      else
        out.skipped.push({ id: answer.id, card: answer.card, reason: result });
    }
    return out;
  }

  private async applyOne(
    key: StudyKey,
    view: LevelView,
    answer: StudyOfflineAnswer,
  ): Promise<'applied' | StudySyncSkip> {
    // A card still there but out of today's level is not "deleted" (R1-13): its id goes back.
    if (
      this.host.store.cards.card(key, answer.card) &&
      !(await this.visible(key, view, answer.card))
    ) {
      this.host.store.receipts.release(key.person, answer.id);
      return 'card_hidden';
    }
    try {
      await this.grade(
        key,
        { id: answer.card, view, at: answer.at },
        answer.grade,
      );
      return 'applied';
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_FOUND')
        return 'card_removed';
      // Anything else may pass: the id goes back, so the device may send it again.
      this.host.store.receipts.release(key.person, answer.id);
      throw error;
    }
  }

  /** BR-3: an open answer read by the tutor (the person's AI), with the grade it suggests. */
  async check(
    key: StudyKey,
    target: { readonly id: number; readonly answer: string },
    turn: StudyTurn,
  ): Promise<StudyCardCheck> {
    const card = await this.cardOf(key, { id: target.id, view: turn.view });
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
    const limit = examDeadline(this.examDate(key), new Date(this.host.now()));
    if (limit) this.host.store.cards.capDue(key, limit);
  }

  private keep(key: StudyKey, cards: readonly NewCard[]): StoredCard[] {
    const now = new Date(this.host.now());
    return this.host.store.cards.add(
      key,
      cards.map((card) => ({ card, schedule: firstSchedule(now) })),
    );
  }

  private dueCards(key: StudyKey, seen: Seen): StoredCard[] {
    return this.host.store.cards.due(key, this.host.now()).filter(seen);
  }

  /**
   * BR-4 with KBC-202 BR-6: a card is shown only while its subject is on the person's map
   * and every document it draws on is at their level; otherwise it is as if it did not exist.
   */
  private async seen(topic: string, view: LevelView): Promise<Seen> {
    const subjects = await this.host.subjects(topic, view);
    return (card) =>
      (card.node === null || subjects === null || subjects.has(card.node)) &&
      card.docs.every((doc) => this.host.visible(topic, doc, view));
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

  private async visible(
    key: StudyKey,
    view: LevelView,
    id: number,
  ): Promise<boolean> {
    const card = this.host.store.cards.card(key, id);
    return !!card && (await this.seen(key.topic, view))(card);
  }

  private async cardOf(
    key: StudyKey,
    target: { readonly id: number; readonly view: LevelView },
  ): Promise<StoredCard> {
    const card = this.host.store.cards.card(key, target.id);
    if (!card || !(await this.seen(key.topic, target.view))(card))
      throw new AppError('NOT_FOUND', 'No such card');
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

/**
 * When a grade counts: the moment it was given offline, never after now and never before the
 * card's last review (FSRS reads time forward).
 */
/** How far back an answer from offline may count when its card has no review yet. */
const OFFLINE_BACK_MS = 7 * 24 * 60 * 60 * 1000;

function givenAt(
  at: string | undefined,
  now: string,
  last: string | null,
): string {
  if (!at) return now;
  const time = Math.min(Date.parse(at), Date.parse(now));
  // A device's clock far behind (a card never reviewed) counts at most a week back.
  const floor = last ? Date.parse(last) : Date.parse(now) - OFFLINE_BACK_MS;
  return new Date(Math.max(time, floor)).toISOString();
}
