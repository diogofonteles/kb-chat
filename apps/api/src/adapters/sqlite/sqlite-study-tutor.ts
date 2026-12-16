import type { DatabaseSync } from 'node:sqlite';
import {
  answerSourceSchema,
  studyErrorKindSchema,
  studyTutorDetourSchema,
  studyTutorModeSchema,
  studyTutorStrategySchema,
} from '@kb-chat/contracts';
import { z } from 'zod';
import type { StudyKey } from '../../ports/study-store.js';
import {
  EMPTY_TUTOR_STATE,
  type NewTutorMessage,
  type StudyTutorPort,
  type TutorMessage,
  type TutorState,
} from '../../ports/study-tutor.js';

/** KBC-204: the tutor beside a lesson, in study.db (migration 6, ADR 0043 §11). */
export const STUDY_TUTOR_MIGRATION = {
  version: 6,
  name: 'tutor conversations and subjects proved known',
  sql: `
    CREATE TABLE study_tutor_messages (
      id INTEGER PRIMARY KEY,
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      node TEXT NOT NULL,
      message TEXT NOT NULL
    ) STRICT;
    CREATE INDEX study_tutor_messages_node ON study_tutor_messages (goal_id, node, id);
    CREATE TABLE study_tutor_state (
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      node TEXT NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (goal_id, node)
    ) STRICT;
    CREATE TABLE study_mastered (
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      node TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (goal_id, node)
    ) STRICT;
  `,
};

const messageSchema = z.object({
  role: z.enum(['person', 'tutor']),
  mode: studyTutorModeSchema,
  text: z.string(),
  strategy: studyTutorStrategySchema.nullable(),
  errorKind: studyErrorKindSchema.nullable(),
  reason: z.string().nullable(),
  detour: studyTutorDetourSchema.nullable(),
  sources: z.array(answerSourceSchema),
  at: z.string(),
});

const stateSchema = z.object({
  hints: z.number().int().nonnegative(),
  strategy: studyTutorStrategySchema.nullable(),
  detour: studyTutorDetourSchema.nullable(),
  check: z
    .object({
      questions: z.array(z.object({ body: z.string(), key: z.string() })),
      index: z.number().int().nonnegative(),
    })
    .nullable(),
});

const OF_PERSON =
  'JOIN study_goals g ON g.id = t.goal_id WHERE g.person = ? AND g.topic = ?';

export class SqliteStudyTutor implements StudyTutorPort {
  constructor(private readonly db: DatabaseSync) {}

  messages(key: StudyKey, node: string): TutorMessage[] {
    return this.db
      .prepare(
        `SELECT t.id, t.message FROM study_tutor_messages t ${OF_PERSON} AND t.node = ? ORDER BY t.id`,
      )
      .all(key.person, key.topic, node)
      .map((row) => ({
        id: Number(row['id']),
        ...messageSchema.parse(JSON.parse(String(row['message']))),
      }));
  }

  append(
    key: StudyKey,
    node: string,
    change: {
      readonly messages: readonly NewTutorMessage[];
      readonly state: TutorState;
      readonly before?: TutorState;
      readonly mastered?: string;
    },
  ): boolean {
    const goal = this.goalId(key);
    if (goal === null) return false;
    this.db.exec('BEGIN');
    try {
      const fresh =
        !change.before || same(this.state(key, node), change.before);
      if (fresh) this.write(goal, node, change);
      this.db.exec(fresh ? 'COMMIT' : 'ROLLBACK');
      return fresh;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private write(
    goal: number,
    node: string,
    change: {
      readonly messages: readonly NewTutorMessage[];
      readonly state: TutorState;
      readonly mastered?: string;
    },
  ): void {
    const insert = this.db.prepare(
      'INSERT INTO study_tutor_messages (goal_id, node, message) VALUES (?, ?, ?)',
    );
    for (const message of change.messages)
      insert.run(goal, node, JSON.stringify(message));
    this.db
      .prepare(
        `INSERT INTO study_tutor_state (goal_id, node, state) VALUES (?, ?, ?)
         ON CONFLICT (goal_id, node) DO UPDATE SET state = excluded.state`,
      )
      .run(goal, node, JSON.stringify(change.state));
    if (change.mastered) this.markMastered(goal, node, change.mastered);
  }

  private markMastered(goal: number, node: string, at: string): void {
    this.db
      .prepare(
        'INSERT INTO study_mastered (goal_id, node, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
      )
      .run(goal, node, at);
  }

  state(key: StudyKey, node: string): TutorState {
    const row = this.db
      .prepare(
        `SELECT t.state FROM study_tutor_state t ${OF_PERSON} AND t.node = ?`,
      )
      .get(key.person, key.topic, node);
    return row
      ? stateSchema.parse(JSON.parse(String(row['state'])))
      : EMPTY_TUTOR_STATE;
  }

  master(key: StudyKey, node: string, at: string): void {
    const goal = this.goalId(key);
    if (goal !== null) this.markMastered(goal, node, at);
  }

  mastered(key: StudyKey): ReadonlySet<string> {
    const rows = this.db
      .prepare(`SELECT t.node FROM study_mastered t ${OF_PERSON}`)
      .all(key.person, key.topic);
    return new Set(rows.map((row) => String(row['node'])));
  }

  private goalId(key: StudyKey): number | null {
    const row = this.db
      .prepare('SELECT id FROM study_goals WHERE person = ? AND topic = ?')
      .get(key.person, key.topic);
    return row ? Number(row['id']) : null;
  }
}

/** Two states are the same when they serialise the same (both read back through the schema). */
const same = (a: TutorState, b: TutorState): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
