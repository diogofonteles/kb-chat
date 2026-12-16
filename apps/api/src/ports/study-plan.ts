import type { StudyAvailability, StudyPlanKind } from '@kb-chat/contracts';
import type { StudyKey } from './study-store.js';

/** A measured activity (KBC-206 BR-6). */
export interface StoredTiming {
  readonly kind: StudyPlanKind;
  readonly minutes: number;
  readonly at: string;
}

/** The week's availability and when it was first saved (BR-5: no time before it is owed). */
export interface StoredAvailability {
  readonly availability: StudyAvailability;
  readonly since: string;
}

/** KBC-206: the week's blocks with the goal lines' weights, and how long activities took. */
export interface StudyPlanPort {
  availability(key: StudyKey): StoredAvailability | null;
  /** False without a goal; `at` is kept only on the first save. */
  saveAvailability(
    key: StudyKey,
    week: { readonly availability: StudyAvailability; readonly at: string },
  ): boolean;
  /** Oldest first. */
  timings(key: StudyKey): readonly StoredTiming[];
  /** False without a goal. */
  addTiming(key: StudyKey, timing: StoredTiming): boolean;
  /** When each subject's lesson was first closed (KBC-202's `study_closed`). */
  closedAt(key: StudyKey): ReadonlyMap<string, string>;
}
