import type { AnswerSource, StudyAnswers, StudyGoal } from '@kb-chat/contracts';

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
}

export interface StoredProgress {
  readonly node: string;
  readonly summary: string;
  readonly comment: string;
  readonly nextStep: string;
  readonly at: string;
}

/** Study state, kept in the app's state and never in the vault (BR-1). */
export interface StudyStorePort {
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
  hiddenTopics(): string[];
  setHidden(topic: string, hidden: boolean, now: string): void;
  /** The nodes with a stored lesson. */
  lessonNodes(key: StudyKey): ReadonlySet<string>;
  /** Stores a complete lesson; a second one for the same node keeps the first (BR-6). */
  saveLesson(key: StudyKey, lesson: StoredLesson): StoredLesson;
  progress(key: StudyKey): StoredProgress | null;
  saveProgress(key: StudyKey, progress: StoredProgress): void;
}
