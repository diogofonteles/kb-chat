import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  answerSourceSchema,
  studyActivityKindSchema,
  studyCorrectionSchema,
  type StudyCorrection,
  studyAnswersSchema,
  studyCardSchema,
  studyPathStoredEditSchema,
  studyPathOriginSchema,
  studyPathItemSchema,
  type StudyAnswers,
  type StudyGoal,
  type StudyPathStoredEdit,
} from '@kb-chat/contracts';
import { z } from 'zod';
import {
  STUDY_CARDS_MIGRATION,
  SqliteStudyCards,
} from './sqlite-study-cards.js';
import {
  SqliteStudyEvidence,
  STUDY_EVIDENCE_MIGRATION,
} from './sqlite-study-evidence.js';
import { SqliteStudyPlan, STUDY_PLAN_MIGRATION } from './sqlite-study-plan.js';
import {
  SqliteStudyCourse,
  STUDY_COURSE_MIGRATION,
} from './sqlite-study-course.js';
import {
  SqliteStudyReceipts,
  STUDY_RECEIPTS_MIGRATION,
} from './sqlite-study-receipts.js';
import {
  SqliteStudyTutor,
  STUDY_TUTOR_MIGRATION,
} from './sqlite-study-tutor.js';
import {
  INTERLEAVED_NODE,
  type StoredActivity,
  type StoredList,
} from '../../ports/study-store.js';
import type {
  StoredLesson,
  StoredPath,
  StoredProgress,
  StudyKey,
  StudyStorePort,
} from '../../ports/study-store.js';
import { applyMigrations } from './media-database.js';
import type { Migration } from './media-migrations.js';

