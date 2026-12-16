import type { DatabaseSync } from 'node:sqlite';
import type { StudyReceiptsPort } from '../../ports/study-receipts.js';

/** KBC-208 (migration 10): one row per answer id taken from a device. */
export const STUDY_RECEIPTS_MIGRATION = {
  version: 10,
  name: 'answers given offline, taken once',
  sql: `
    CREATE TABLE study_review_receipts (
      person TEXT NOT NULL,
      id TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (person, id)
    ) STRICT;
  `,
};

export class SqliteStudyReceipts implements StudyReceiptsPort {
  constructor(private readonly db: DatabaseSync) {}

  claim(person: string, id: string, at: string): boolean {
    const result = this.db
      .prepare(
        'INSERT OR IGNORE INTO study_review_receipts (person, id, at) VALUES (?, ?, ?)',
      )
      .run(person, id, at);
    return Number(result.changes) === 1;
  }

  release(person: string, id: string): void {
    this.db
      .prepare('DELETE FROM study_review_receipts WHERE person = ? AND id = ?')
      .run(person, id);
  }
}
