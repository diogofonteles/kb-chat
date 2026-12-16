import type { StudyAvailability, StudyPlanKind } from '@kb-chat/contracts';
import type { StudyKey } from './study-store.js';

/** A measured activity (KBC-206 BR-6). */
export interface StoredTiming {
  readonly kind: StudyPlanKind;
  readonly minutes: number;
  readonly at: string;
}

/** KBC-206: the week's blocks with the goal lines' weights, and how long activities took. */
export interface StudyPlanPort {
  availability(key: StudyKey): StudyAvailability | null;
  /** False without a goal. */
  saveAvailability(key: StudyKey, availability: StudyAvailability): boolean;
  /** Oldest first. */
  timings(key: StudyKey): readonly StoredTiming[];
  /** False without a goal. */
  addTiming(key: StudyKey, timing: StoredTiming): boolean;
  /** When each subject's lesson was first closed (KBC-202's `study_closed`). */
  closedAt(key: StudyKey): ReadonlyMap<string, string>;
}
