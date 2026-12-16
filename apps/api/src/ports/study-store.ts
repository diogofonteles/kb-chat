import type { StudyCardsPort } from './study-cards.js';
import type { StudyCoursePort } from './study-course.js';
import type { StudyReceiptsPort } from './study-receipts.js';
import type { StudyEvidencePort } from './study-evidence.js';
import type { StudyPlanPort } from './study-plan.js';
import type { StudyTutorPort } from './study-tutor.js';
import type {
  AnswerSource,
  StudyActivityKind,
  StudyAnswers,
  StudyCorrection,
  StudyGoal,
  StudyPathStoredEdit,
  StudyPathItem,
  StudyPathOrigin,
} from '@kb-chat/contracts';

/** One person's goal for one collection (KBC-200, ADR 0043). */
export interface StudyKey {
  readonly person: string;
  readonly topic: string;
}

export interface StoredLesson {
  readonly node: string;
  readonly name: string;
  readonly body: string;
  readonly sources: readonly AnswerSource[];
  readonly engine: string;
  readonly costUsd: number | null;
  readonly createdAt: string;
  /** KBC-202: the activities with their answer keys (only the correction reads a key). */
  readonly activities: readonly StoredActivity[];
}

export interface StoredActivity {
  readonly id: number;
  readonly kind: StudyActivityKind;
  readonly body: string;
  readonly key: string;
}

/** An interleaved list (KBC-202 FR-4): its exercises, with keys. */
export interface StoredList {
  readonly activities: readonly StoredActivity[];
  readonly sources: readonly AnswerSource[];
  readonly at: string;
}

/** Where the list's answers are kept, as a lesson's are by its node. */
export const INTERLEAVED_NODE = '#intercalada';

export interface StoredProgress {
  readonly node: string;
  readonly summary: string;
  readonly comment: string;
  readonly nextStep: string;
  readonly at: string;
}

/** A generated study path (KBC-201), before the person's edits. */
export interface StoredPath {
  readonly origin: StudyPathOrigin;
  readonly items: readonly StudyPathItem[];
  /** The ids of the collection's documents the person saw when it was made (BR-6). */
  readonly docs: readonly string[];
  readonly generatedAt: string;
}

/** Study state, kept in the app's state and never in the vault (BR-1). */
export interface StudyStorePort {
  /** The review cards (KBC-203). */
  readonly cards: StudyCardsPort;
  /** The tutor conversations and the subjects proved known (KBC-204). */
  readonly tutor: StudyTutorPort;
  /** KBC-205: evidence, states set by hand and the diagnostic. */
  readonly evidence: StudyEvidencePort;
  /** KBC-206: the week's availability and how long activities took. */
  readonly plan: StudyPlanPort;
  /** KBC-207: the person's course grid. */
  readonly course: StudyCoursePort;
  /** KBC-208: answers given offline, taken once by their id. */
  readonly receipts: StudyReceiptsPort;
  goal(key: StudyKey): StudyGoal | null;
  saveGoal(
    key: StudyKey,
    goal: { readonly answers: StudyAnswers; readonly card: readonly string[] },
    now: string,
  ): StudyGoal;
  /** Deletes the goal with its lessons and progress; nothing else (BR-1). */
  deleteGoal(key: StudyKey): boolean;
  lesson(key: StudyKey, node: string): StoredLesson | null;
  /** Drops a stored lesson whose sources the person no longer sees all of (BR-5). */
  deleteLesson(key: StudyKey, node: string): void;
  /** Whether a master hid study mode from the collection (KBC-200 D2). */
  hidden(topic: string): boolean;
  setHidden(topic: string, hidden: boolean, now: string): void;
  /** The nodes with a stored lesson. */
  lessonNodes(key: StudyKey): ReadonlySet<string>;
  /** Stores a complete lesson; a second one for the same node keeps the first (BR-6). */
  saveLesson(key: StudyKey, lesson: StoredLesson): StoredLesson;
  progress(key: StudyKey): StoredProgress | null;
  saveProgress(key: StudyKey, progress: StoredProgress): void;
  path(key: StudyKey): StoredPath | null;
  /** Replaces the generated path; the person's edits are kept (BR-5). */
  savePath(key: StudyKey, path: StoredPath): void;
  /** The person's edits, in the order made. */
  pathEdits(key: StudyKey): StudyPathStoredEdit[];
  addPathEdit(key: StudyKey, edit: StudyPathStoredEdit): void;
  /** KBC-202 BR-1: a lesson closed at least once is of a subject already studied. */
  closeLesson(key: StudyKey, node: string, at: string): void;
  closedNodes(key: StudyKey): ReadonlySet<string>;
  /**
   * KBC-202: activities added to a kept lesson ("mais um exemplo", BR-5), numbered after the
   * lesson's last; false, with nothing written, when they would take it past `adding.max`.
   */
  addActivities(
    key: StudyKey,
    node: string,
    adding: {
      readonly activities: readonly StoredActivity[];
      readonly max: number;
    },
  ): boolean;
  /** The last correction of each activity of a lesson (or of the interleaved list). */
  corrections(key: StudyKey, node: string): StudyCorrection[];
  saveCorrection(
    key: StudyKey,
    node: string,
    correction: StudyCorrection,
  ): void;
  interleaved(key: StudyKey): StoredList | null;
  /** A new list replaces the last one and its answers. */
  saveInterleaved(key: StudyKey, list: StoredList): void;
}
