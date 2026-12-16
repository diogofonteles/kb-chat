import type {
  AnswerSource,
  StudyErrorKind,
  StudyTutorDetour,
  StudyTutorMode,
  StudyTutorStrategy,
} from '@kb-chat/contracts';
import type { StudyKey } from './study-store.js';

/** One message of a subject's tutor conversation, as it is kept (KBC-204). */
export interface TutorMessage {
  readonly id: number;
  readonly role: 'person' | 'tutor';
  readonly mode: StudyTutorMode;
  readonly text: string;
  readonly strategy: StudyTutorStrategy | null;
  readonly errorKind: StudyErrorKind | null;
  readonly reason: string | null;
  readonly detour: StudyTutorDetour | null;
  /** What the message cites; a later level change hides the message (BR-5). */
  readonly sources: readonly AnswerSource[];
  readonly at: string;
}

export type NewTutorMessage = Omit<TutorMessage, 'id'>;

/** "Já sei isso" in progress (BR-4): the questions with their keys; only the server sees the keys. */
export interface TutorCheck {
  readonly questions: readonly {
    readonly body: string;
    readonly key: string;
  }[];
  /** The question being answered, from 0. */
  readonly index: number;
}

/** Where the conversation stands: the hints since the last right attempt and any open detour. */
export interface TutorState {
  readonly hints: number;
  readonly strategy: StudyTutorStrategy | null;
  readonly detour: StudyTutorDetour | null;
  readonly check: TutorCheck | null;
}

export const EMPTY_TUTOR_STATE: TutorState = {
  hints: 0,
  strategy: null,
  detour: null,
  check: null,
};

export interface StudyTutorPort {
  messages(key: StudyKey, node: string): TutorMessage[];
  /**
   * Adds the messages and the new state together, and marks the subject mastered in the same
   * write when asked (BR-4). With `before`, nothing is written unless the stored state still is
   * `before` (two tabs answering at once): false then. Nothing without a goal.
   */
  append(
    key: StudyKey,
    node: string,
    change: {
      readonly messages: readonly NewTutorMessage[];
      readonly state: TutorState;
      readonly before?: TutorState;
      readonly mastered?: string;
    },
  ): boolean;
  state(key: StudyKey, node: string): TutorState;
  /** BR-4: the subject proved known ("dominado"), for KBC-205. */
  master(key: StudyKey, node: string, at: string): void;
  mastered(key: StudyKey): ReadonlySet<string>;
}
