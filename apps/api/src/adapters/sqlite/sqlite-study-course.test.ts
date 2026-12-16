import { describe, expect, it } from 'vitest';
import { openStudyStore } from './sqlite-study-store.js';

const COURSE = {
  name: 'Nutrição',
  semester: 4,
  blocks: [],
  disciplines: [
    {
      key: 'bioquimica',
      name: 'Bioquímica',
      semester: 2,
      status: 'done' as const,
      requires: [],
      topic: 'bioquimica',
      weight: 2,
      deadlines: [{ kind: 'exam' as const, date: '2026-12-20', title: 'P1' }],
    },
  ],
};

describe('SqliteStudyCourse (KBC-207)', () => {
  it('keeps one grid per person, replaced whole, and nobody else reads it', () => {
    const store = openStudyStore(':memory:');
    expect(store.course.course('p-1')).toBeNull();
    store.course.saveCourse('p-1', COURSE, '2026-12-16T12:00:00.000Z');
    store.course.saveCourse(
      'p-1',
      { ...COURSE, semester: 5 },
      '2026-12-16T13:00:00.000Z',
    );
    expect(store.course.course('p-1')).toEqual({
      course: { ...COURSE, semester: 5 },
      updatedAt: '2026-12-16T13:00:00.000Z',
    });
    expect(store.course.course('p-2')).toBeNull();
  });
});
