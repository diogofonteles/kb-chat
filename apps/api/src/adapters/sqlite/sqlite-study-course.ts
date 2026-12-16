import type { DatabaseSync } from 'node:sqlite';
import {
  studyCourseInputSchema,
  type StudyCourseInput,
} from '@kb-chat/contracts';
import type {
  StoredCourse,
  StudyCoursePort,
} from '../../ports/study-course.js';

/**
 * KBC-207: one course grid per person (migration 9). The grid is saved whole when the person
 * confirms it, so it is one JSON document, read back through its schema.
 */
export const STUDY_COURSE_MIGRATION = {
  version: 9,
  name: 'a course grid per person',
  sql: `
    CREATE TABLE study_courses (
      person TEXT PRIMARY KEY,
      course TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
  `,
};

export class SqliteStudyCourse implements StudyCoursePort {
  constructor(private readonly db: DatabaseSync) {}

  course(person: string): StoredCourse | null {
    const row = this.db
      .prepare('SELECT course, updated_at FROM study_courses WHERE person = ?')
      .get(person);
    return row
      ? {
          course: studyCourseInputSchema.parse(
            JSON.parse(String(row['course'])),
          ),
          updatedAt: String(row['updated_at']),
        }
      : null;
  }

  saveCourse(person: string, course: StudyCourseInput, at: string): void {
    this.db
      .prepare(
        `INSERT INTO study_courses (person, course, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (person) DO UPDATE SET course = excluded.course, updated_at = excluded.updated_at`,
      )
      .run(person, JSON.stringify(course), at);
  }
}
