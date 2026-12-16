import type { DatabaseSync } from 'node:sqlite';
import {
  studyAvailabilitySchema,
  type StudyAvailability,
  type StudyPlanKind,
} from '@kb-chat/contracts';
import type {
  StoredAvailability,
  StoredTiming,
  StudyPlanPort,
} from '../../ports/study-plan.js';
import type { StudyKey } from '../../ports/study-store.js';

/** KBC-206: the week's availability and the measured activities (migration 8). */
export const STUDY_PLAN_MIGRATION = {
  version: 8,
  name: 'availability per week and measured activities',
  sql: `
    CREATE TABLE study_availability (
      goal_id INTEGER PRIMARY KEY REFERENCES study_goals (id) ON DELETE CASCADE,
      availability TEXT NOT NULL,
      since TEXT NOT NULL
    ) STRICT;
    CREATE TABLE study_timings (
      id INTEGER PRIMARY KEY,
      goal_id INTEGER NOT NULL REFERENCES study_goals (id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      minutes REAL NOT NULL,
      at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX study_timings_goal ON study_timings (goal_id, id);
  `,
};

const OF_PERSON =
  'JOIN study_goals g ON g.id = t.goal_id WHERE g.person = ? AND g.topic = ?';

export class SqliteStudyPlan implements StudyPlanPort {
  constructor(private readonly db: DatabaseSync) {}

  availability(key: StudyKey): StoredAvailability | null {
    const row = this.db
      .prepare(
        `SELECT t.availability, t.since FROM study_availability t ${OF_PERSON}`,
      )
      .get(key.person, key.topic);
    return row
      ? {
          availability: studyAvailabilitySchema.parse(
            JSON.parse(String(row['availability'])),
          ),
          since: String(row['since']),
        }
      : null;
  }

  saveAvailability(
    key: StudyKey,
    week: { readonly availability: StudyAvailability; readonly at: string },
  ): boolean {
    const goal = this.goalId(key);
    if (goal === null) return false;
    this.db
      .prepare(
        `INSERT INTO study_availability (goal_id, availability, since) VALUES (?, ?, ?)
         ON CONFLICT (goal_id) DO UPDATE SET availability = excluded.availability`,
      )
      .run(goal, JSON.stringify(week.availability), week.at);
    return true;
  }

  timings(key: StudyKey): readonly StoredTiming[] {
    return this.db
      .prepare(
        `SELECT t.kind, t.minutes, t.at FROM study_timings t ${OF_PERSON} ORDER BY t.id`,
      )
      .all(key.person, key.topic)
      .map((row) => ({
        kind: String(row['kind']) as StudyPlanKind,
        minutes: Number(row['minutes']),
        at: String(row['at']),
      }));
  }

  addTiming(key: StudyKey, timing: StoredTiming): boolean {
    const goal = this.goalId(key);
    if (goal === null) return false;
    this.db
      .prepare(
        'INSERT INTO study_timings (goal_id, kind, minutes, at) VALUES (?, ?, ?, ?)',
      )
      .run(goal, timing.kind, timing.minutes, timing.at);
    return true;
  }

  closedAt(key: StudyKey): ReadonlyMap<string, string> {
    const rows = this.db
      .prepare(
        `SELECT t.node, t.at FROM study_closed t ${OF_PERSON} ORDER BY t.at, t.node`,
      )
      .all(key.person, key.topic);
    return new Map(rows.map((row) => [String(row['node']), String(row['at'])]));
  }

  private goalId(key: StudyKey): number | null {
    const row = this.db
      .prepare('SELECT id FROM study_goals WHERE person = ? AND topic = ?')
      .get(key.person, key.topic);
    return row ? Number(row['id']) : null;
  }
}
