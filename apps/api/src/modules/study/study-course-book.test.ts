import { describe, expect, it } from 'vitest';
import { memoryStudyStore } from '../../../test/study-factories.js';
import type { LevelView } from '../../ports/level-view.js';
import { StudyCourseBook, type CourseViewer } from './study-course-book.js';

const VIEW = {} as LevelView;

function book(clock: { now: string }) {
  const store = memoryStudyStore();
  const courses = new StudyCourseBook({
    store,
    now: () => clock.now,
    titleOf: (topic) => topic,
    hidden: () => false,
    ensureGoal: async () => undefined,
    glance: async () => null,
  });
  const viewer: CourseViewer = {
    person: 'p-1',
    sees: () => true,
    viewOf: () => VIEW,
    topics: () => [],
  };
  return { courses, viewer };
}

const grid = (date: string) => ({
  name: '',
  semester: 1,
  blocks: [],
  disciplines: [
    {
      key: 'a',
      name: 'A',
      semester: 1,
      status: 'current' as const,
      requires: [],
      topic: null,
      weight: 1,
      deadlines: [{ kind: 'exam' as const, date, title: '' }],
    },
  ],
});

describe('StudyCourseBook (KBC-207)', () => {
  it('BR-3: an exam saved ahead stays when its day has passed; a new past one is refused', async () => {
    const clock = { now: '2026-12-16T13:00:00.000Z' };
    const { courses, viewer } = book(clock);
    await courses.save(viewer, grid('2026-12-18'));
    clock.now = '2026-12-21T13:00:00.000Z';
    await expect(
      courses.save(viewer, grid('2026-12-18')),
    ).resolves.toBeTruthy();
    await expect(
      courses.save(viewer, grid('2026-12-20')),
    ).rejects.toMatchObject({ code: 'STUDY_DEADLINE_PAST' });
  });

  it('an exam today is still ahead in Recife, late at night in UTC', async () => {
    // 22 Dec 01:00 UTC is 21 Dec 22:00 in Recife.
    const { courses, viewer } = book({ now: '2026-12-22T01:00:00.000Z' });
    await expect(
      courses.save(viewer, grid('2026-12-21')),
    ).resolves.toBeTruthy();
  });
});
