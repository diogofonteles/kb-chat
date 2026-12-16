import type { StudyCourseInput } from '@kb-chat/contracts';

/** A person's course grid as kept (KBC-207). */
export interface StoredCourse {
  readonly course: StudyCourseInput;
  readonly updatedAt: string;
}

/** KBC-207 D1: one grid per person, outside every collection, never in the vault. */
export interface StudyCoursePort {
  course(person: string): StoredCourse | null;
  saveCourse(person: string, course: StudyCourseInput, at: string): void;
}
