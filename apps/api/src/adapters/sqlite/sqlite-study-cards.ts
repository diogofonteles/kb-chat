import type { DatabaseSync } from 'node:sqlite';
import {
  studyCardSourceSchema,
  studyReviewKindSchema,
} from '@kb-chat/contracts';
import { z } from 'zod';
import type {
  CardChange,
  NewCard,
  Schedule,
  StoredCard,
  StudyCardsPort,
} from '../../ports/study-cards.js';
import type { StudyKey } from '../../ports/study-store.js';

/** KBC-203: the review cards in study.db (migration 5, ADR 0043 §10). */
export const STUDY_CARDS_MIGRATION = {
  version: 5,
  name: 'review cards scheduled by FSRS',
  sql: `
    CREATE TABLE study_cards (
      id INTEGER PRIMARY KEY,
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      node TEXT,
      subject TEXT NOT NULL,
      kind TEXT NOT NULL,
      origin TEXT NOT NULL,
      origin_key TEXT,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      source TEXT,
      docs TEXT NOT NULL DEFAULT '[]',
      due TEXT NOT NULL,
      schedule TEXT NOT NULL,
      suspended INTEGER NOT NULL DEFAULT 0,
      UNIQUE (goal_id, origin_key)
    ) STRICT;
    CREATE INDEX study_cards_due ON study_cards (goal_id, suspended, due);
    -- AC-5: what a deleted card came from, so the same lesson or error never makes it again.
    CREATE TABLE study_cards_gone (
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      origin_key TEXT NOT NULL,
      PRIMARY KEY (goal_id, origin_key)
    ) STRICT;
  `,
};

const scheduleSchema = z.object({
  due: z.string(),
  stability: z.number(),
  difficulty: z.number(),
  scheduledDays: z.number(),
  learningSteps: z.number(),
  reps: z.number().int(),
  lapses: z.number().int(),
  state: z.number().int(),
  lastReview: z.string().nullable(),
});

const docsSchema = z.array(z.string());

const COLUMNS = `c.id, c.node, c.subject, c.kind, c.origin, c.front, c.back, c.source,
  c.docs, c.schedule, c.suspended`;
const OF_PERSON = `JOIN study_goals g ON g.id = c.goal_id WHERE g.person = ? AND g.topic = ?`;

/** A card, unless its lesson or error already gave one, or gave one that was deleted (AC-5). */
const INSERT_CARD = `INSERT INTO study_cards (goal_id, node, subject, kind, origin, origin_key, front,
    back, source, docs, due, schedule)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE NOT EXISTS (SELECT 1 FROM study_cards_gone WHERE goal_id = ? AND origin_key = ?)
  ON CONFLICT (goal_id, origin_key) DO NOTHING RETURNING id`;

export class SqliteStudyCards implements StudyCardsPort {
  constructor(private readonly db: DatabaseSync) {}

  add(
    key: StudyKey,
    cards: readonly { readonly card: NewCard; readonly schedule: Schedule }[],
  ): StoredCard[] {
    const goal = this.goalId(key);
    if (goal === null) throw new Error('study cards without a goal');
    this.db.exec('BEGIN');
    let ids: number[];
    try {
      ids = cards.flatMap((one) => this.insert(goal, one) ?? []);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return ids.flatMap((id) => this.card(key, id) ?? []);
  }

  private insert(
    goal: number,
    { card, schedule }: { readonly card: NewCard; readonly schedule: Schedule },
  ): number | null {
    const row = this.db
      .prepare(INSERT_CARD)
      .get(
        goal,
        card.node,
        card.subject,
        card.kind,
        card.origin,
        card.originKey,
        card.front,
        card.back,
        card.source && JSON.stringify(card.source),
        JSON.stringify(card.docs),
        schedule.due,
        JSON.stringify(schedule),
        goal,
        card.originKey,
      );
    return row ? Number(row['id']) : null;
  }

  all(key: StudyKey): StoredCard[] {
    return this.rows(
      `SELECT ${COLUMNS} FROM study_cards c ${OF_PERSON} ORDER BY c.id`,
      [key.person, key.topic],
    );
  }

  due(key: StudyKey, now: string): StoredCard[] {
    return this.rows(
      `SELECT ${COLUMNS} FROM study_cards c ${OF_PERSON}
         AND c.suspended = 0 AND c.due <= ? ORDER BY c.due, c.id`,
      [key.person, key.topic, now],
    );
  }

  count(key: StudyKey): number {
    const row = this.db
      .prepare(`SELECT count(*) AS n FROM study_cards c ${OF_PERSON}`)
      .get(key.person, key.topic);
    return Number(row?.['n'] ?? 0);
  }

  card(key: StudyKey, id: number): StoredCard | null {
    return (
      this.rows(
        `SELECT ${COLUMNS} FROM study_cards c ${OF_PERSON} AND c.id = ?`,
        [key.person, key.topic, id],
      )[0] ?? null
    );
  }

  change(key: StudyKey, id: number, change: CardChange): StoredCard | null {
    const current = this.card(key, id);
    if (!current) return null;
    const schedule = change.schedule ?? current.schedule;
    this.db
      .prepare(
        `UPDATE study_cards SET front = ?, back = ?, suspended = ?, due = ?, schedule = ?
         WHERE id = ?`,
      )
      .run(
        change.front ?? current.front,
        change.back ?? current.back,
        (change.suspended ?? current.suspended) ? 1 : 0,
        schedule.due,
        JSON.stringify(scheduleSchema.parse(schedule)),
        id,
      );
    return this.card(key, id);
  }

  remove(key: StudyKey, id: number): boolean {
    const row = this.db
      .prepare(
        `SELECT c.goal_id, c.origin_key FROM study_cards c ${OF_PERSON} AND c.id = ?`,
      )
      .get(key.person, key.topic, id);
    if (!row) return false;
    this.db.exec('BEGIN');
    try {
      if (row['origin_key'] !== null)
        this.db
          .prepare(
            'INSERT OR IGNORE INTO study_cards_gone (goal_id, origin_key) VALUES (?, ?)',
          )
          .run(Number(row['goal_id']), String(row['origin_key']));
      this.db.prepare('DELETE FROM study_cards WHERE id = ?').run(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return true;
  }

  capDue(key: StudyKey, limit: string): void {
    const goal = this.goalId(key);
    if (goal === null) return;
    this.db
      .prepare(
        `UPDATE study_cards SET due = ?, schedule = json_set(schedule, '$.due', ?)
         WHERE goal_id = ? AND due > ?`,
      )
      .run(limit, limit, goal, limit);
  }

  private rows(sql: string, params: (string | number)[]): StoredCard[] {
    return this.db
      .prepare(sql)
      .all(...params)
      .map((row) => ({
        id: Number(row['id']),
        node: row['node'] === null ? null : String(row['node']),
        subject: String(row['subject']),
        kind: studyReviewKindSchema.parse(row['kind']),
        origin: z.enum(['lesson', 'error', 'own']).parse(row['origin']),
        front: String(row['front']),
        back: String(row['back']),
        source:
          row['source'] === null
            ? null
            : studyCardSourceSchema.parse(JSON.parse(String(row['source']))),
        docs: docsSchema.parse(JSON.parse(String(row['docs']))),
        schedule: scheduleSchema.parse(JSON.parse(String(row['schedule']))),
        suspended: Number(row['suspended']) === 1,
      }));
  }

  private goalId(key: StudyKey): number | null {
    const row = this.db
      .prepare('SELECT id FROM study_goals WHERE person = ? AND topic = ?')
      .get(key.person, key.topic);
    return row ? Number(row['id']) : null;
  }
}
