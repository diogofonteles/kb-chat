import type { StudyCardSource, StudyReviewKind } from '@kb-chat/contracts';
import type { StudyKey } from './study-store.js';

/** FSRS's state of a card, kept as JSON beside its due date. */
export interface Schedule {
  readonly due: string;
  readonly stability: number;
  readonly difficulty: number;
  readonly scheduledDays: number;
  readonly learningSteps: number;
  readonly reps: number;
  readonly lapses: number;
  readonly state: number;
  readonly lastReview: string | null;
}

/** A card about to be kept: no id, no schedule yet. */
export interface NewCard {
  readonly node: string | null;
  readonly subject: string;
  readonly kind: StudyReviewKind;
  readonly origin: 'lesson' | 'error' | 'own';
  /** What makes a card from a lesson or an error unique: making it again does nothing. */
  readonly originKey: string | null;
  readonly front: string;
  readonly back: string;
  readonly source: StudyCardSource | null;
  /** Every document the card's text draws on: one the person no longer sees hides it. */
  readonly docs: readonly string[];
}

/** A review card as kept (KBC-203, ADR 0043 §10). */
export interface StoredCard {
  readonly id: number;
  readonly node: string | null;
  readonly subject: string;
  readonly kind: StudyReviewKind;
  readonly origin: 'lesson' | 'error' | 'own';
  readonly front: string;
  readonly back: string;
  readonly source: StudyCardSource | null;
  readonly docs: readonly string[];
  readonly schedule: Schedule;
  readonly suspended: boolean;
}

/** What may change in a card: the person's edits, and its schedule after a grade. */
export interface CardChange {
  readonly front?: string;
  readonly back?: string;
  readonly suspended?: boolean;
  readonly schedule?: Schedule;
}

/** One person's review cards in one collection. */
export interface StudyCardsPort {
  /** Cards made again from the same lesson or error are skipped; the ones kept are returned. */
  add(
    key: StudyKey,
    cards: readonly { readonly card: NewCard; readonly schedule: Schedule }[],
  ): StoredCard[];
  all(key: StudyKey): StoredCard[];
  /** Due by `now` and not suspended, the oldest due first (BR-5). */
  due(key: StudyKey, now: string): StoredCard[];
  count(key: StudyKey): number;
  card(key: StudyKey, id: number): StoredCard | null;
  change(key: StudyKey, id: number, change: CardChange): StoredCard | null;
  /** Gone for good (AC-5). */
  remove(key: StudyKey, id: number): boolean;
  /** BR-6: no card due after `limit`. */
  capDue(key: StudyKey, limit: string): void;
}
