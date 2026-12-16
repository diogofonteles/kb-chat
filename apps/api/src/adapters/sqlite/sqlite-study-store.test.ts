import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { StoredLesson, StudyKey } from '../../ports/study-store.js';
import { openStudyStore } from './sqlite-study-store.js';

const AT = '2026-12-16T10:00:00.000Z';
const KEY: StudyKey = { person: 'ana', topic: 'bioquimica' };
const ANSWERS = {
  purpose: 'prova',
  deadline: '',
  start: '',
  materials: '',
  examDate: '',
};

const lesson = (costUsd: number | null): StoredLesson => ({
  node: 'glicolise',
  name: 'Glicólise',
  body: 'A glicólise [1].',
  sources: [],
  engine: 'stub',
  costUsd,
  createdAt: AT,
  activities: [],
});

describe('study.db store (ADR 0043)', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('refuses what belongs to a goal while there is no goal', () => {
    const store = openStudyStore(':memory:');
    expect(() => store.saveLesson(KEY, lesson(null))).toThrow('without a goal');
    expect(() =>
      store.saveProgress(KEY, {
        node: 'n',
        summary: 's',
        comment: 'c',
        nextStep: 'x',
        at: AT,
      }),
    ).toThrow('without a goal');
    expect(() =>
      store.savePath(KEY, {
        origin: 'map',
        items: [],
        docs: [],
        generatedAt: AT,
      }),
    ).toThrow('without a goal');
    expect(() => store.addPathEdit(KEY, { kind: 'remove', node: 'n' })).toThrow(
      'without a goal',
    );
    expect(store.lesson(KEY, 'glicolise')).toBeNull();
    expect(store.progress(KEY)).toBeNull();
    expect(store.path(KEY)).toBeNull();
    expect(store.pathEdits(KEY)).toEqual([]);
  });

  it('keeps a lesson with no cost and one with a cost', () => {
    const store = openStudyStore(':memory:');
    store.saveGoal(KEY, { answers: ANSWERS, card: ['a', 'b', 'c'] }, AT);
    expect(store.saveLesson(KEY, lesson(null)).costUsd).toBeNull();
    store.deleteLesson(KEY, 'glicolise');
    expect(store.saveLesson(KEY, lesson(0.004)).costUsd).toBe(0.004);
  });

  it('R2-2: an edit that could not be read back is refused, not written', () => {
    const store = openStudyStore(':memory:');
    store.saveGoal(KEY, { answers: ANSWERS, card: ['a', 'b', 'c'] }, AT);
    expect(() =>
      store.addPathEdit(KEY, { kind: 'add', node: 'x', name: '' }),
    ).toThrow();
    expect(store.pathEdits(KEY)).toEqual([]);
  });

  it('opens a file in a folder it creates, and closes it when a migration fails', () => {
    dir = mkdtempSync(join(tmpdir(), 'kbchat-study-db-'));
    const store = openStudyStore(join(dir, 'state', 'study.db'));
    expect(store.hidden('bioquimica')).toBe(false);
    const broken = join(dir, 'broken.db');
    writeFileSync(broken, 'not a database');
    expect(() => openStudyStore(broken)).toThrow();
  });
});
