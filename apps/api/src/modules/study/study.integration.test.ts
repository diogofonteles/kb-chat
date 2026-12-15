import { signedInApp } from '../../../test/auth-factories.js';
import {
  researchEventSchema,
  studyLessonSchema,
  studyStateSchema,
  type ResearchEvent,
} from '@kb-chat/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { FIXTURE_VAULT } from '../../../test/fixture-paths.js';
import { FsVaultAdapter } from '../../adapters/fs-vault-adapter.js';
import { MemorySpendLedger } from '../../adapters/memory-spend-ledger.js';
import { StubLlmAdapter } from '../../adapters/stub-llm-adapter.js';
import { loadConfig } from '../../config.js';
import { createLogger } from '../../logger.js';
import { createSearchIndex } from '../../search-index-factory.js';

const HOST: Record<string, string> = { host: 'localhost' };
const STUDY = '/api/v1/topics/hermetismo/study';
let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start() {
  const config = loadConfig({
    KB_VAULT: FIXTURE_VAULT,
    KB_CHAT_SEARCH: 'fixture',
    LOG_LEVEL: 'silent',
  });
  const vault = new FsVaultAdapter(config.KB_VAULT);
  const index = await createSearchIndex({
    config,
    vault,
    log: createLogger('silent'),
  });
  const llm = new StubLlmAdapter();
  app = await signedInApp(HOST)({
    config,
    vault,
    index,
    llm,
    ledger: new MemorySpendLedger(),
    logger: createLogger('silent'),
  });
  return { app, llm };
}

const call = (
  server: FastifyInstance,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  [path, payload]: [string, object?],
) =>
  server.inject({
    method,
    url: `${STUDY}${path}`,
    headers: HOST,
    ...(payload && { payload }),
  });

const events = (body: string): ResearchEvent[] =>
  body
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => researchEventSchema.parse(JSON.parse(block.slice(6))));

const GOAL = {
  answers: { purpose: 'entender os princípios' },
  card: ['Vou conseguir a', 'Vou conseguir b', 'Vou conseguir c'],
};

describe('study routes (KBC-200)', () => {
  it('AC-1, AC-2: a goal is drafted, confirmed, and the map subjects come with the next activity', async () => {
    const { app } = await start();
    const before = studyStateSchema.parse(
      (await call(app, 'GET', [''])).json(),
    );
    expect(before).toMatchObject({ goal: null, next: null, mapMissing: false });
    expect(before.subjects.map((s) => s.node)).toEqual([
      'cabala',
      'principios',
      'lei-do-ritmo',
    ]);
    const draft = await call(app, 'POST', [
      '/goal/draft',
      {
        answers: GOAL.answers,
      },
    ]);
    expect(draft.statusCode).toBe(200);
    expect(draft.json().card.length).toBeGreaterThanOrEqual(3);
    const saved = await call(app, 'PUT', [
      '/goal',
      {
        ...GOAL,
        card: draft.json().card,
      },
    ]);
    expect(saved.statusCode).toBe(200);
    expect(saved.json().next).toMatchObject({
      node: 'cabala',
      reason: 'first',
    });
  });

  it('AC-3, AC-7: a lesson streams, is kept, and opens again without the AI', async () => {
    const { app, llm } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    expect((await call(app, 'GET', ['/lessons/lei-do-ritmo'])).statusCode).toBe(
      404,
    );
    const stream = await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    expect(stream.headers['content-type']).toContain('text/event-stream');
    expect(events(stream.body).at(-1)).toMatchObject({
      type: 'done',
      interrupted: false,
    });
    const calls = llm.calls;
    const lesson = studyLessonSchema.parse(
      (await call(app, 'GET', ['/lessons/lei-do-ritmo'])).json(),
    );
    expect(lesson.status).toBe('ready');
    expect(lesson.body).toMatch(/\[1\]|\[1@/u);
    expect(lesson.body).toContain('> **Explicação do tutor:**');
    expect(lesson.sources[0]?.id).toBe('raw/articles/a-lei-do-ritmo.md');
    const again = await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    expect(events(again.body)).toEqual([
      expect.objectContaining({ type: 'done', steps: 0, usd: 0 }),
    ]);
    expect(llm.calls).toBe(calls);
  });

  it('AC-4: a subject with no sections answers what is missing, with no AI call', async () => {
    const { app, llm } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    const lesson = studyLessonSchema.parse(
      (await call(app, 'GET', ['/lessons/cabala'])).json(),
    );
    expect(lesson.status).toBe('insufficient');
    expect(lesson.body).toContain('falta consultar');
    expect(llm.calls).toBe(0);
  });

  it('AC-5: closing a lesson keeps where the person stopped and the next step', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    const closed = await call(app, 'POST', [
      '/lessons/lei-do-ritmo/close',
      {
        summary: 'Tudo flui e reflui.',
      },
    ]);
    expect(closed.statusCode).toBe(200);
    expect(closed.json().nextStep).toBe('Estudar Cabala');
    const state = studyStateSchema.parse((await call(app, 'GET', [''])).json());
    expect(state.resume).toMatchObject({
      node: 'lei-do-ritmo',
      nextStep: 'Estudar Cabala',
    });
  });

  it('refuses a lesson without a goal, and a subject id that is not one', async () => {
    const { app } = await start();
    expect(
      (await call(app, 'POST', ['/lessons/lei-do-ritmo'])).statusCode,
    ).toBe(404);
    expect((await call(app, 'GET', ['/lessons/..%2Ftree'])).statusCode).toBe(
      400,
    );
  });

  it('BR-1: deleting the goal leaves no study state', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    expect((await call(app, 'DELETE', ['/goal'])).statusCode).toBe(204);
    expect((await call(app, 'GET', [''])).json().goal).toBeNull();
  });
});
