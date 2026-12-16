import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../app-error.js';
import type { LlmPort } from '../../ports/llm.js';
import type { SpendService } from '../spend/index.js';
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

/** pdf.js takes the buffer it is given: a new copy per read. */
const matriz = () =>
  new Uint8Array(
    readFileSync(
      join(import.meta.dirname, '../../../test/fixtures/course/matriz.pdf'),
    ),
  );

/** A model that answers one discipline, or fails after its first token. */
function fakeAi(options: { fail?: boolean; capReached?: boolean } = {}) {
  const calls = { stream: 0, recorded: [] as { interrupted: boolean }[] };
  const llm = {
    model: 'fake',
    billing: 'per-token',
    configured: () => true,
    price: async () => ({ input: 1e-6, output: 1e-6 }),
    balance: async () => null,
    async *stream() {
      calls.stream += 1;
      yield { type: 'token', text: '1 | Bioquímica | ' } as const;
      if (options.fail) throw new Error('provider down');
    },
  } as unknown as LlmPort;
  const spend = {
    estimate: async () => 0.01,
    guard: async () => {
      if (options.capReached)
        throw new AppError('DAILY_CAP_REACHED', 'Daily AI spend cap reached');
    },
    costOf: async () => 0.001,
    record: async (one: { interrupted: boolean }) => {
      calls.recorded.push(one);
    },
  } as unknown as SpendService;
  return { ai: { llm, spend, signal: new AbortController().signal }, calls };
}

describe('reading a curriculum (KBC-207 review)', () => {
  it('AC-8 of ADR 0016: the daily cap refuses before the model, and the reading waits for another try', async () => {
    const { courses } = book({ now: '2026-12-16T13:00:00.000Z' });
    const capped = fakeAi({ capReached: true });
    const { id } = await courses.read('p-1', matriz(), capped.ai);
    await expect(
      courses.propose('p-1', { id, semester: 1 }, capped.ai),
    ).rejects.toMatchObject({ code: 'DAILY_CAP_REACHED' });
    expect(capped.calls.stream).toBe(0);
    const open = fakeAi();
    await expect(
      courses.propose('p-1', { id, semester: 1 }, open.ai),
    ).resolves.toMatchObject({ disciplines: [{ name: 'Bioquímica' }] });
  });

  it('R1-03: a call cut short still counts in the spend, as interrupted', async () => {
    const { courses } = book({ now: '2026-12-16T13:00:00.000Z' });
    const failing = fakeAi({ fail: true });
    const { id } = await courses.read('p-1', matriz(), failing.ai);
    await expect(
      courses.propose('p-1', { id, semester: 1 }, failing.ai),
    ).rejects.toThrow('provider down');
    expect(failing.calls.recorded).toEqual([
      expect.objectContaining({ interrupted: true }),
    ]);
  });

  it('R1-08: two calls with one reading pay once; another person never uses it', async () => {
    const { courses } = book({ now: '2026-12-16T13:00:00.000Z' });
    const { ai, calls } = fakeAi();
    const { id } = await courses.read('p-1', matriz(), ai);
    await expect(
      courses.propose('p-2', { id, semester: 1 }, ai),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const both = await Promise.allSettled([
      courses.propose('p-1', { id, semester: 1 }, ai),
      courses.propose('p-1', { id, semester: 1 }, ai),
    ]);
    expect(both.map((one) => one.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(calls.stream).toBe(1);
  });
});