/** study.db's schema (ADR 0043); a released migration is never edited. */
export const STUDY_MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'study goals, lessons and progress',
    sql: `
      CREATE TABLE study_goals (
        id INTEGER PRIMARY KEY,
        person TEXT NOT NULL,
        topic TEXT NOT NULL,
        answers TEXT NOT NULL,
        card TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (person, topic)
      ) STRICT;
      CREATE TABLE study_lessons (
        goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
        node TEXT NOT NULL,
        name TEXT NOT NULL,
        body TEXT NOT NULL,
        sources TEXT NOT NULL,
        engine TEXT NOT NULL,
        cost_usd REAL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (goal_id, node)
      ) STRICT;
      CREATE TABLE study_progress (
        goal_id INTEGER PRIMARY KEY REFERENCES study_goals (id) ON DELETE CASCADE,
        node TEXT NOT NULL,
        summary TEXT NOT NULL,
        comment TEXT NOT NULL,
        next_step TEXT NOT NULL,
        at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 2,
    name: 'collections where a master hid study mode',
    sql: `
      CREATE TABLE study_hidden (
        topic TEXT PRIMARY KEY,
        at TEXT NOT NULL
      ) STRICT;
    `,
  },
  {
    version: 3,
    name: 'study paths and the person edits of them',
    sql: `
      CREATE TABLE study_paths (
        goal_id INTEGER PRIMARY KEY REFERENCES study_goals (id) ON DELETE CASCADE,
        origin TEXT NOT NULL,
        items TEXT NOT NULL,
        docs TEXT NOT NULL,
        generated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE study_path_edits (
        goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        edit TEXT NOT NULL,
        PRIMARY KEY (goal_id, seq)
      ) STRICT;
    `,
  },
  {
    version: 4,
    name: 'lesson activities, corrections and the interleaved list',
    sql: `
      ALTER TABLE study_lessons ADD COLUMN activities TEXT NOT NULL DEFAULT '[]';
      CREATE TABLE study_closed (
        goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
        node TEXT NOT NULL,
        at TEXT NOT NULL,
        PRIMARY KEY (goal_id, node)
      ) STRICT;
      CREATE TABLE study_corrections (
        goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
        node TEXT NOT NULL,
        activity INTEGER NOT NULL,
        correction TEXT NOT NULL,
        PRIMARY KEY (goal_id, node, activity)
      ) STRICT;
      CREATE TABLE study_interleaved (
        goal_id INTEGER PRIMARY KEY REFERENCES study_goals (id) ON DELETE CASCADE,
        activities TEXT NOT NULL,
        sources TEXT NOT NULL,
        at TEXT NOT NULL
      ) STRICT;
    `,
  },
  STUDY_CARDS_MIGRATION,
  STUDY_TUTOR_MIGRATION,
  STUDY_EVIDENCE_MIGRATION,
  STUDY_PLAN_MIGRATION,
  STUDY_COURSE_MIGRATION,
  STUDY_RECEIPTS_MIGRATION,
];

const pathItemsSchema = z.array(studyPathItemSchema);
const pathDocsSchema = z.array(z.string());

const sourcesSchema = z.array(answerSourceSchema);
const activitiesSchema = z.array(
  z.object({
    id: z.number().int().nonnegative(),
    kind: studyActivityKindSchema,
    body: z.string(),
    key: z.string(),
    added: z.boolean().optional(),
  }),
);

export class SqliteStudyStore implements StudyStorePort {
  /** The review cards (KBC-203). */
  readonly cards: SqliteStudyCards;
  /** The tutor conversations (KBC-204). */
  readonly tutor: SqliteStudyTutor;
  readonly evidence: SqliteStudyEvidence;
  readonly plan: SqliteStudyPlan;
  readonly course: SqliteStudyCourse;
  readonly receipts: SqliteStudyReceipts;

  constructor(private readonly db: DatabaseSync) {
    this.cards = new SqliteStudyCards(db);
    this.tutor = new SqliteStudyTutor(db);
    this.evidence = new SqliteStudyEvidence(db);
    this.plan = new SqliteStudyPlan(db);
    this.course = new SqliteStudyCourse(db);
    this.receipts = new SqliteStudyReceipts(db);
  }

  goal(key: StudyKey): StudyGoal | null {
    const row = this.db
      .prepare(
        'SELECT answers, card, created_at, updated_at FROM study_goals WHERE person = ? AND topic = ?',
      )
      .get(key.person, key.topic);
    if (!row) return null;
    return {
      answers: studyAnswersSchema.parse(JSON.parse(String(row['answers']))),
      card: studyCardSchema.parse(JSON.parse(String(row['card']))),
      createdAt: String(row['created_at']),
      updatedAt: String(row['updated_at']),
    };
  }

  saveGoal(
    key: StudyKey,
    goal: { readonly answers: StudyAnswers; readonly card: readonly string[] },
    now: string,
  ): StudyGoal {
    this.db
      .prepare(
        `INSERT INTO study_goals (person, topic, answers, card, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (person, topic) DO UPDATE SET
           answers = excluded.answers, card = excluded.card, updated_at = excluded.updated_at`,
      )
      .run(
        key.person,
        key.topic,
        JSON.stringify(goal.answers),
        JSON.stringify(goal.card),
        now,
        now,
      );
    const saved = this.goal(key);
    if (!saved) throw new Error('study goal not saved');
    return saved;
  }

  deleteGoal(key: StudyKey): boolean {
    const result = this.db
      .prepare('DELETE FROM study_goals WHERE person = ? AND topic = ?')
      .run(key.person, key.topic);
    return Number(result.changes) > 0;
  }

  deleteLesson(key: StudyKey, node: string): void {
    // A lesson written again has other activities: their answers go with the old one.
    this.db.exec('BEGIN');
    try {
      for (const table of ['study_corrections', 'study_lessons'])
        this.db
          .prepare(
            `DELETE FROM ${table} WHERE node = ? AND goal_id =
               (SELECT id FROM study_goals WHERE person = ? AND topic = ?)`,
          )
          .run(node, key.person, key.topic);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  hidden(topic: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM study_hidden WHERE topic = ?')
        .get(topic) !== undefined
    );
  }

  setHidden(topic: string, hidden: boolean, now: string): void {
    if (hidden)
      this.db
        .prepare(
          'INSERT INTO study_hidden (topic, at) VALUES (?, ?) ON CONFLICT (topic) DO NOTHING',
        )
        .run(topic, now);
    else this.db.prepare('DELETE FROM study_hidden WHERE topic = ?').run(topic);
  }

  lesson(key: StudyKey, node: string): StoredLesson | null {
    const row = this.db
      .prepare(
        `SELECT l.node, l.name, l.body, l.sources, l.engine, l.cost_usd, l.created_at,
           l.activities
         FROM study_lessons l JOIN study_goals g ON g.id = l.goal_id
         WHERE g.person = ? AND g.topic = ? AND l.node = ?`,
      )
      .get(key.person, key.topic, node);
    if (!row) return null;
    const cost = row['cost_usd'];
    return {
      node: String(row['node']),
      name: String(row['name']),
      body: String(row['body']),
      sources: sourcesSchema.parse(JSON.parse(String(row['sources']))),
      engine: String(row['engine']),
      costUsd: cost === null ? null : Number(cost),
      createdAt: String(row['created_at']),
      activities: activitiesSchema.parse(JSON.parse(String(row['activities']))),
    };
  }

  lessonNodes(key: StudyKey): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        `SELECT l.node FROM study_lessons l JOIN study_goals g ON g.id = l.goal_id
         WHERE g.person = ? AND g.topic = ?`,
      )
      .all(key.person, key.topic);
    return new Set(rows.map((row) => String(row['node'])));
  }

  saveLesson(key: StudyKey, lesson: StoredLesson): StoredLesson {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study lesson without a goal');
    this.db
      .prepare(
        `INSERT INTO study_lessons (goal_id, node, name, body, sources, engine, cost_usd, created_at,
           activities)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (goal_id, node) DO NOTHING`,
      )
      .run(
        goal,
        lesson.node,
        lesson.name,
        lesson.body,
        JSON.stringify(lesson.sources),
        lesson.engine,
        lesson.costUsd,
        lesson.createdAt,
        JSON.stringify(activitiesSchema.parse(lesson.activities)),
      );
    return this.lesson(key, lesson.node) ?? lesson;
  }

  progress(key: StudyKey): StoredProgress | null {
    const row = this.db
      .prepare(
        `SELECT p.node, p.summary, p.comment, p.next_step, p.at
         FROM study_progress p JOIN study_goals g ON g.id = p.goal_id
         WHERE g.person = ? AND g.topic = ?`,
      )
      .get(key.person, key.topic);
    if (!row) return null;
    return {
      node: String(row['node']),
      summary: String(row['summary']),
      comment: String(row['comment']),
      nextStep: String(row['next_step']),
      at: String(row['at']),
    };
  }

  saveProgress(key: StudyKey, progress: StoredProgress): void {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study progress without a goal');
    this.db
      .prepare(
        `INSERT INTO study_progress (goal_id, node, summary, comment, next_step, at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (goal_id) DO UPDATE SET
           node = excluded.node, summary = excluded.summary, comment = excluded.comment,
           next_step = excluded.next_step, at = excluded.at`,
      )
      .run(
        goal,
        progress.node,
        progress.summary,
        progress.comment,
        progress.nextStep,
        progress.at,
      );
  }

  path(key: StudyKey): StoredPath | null {
    const row = this.db
      .prepare(
        `SELECT p.origin, p.items, p.docs, p.generated_at
         FROM study_paths p JOIN study_goals g ON g.id = p.goal_id
         WHERE g.person = ? AND g.topic = ?`,
      )
      .get(key.person, key.topic);
    if (!row) return null;
    return {
      origin: studyPathOriginSchema.parse(row['origin']),
      items: pathItemsSchema.parse(JSON.parse(String(row['items']))),
      docs: pathDocsSchema.parse(JSON.parse(String(row['docs']))),
      generatedAt: String(row['generated_at']),
    };
  }

  savePath(key: StudyKey, path: StoredPath): void {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study path without a goal');
    // Read back through the same schemas: what cannot be read is never written (I1).
    const items = pathItemsSchema.parse(path.items);
    const docs = pathDocsSchema.parse(path.docs);
    this.db
      .prepare(
        `INSERT INTO study_paths (goal_id, origin, items, docs, generated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (goal_id) DO UPDATE SET origin = excluded.origin,
           items = excluded.items, docs = excluded.docs, generated_at = excluded.generated_at`,
      )
      .run(
        goal,
        studyPathOriginSchema.parse(path.origin),
        JSON.stringify(items),
        JSON.stringify(docs),
        path.generatedAt,
      );
  }

  pathEdits(key: StudyKey): StudyPathStoredEdit[] {
    const rows = this.db
      .prepare(
        `SELECT e.edit FROM study_path_edits e JOIN study_goals g ON g.id = e.goal_id
         WHERE g.person = ? AND g.topic = ? ORDER BY e.seq`,
      )
      .all(key.person, key.topic);
    return rows.map((row) =>
      studyPathStoredEditSchema.parse(JSON.parse(String(row['edit']))),
    );
  }

  addPathEdit(key: StudyKey, edit: StudyPathStoredEdit): void {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study path edit without a goal');
    // What cannot be read back is never written (R2-2).
    const valid = studyPathStoredEditSchema.parse(edit);
    this.db
      .prepare(
        `INSERT INTO study_path_edits (goal_id, seq, edit)
         VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM study_path_edits WHERE goal_id = ?), ?)`,
      )
      .run(goal, goal, JSON.stringify(valid));
  }

  addActivities(
    key: StudyKey,
    node: string,
    adding: {
      readonly activities: readonly StoredActivity[];
      readonly max: number;
    },
  ): boolean {
    const { activities, max } = adding;
    // Read and written with nothing in between: two requests at once never share an id.
    const lesson = this.lesson(key, node);
    const goal = this.goalId(key);
    if (!lesson || goal === null)
      throw new Error('study activities without a lesson');
    const first = lesson.activities.length;
    if (first + activities.length > max) return false;
    const all = activitiesSchema.parse([
      ...lesson.activities,
      ...activities.map((one, at) => ({ ...one, id: first + at })),
    ]);
    this.db
      .prepare(
        'UPDATE study_lessons SET activities = ? WHERE goal_id = ? AND node = ?',
      )
      .run(JSON.stringify(all), goal, node);
    return true;
  }

  /** A subject studied stays studied when its lesson is written again (KBC-202 BR-1). */
  closeLesson(key: StudyKey, node: string, at: string): void {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study close without a goal');
    this.db
      .prepare(
        `INSERT INTO study_closed (goal_id, node, at) VALUES (?, ?, ?)
         ON CONFLICT (goal_id, node) DO NOTHING`,
      )
      .run(goal, node, at);
  }

  closedNodes(key: StudyKey): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        `SELECT c.node FROM study_closed c JOIN study_goals g ON g.id = c.goal_id
         WHERE g.person = ? AND g.topic = ? ORDER BY c.at, c.node`,
      )
      .all(key.person, key.topic);
    return new Set(rows.map((row) => String(row['node'])));
  }

  corrections(key: StudyKey, node: string): StudyCorrection[] {
    const rows = this.db
      .prepare(
        `SELECT c.correction FROM study_corrections c JOIN study_goals g ON g.id = c.goal_id
         WHERE g.person = ? AND g.topic = ? AND c.node = ? ORDER BY c.activity`,
      )
      .all(key.person, key.topic, node);
    return rows.map((row) =>
      studyCorrectionSchema.parse(JSON.parse(String(row['correction']))),
    );
  }

  saveCorrection(
    key: StudyKey,
    node: string,
    correction: StudyCorrection,
  ): void {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study correction without a goal');
    const valid = studyCorrectionSchema.parse(correction);
    this.db
      .prepare(
        `INSERT INTO study_corrections (goal_id, node, activity, correction) VALUES (?, ?, ?, ?)
         ON CONFLICT (goal_id, node, activity) DO UPDATE SET correction = excluded.correction`,
      )
      .run(goal, node, valid.activity, JSON.stringify(valid));
  }

  interleaved(key: StudyKey): StoredList | null {
    const row = this.db
      .prepare(
        `SELECT i.activities, i.sources, i.at FROM study_interleaved i
         JOIN study_goals g ON g.id = i.goal_id WHERE g.person = ? AND g.topic = ?`,
      )
      .get(key.person, key.topic);
    if (!row) return null;
    return {
      activities: activitiesSchema.parse(JSON.parse(String(row['activities']))),
      sources: sourcesSchema.parse(JSON.parse(String(row['sources']))),
      at: String(row['at']),
    };
  }

  saveInterleaved(key: StudyKey, list: StoredList): void {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study list without a goal');
    const activities = activitiesSchema.parse(list.activities);
    const sources = sourcesSchema.parse(list.sources);
    this.db
      .prepare('DELETE FROM study_corrections WHERE goal_id = ? AND node = ?')
      .run(goal, INTERLEAVED_NODE);
    this.db
      .prepare(
        `INSERT INTO study_interleaved (goal_id, activities, sources, at) VALUES (?, ?, ?, ?)
         ON CONFLICT (goal_id) DO UPDATE SET activities = excluded.activities,
           sources = excluded.sources, at = excluded.at`,
      )
      .run(goal, JSON.stringify(activities), JSON.stringify(sources), list.at);
  }

  private goalId(key: StudyKey): number | null {
    const row = this.db
      .prepare('SELECT id FROM study_goals WHERE person = ? AND topic = ?')
      .get(key.person, key.topic);
    return row ? Number(row['id']) : null;
  }
}

/**
 * Opens study.db (ADR 0043) as media.db is opened: WAL, foreign keys (a goal's lessons and
 * progress go with it), a busy timeout for the backup's snapshot, then its migrations.
 */
export function openStudyStore(path: string): SqliteStudyStore {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA synchronous = NORMAL');
    applyMigrations(db, STUDY_MIGRATIONS);
    return new SqliteStudyStore(db);
  } catch (err) {
    db.close();
    throw err;
  }
}
