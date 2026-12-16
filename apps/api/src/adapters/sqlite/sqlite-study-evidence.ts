import type { DatabaseSync } from 'node:sqlite';
import {
  studyEvidenceKindSchema,
  studyMasterySchema,
  studySupportSchema,
  type StudyMastery,
} from '@kb-chat/contracts';
import { z } from 'zod';
import type {
  NewEvidence,
  StoredDiagnostic,
  StoredEvidence,
  StudyEvidencePort,
} from '../../ports/study-evidence.js';
import type { StudyKey } from '../../ports/study-store.js';

/** KBC-205: evidence per subject, states set by hand and the diagnostic (migration 7). */
export const STUDY_EVIDENCE_MIGRATION = {
  version: 7,
  name: 'evidence, states set by hand and the initial diagnostic',
  sql: `
    CREATE TABLE study_evidence (
      id INTEGER PRIMARY KEY,
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      node TEXT NOT NULL,
      kind TEXT NOT NULL,
      right INTEGER NOT NULL,
      support TEXT NOT NULL,
      at TEXT NOT NULL,
      note TEXT
    ) STRICT;
    CREATE INDEX study_evidence_goal ON study_evidence (goal_id, node);
    CREATE TABLE study_mastery_set (
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      node TEXT NOT NULL,
      mastery TEXT NOT NULL,
      PRIMARY KEY (goal_id, node)
    ) STRICT;
    CREATE TABLE study_diagnostic (
      goal_id INTEGER PRIMARY KEY REFERENCES study_goals (id) ON DELETE CASCADE,
      diagnostic TEXT NOT NULL
    ) STRICT;
  `,
};

const diagnosticSchema = z.object({
  questions: z.array(
    z.object({
      node: z.string(),
      name: z.string(),
      body: z.string(),
      key: z.string(),
    }),
  ),
  index: z.number().int().nonnegative(),
  results: z.record(
    z.string(),
    z.object({
      right: z.number().int(),
      wrong: z.number().int(),
      last: z.boolean(),
    }),
  ),
});

const OF_PERSON =
  'JOIN study_goals g ON g.id = t.goal_id WHERE g.person = ? AND g.topic = ?';

export class SqliteStudyEvidence implements StudyEvidencePort {
  constructor(private readonly db: DatabaseSync) {}

  add(key: StudyKey, evidence: NewEvidence): void {
    const goal = this.goalId(key);
    if (goal === null) return;
    this.db
      .prepare(
        'INSERT INTO study_evidence (goal_id, node, kind, right, support, at, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        goal,
        evidence.node,
        evidence.kind,
        evidence.right ? 1 : 0,
        evidence.support,
        evidence.at,
        evidence.note ?? null,
      );
  }

  all(key: StudyKey): StoredEvidence[] {
    return this.db
      .prepare(
        `SELECT t.node, t.kind, t.right, t.support, t.at, t.note FROM study_evidence t ${OF_PERSON} ORDER BY t.id`,
      )
      .all(key.person, key.topic)
      .map((row) => ({
        node: String(row['node']),
        kind: studyEvidenceKindSchema.parse(row['kind']),
        right: row['right'] === 1,
        support: studySupportSchema.parse(row['support']),
        at: String(row['at']),
        note: row['note'] === null ? null : String(row['note']),
      }));
  }

  adjust(key: StudyKey, node: string, mastery: StudyMastery | null): void {
    const goal = this.goalId(key);
    if (goal === null) return;
    if (mastery === null) {
      this.db
        .prepare('DELETE FROM study_mastery_set WHERE goal_id = ? AND node = ?')
        .run(goal, node);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO study_mastery_set (goal_id, node, mastery) VALUES (?, ?, ?)
         ON CONFLICT (goal_id, node) DO UPDATE SET mastery = excluded.mastery`,
      )
      .run(goal, node, mastery);
  }

  adjustments(key: StudyKey): ReadonlyMap<string, StudyMastery> {
    const rows = this.db
      .prepare(`SELECT t.node, t.mastery FROM study_mastery_set t ${OF_PERSON}`)
      .all(key.person, key.topic);
    return new Map(
      rows.map((row) => [
        String(row['node']),
        studyMasterySchema.parse(row['mastery']),
      ]),
    );
  }

  diagnostic(key: StudyKey): StoredDiagnostic | null {
    const row = this.db
      .prepare(`SELECT t.diagnostic FROM study_diagnostic t ${OF_PERSON}`)
      .get(key.person, key.topic);
    return row
      ? diagnosticSchema.parse(JSON.parse(String(row['diagnostic'])))
      : null;
  }

  saveDiagnostic(
    key: StudyKey,
    diagnostic: StoredDiagnostic,
    before?: StoredDiagnostic | null,
  ): boolean {
    const goal = this.goalId(key);
    if (goal === null) return false;
    this.db.exec('BEGIN');
    try {
      const fresh =
        before === undefined ||
        JSON.stringify(this.diagnostic(key)) === JSON.stringify(before);
      if (fresh) this.writeDiagnostic(goal, diagnostic);
      this.db.exec(fresh ? 'COMMIT' : 'ROLLBACK');
      return fresh;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private writeDiagnostic(goal: number, diagnostic: StoredDiagnostic): void {
    this.db
      .prepare(
        `INSERT INTO study_diagnostic (goal_id, diagnostic) VALUES (?, ?)
         ON CONFLICT (goal_id) DO UPDATE SET diagnostic = excluded.diagnostic`,
      )
      .run(goal, JSON.stringify(diagnostic));
  }

  private goalId(key: StudyKey): number | null {
    const row = this.db
      .prepare('SELECT id FROM study_goals WHERE person = ? AND topic = ?')
      .get(key.person, key.topic);
    return row ? Number(row['id']) : null;
  }
}
