import {
  TEST_OWNER_EMAIL,
  createTestAuth,
  signInAs,
} from '../../../test/auth-factories.js';
import {
  researchEventSchema,
  studyLessonSchema,
  studyStateSchema,
  type ResearchEvent,
} from '@kb-chat/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { TtsPort } from '../../ports/tts.js';
import { FakeTts } from '../../adapters/tts-adapters.js';
import { FIXTURE_VAULT } from '../../../test/fixture-paths.js';
import type { Feature } from '@kb-chat/contracts';
import { buildApp } from '../../app.js';
import { STUDY_AI_ROUTES } from './index.js';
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

async function start(options: { tts?: TtsPort } = {}) {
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
  const auth = createTestAuth();
  const ledger = new MemorySpendLedger();
  app = await buildApp({
    config,
    vault,
    index,
    llm,
    auth,
    ledger,
    logger: createLogger('silent'),
    ...options,
  });
  Object.assign(HOST, (await signInAs(auth)).headers);
  /** Bia, a member with the collections and features given. */
  const member = async (topics: string[], features: Feature[]) => {
    const { person, headers } = await signInAs(auth, 'bia@example.com');
    await auth.people.update(
      person.id,
      { topics, features },
      'owner@example.com',
    );
    return { host: 'localhost', ...headers };
  };
  return { app, llm, member, ledger, auth };
}

const as = (
  [server, headers]: [FastifyInstance, Record<string, string>],
  method: 'GET' | 'POST' | 'PUT',
  [path, payload]: [string, object?],
) =>
  server.inject({
    method,
    url: `${STUDY}${path}`,
    headers,
    ...(payload && { payload }),
  });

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

  it('KBC-202 AC-1, AC-3, AC-4, AC-5: activities, a corrected answer, one more, and no list yet', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    const stream = await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    // The answer key is never streamed (BR-3).
    expect(stream.body).not.toContain('Gabarito');
    const lesson = studyLessonSchema.parse(
      (await call(app, 'GET', ['/lessons/lei-do-ritmo'])).json(),
    );
    expect(lesson.activities[0]?.kind).toBe('worked_example');
    const open = lesson.activities.find((one) => one.kind === 'open_exercise');
    const corrected = await call(app, 'POST', [
      '/lessons/lei-do-ritmo/answers',
      { activity: open?.id, answer: 'O saldo é de 4 ATP.' },
    ]);
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json()).toMatchObject({
      score: 0,
      errorKind: 'concept_gap',
    });
    const more = await call(app, 'POST', [
      '/lessons/lei-do-ritmo/more',
      { kind: 'another_way' },
    ]);
    expect(events(more.body).at(-1)?.type).toBe('done');
    const after = studyLessonSchema.parse(
      (await call(app, 'GET', ['/lessons/lei-do-ritmo'])).json(),
    );
    expect(after.activities).toHaveLength(lesson.activities.length + 1);
    expect(after.corrections).toHaveLength(1);
    const state = studyStateSchema.parse((await call(app, 'GET', [''])).json());
    expect(state.interleaved.offered).toBe(false);
    const list = await call(app, 'POST', ['/interleaved']);
    expect(list.statusCode).toBe(409);
    expect(list.json()).toMatchObject({
      error: { code: 'STUDY_INTERLEAVING_UNAVAILABLE' },
    });
    for (const route of [
      '/api/v1/topics/:topic/study/lessons/:node/answers',
      '/api/v1/topics/:topic/study/lessons/:node/more',
      '/api/v1/topics/:topic/study/interleaved',
    ])
      expect(STUDY_AI_ROUTES).toContain(route);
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

  it('refuses a person without “Pesquisa com IA”, and hides the collection from one without it', async () => {
    const { app, member } = await start();
    const noResearch = await member(['hermetismo'], ['search']);
    expect((await as([app, noResearch], 'GET', [''])).statusCode).toBe(403);
    const noTopic = await member([], ['search', 'research']);
    expect((await as([app, noTopic], 'GET', [''])).statusCode).toBe(404);
  });

  it('each person has their own goal: another never reads it', async () => {
    const { app, member } = await start();
    expect((await call(app, 'PUT', ['/goal', GOAL])).statusCode).toBe(200);
    const bia = await member(['hermetismo'], ['search', 'research']);
    const hers = studyStateSchema.parse(
      (await as([app, bia], 'GET', [''])).json(),
    );
    expect(hers.goal).toBeNull();
  });

  it('D2: a master hides study mode from a collection; members are refused, masters are not', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    const hide = ['/hidden', { hidden: true }] as [string, object];
    expect((await as([app, bia], 'PUT', hide)).statusCode).toBe(403);
    expect((await call(app, 'PUT', hide)).statusCode).toBe(204);
    // A member learns only that it is off: no goal, no subjects, no lesson, no delete.
    const seen = studyStateSchema.parse(
      (await as([app, bia], 'GET', [''])).json(),
    );
    expect(seen).toMatchObject({ hidden: true, goal: null, subjects: [] });
    expect((await as([app, bia], 'GET', ['/lessons/cabala'])).statusCode).toBe(
      403,
    );
    const removed = await app.inject({
      method: 'DELETE',
      url: `${STUDY}/goal`,
      headers: bia,
    });
    expect(removed.statusCode).toBe(403);
    // The collection list carries the flag, for the sidebar (no request of its own).
    const listed = await app.inject({
      method: 'GET',
      url: '/api/v1/topics',
      headers: bia,
    });
    expect(
      listed
        .json()
        .items.find((one: { slug: string }) => one.slug === 'hermetismo'),
    ).toMatchObject({ studyHidden: true });
    expect((await as([app, bia], 'PUT', ['/goal', GOAL])).statusCode).toBe(403);
    const draft = ['/goal/draft', { answers: GOAL.answers }] as [
      string,
      object,
    ];
    expect((await as([app, bia], 'POST', draft)).statusCode).toBe(403);
    expect((await call(app, 'PUT', ['/goal', GOAL])).statusCode).toBe(200);
    expect(
      (await call(app, 'PUT', ['/hidden', { hidden: false }])).statusCode,
    ).toBe(204);
    expect((await as([app, bia], 'PUT', ['/goal', GOAL])).statusCode).toBe(200);
    // Someone without the collection is not told of it at all.
    const other = await member(['outro'], ['research']);
    const theirs = await app.inject({
      method: 'GET',
      url: '/api/v1/topics',
      headers: other,
    });
    expect(JSON.stringify(theirs.json())).not.toContain('hermetismo');
  });
});

describe('review routes (KBC-203)', () => {
  const inject = (
    server: FastifyInstance,
    headers: Record<string, string>,
    [method, path, payload]: [
      'GET' | 'POST' | 'PATCH' | 'DELETE',
      string,
      object?,
    ],
  ) =>
    server.inject({
      method,
      url: `${STUDY}${path}`,
      headers,
      ...(payload && { payload }),
    });

  it('KBC-208 AC-3: the cost first, the audio made once and played with ranges; again, no new call or cost', async () => {
    const tts = new FakeTts();
    const { app, ledger } = await start({ tts });
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    const audio = '/lessons/lei-do-ritmo/audio';
    const before = await inject(app, HOST, ['GET', audio]);
    expect(before.json()).toMatchObject({
      ready: false,
      voice: 'fake',
      url: null,
    });
    expect(before.json().estimateUsd).toBeGreaterThan(0);
    const made = await inject(app, HOST, ['POST', audio]);
    expect(made.statusCode).toBe(200);
    expect(made.json()).toMatchObject({ ready: true });
    const voice = () =>
      ledger.entries.filter((entry) => entry.model === 'fake-tts');
    expect(voice()).toHaveLength(1);
    expect(voice()[0]?.usd).toBeCloseTo(before.json().estimateUsd);
    const file = await app.inject({
      method: 'GET',
      url: made.json().url,
      headers: { ...HOST, range: 'bytes=0-43' },
    });
    expect(file.statusCode).toBe(206);
    expect(file.headers['content-type']).toBe('audio/wav');
    expect(file.rawPayload.subarray(0, 4).toString()).toBe('RIFF');
    await inject(app, HOST, ['POST', audio]);
    expect(tts.calls).toBe(1);
    expect(voice()).toHaveLength(1);
    // Another person never reaches it.
    const other = await app.inject({ method: 'GET', url: made.json().url });
    expect(other.statusCode).toBe(401);
  });

  it("KBC-208 AC-8: today's cap reached, the audio is not made, the voice is not called and nothing is charged", async () => {
    const tts = new FakeTts();
    const { app, ledger } = await start({ tts });
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    const principal = ledger.entries[0]?.principal ?? '';
    await ledger.append({
      ts: new Date().toISOString(),
      principal,
      model: 'earlier',
      inputTokens: 0,
      outputTokens: 0,
      usd: 1_000,
      interrupted: false,
    });
    const before = ledger.entries.length;
    const made = await inject(app, HOST, [
      'POST',
      '/lessons/lei-do-ritmo/audio',
    ]);
    expect(made.json()).toMatchObject({ error: { code: 'DAILY_CAP_REACHED' } });
    expect(tts.calls).toBe(0);
    expect(ledger.entries).toHaveLength(before);
  });

  it('KBC-208 AC-7: with an AI that has no voice the audio explains it and charges nothing', async () => {
    const { app, ledger } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    const before = ledger.entries.length;
    const state = await inject(app, HOST, [
      'GET',
      '/lessons/lei-do-ritmo/audio',
    ]);
    expect(state.json()).toMatchObject({ voice: null, estimateUsd: null });
    const made = await inject(app, HOST, [
      'POST',
      '/lessons/lei-do-ritmo/audio',
    ]);
    expect(made.statusCode).toBe(409);
    expect(made.json()).toMatchObject({ error: { code: 'STUDY_NO_VOICE' } });
    expect(ledger.entries).toHaveLength(before);
  });

  it('KBC-208 AC-2, AC-4, AC-5: answers given offline apply in order, a resent id once, a deleted card skipped', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    await call(app, 'POST', [
      '/lessons/lei-do-ritmo/close',
      { summary: 'Tudo flui e reflui.' },
    ]);
    const cards = (await inject(app, HOST, ['GET', '/cards'])).json().cards as {
      id: number;
      reps: number;
    }[];
    expect(cards.length).toBeGreaterThanOrEqual(3);
    const [first, second, gone] = cards as unknown as [
      { id: number },
      { id: number },
      { id: number },
    ];
    await inject(app, HOST, ['DELETE', `/cards/${gone.id}`]);
    const minute = (n: number) =>
      new Date(Date.now() - (10 - n) * 60_000).toISOString();
    const answers = [
      // Sent out of order: the server applies them by when they were given.
      { id: crypto.randomUUID(), card: first.id, grade: 'good', at: minute(2) },
      {
        id: crypto.randomUUID(),
        card: first.id,
        grade: 'again',
        at: minute(1),
      },
      {
        id: crypto.randomUUID(),
        card: second.id,
        grade: 'easy',
        at: minute(3),
      },
      { id: crypto.randomUUID(), card: gone.id, grade: 'good', at: minute(4) },
    ];
    const sent = await inject(app, HOST, [
      'POST',
      '/reviews/sync',
      { person: TEST_OWNER_EMAIL, answers },
    ]);
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toEqual({
      applied: 3,
      already: 0,
      skipped: [{ id: answers[3]?.id, card: gone.id, reason: 'card_removed' }],
    });
    const after = (await inject(app, HOST, ['GET', '/cards'])).json().cards as {
      id: number;
      reps: number;
    }[];
    const reps = (id: number) => after.find((one) => one.id === id)?.reps;
    expect([reps(first.id), reps(second.id)]).toEqual([2, 1]);
    // The network fell mid-way: the same answers again change nothing.
    const again = await inject(app, HOST, [
      'POST',
      '/reviews/sync',
      { person: TEST_OWNER_EMAIL, answers },
    ]);
    expect(again.json()).toEqual({ applied: 0, already: 4, skipped: [] });
    const still = (await inject(app, HOST, ['GET', '/cards'])).json().cards as {
      id: number;
      reps: number;
    }[];
    expect(still.find((one) => one.id === first.id)?.reps).toBe(2);
  });

  it('KBC-208 AC-9: answers sent while acting as someone are refused, whichever view the tab names', async () => {
    const { app, member, auth } = await start();
    await member(['hermetismo'], ['search', 'research']);
    const bia = (await auth.people.list()).find(
      (one) => one.email === 'bia@example.com',
    );
    const started = await app.inject({
      method: 'POST',
      url: `/api/v1/people/${bia?.id ?? ''}/act-as`,
      headers: HOST,
      payload: { reason: 'ajudar na revisão' },
    });
    expect(started.statusCode).toBeLessThan(300);
    const answers = [
      {
        id: crypto.randomUUID(),
        card: 1,
        grade: 'good',
        at: new Date().toISOString(),
      },
    ];
    const sent = (view: string, person: string) =>
      app.inject({
        method: 'POST',
        url: `${STUDY}/reviews/sync`,
        headers: { ...HOST, 'x-kb-chat-view': view },
        payload: { person, answers },
      });
    // The installed app's tab still names its own view: refused before the route.
    const stale = await sent('self', TEST_OWNER_EMAIL);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('VIEW_CHANGED');
    // A tab that knows it shows Bia: neither the owner's answers nor "Bia's" are applied.
    for (const person of [TEST_OWNER_EMAIL, 'bia@example.com']) {
      const acting = await sent(bia?.id ?? '', person);
      expect(acting.statusCode).toBe(409);
      expect(acting.json().error.code).toBe('STUDY_SYNC_OTHER_PERSON');
    }
    // R3-01: Bia without "research", or without the collection, changes nothing for that tab.
    for (const access of [
      { topics: ['hermetismo'], features: [] },
      { topics: [], features: ['search', 'research'] },
    ] as const) {
      await auth.people.update(
        bia?.id ?? '',
        { topics: [...access.topics], features: [...access.features] },
        'owner@example.com',
      );
      const refused = await sent('self', TEST_OWNER_EMAIL);
      expect(refused.json().error.code).toBe('VIEW_CHANGED');
    }
  });

  it("KBC-208: a sync of another person's card or a bad body is refused", async () => {
    const { app, member } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    await call(app, 'POST', [
      '/lessons/lei-do-ritmo/close',
      { summary: 'Tudo flui e reflui.' },
    ]);
    const mine = (await inject(app, HOST, ['GET', '/cards'])).json().cards;
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    // AC-9: the owner's answers sent under Bia's session are refused, and kept.
    const offline = {
      id: crypto.randomUUID(),
      card: mine[0].id,
      grade: 'good',
      at: new Date().toISOString(),
    };
    const crossed = await inject(app, bia, [
      'POST',
      '/reviews/sync',
      { person: TEST_OWNER_EMAIL, answers: [offline] },
    ]);
    expect(crossed.statusCode).toBe(409);
    expect(crossed.json()).toMatchObject({
      error: { code: 'STUDY_SYNC_OTHER_PERSON' },
    });
    const theirs = await inject(app, bia, [
      'POST',
      '/reviews/sync',
      {
        person: 'bia@example.com',
        answers: [
          {
            id: crypto.randomUUID(),
            card: mine[0].id,
            grade: 'good',
            at: new Date().toISOString(),
          },
        ],
      },
    ]);
    expect(theirs.json()).toMatchObject({
      applied: 0,
      skipped: [{ reason: 'card_removed' }],
    });
    const bad = await inject(app, HOST, [
      'POST',
      '/reviews/sync',
      {
        person: TEST_OWNER_EMAIL,
        answers: [{ id: 'x', card: 1, grade: 'good', at: 'now' }],
      },
    ]);
    expect(bad.statusCode).toBe(400);
  });

  it('a closed lesson gives cards; another person never reaches them by id', async () => {
    const { app, member } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    await call(app, 'POST', [
      '/lessons/lei-do-ritmo/close',
      { summary: 'Tudo flui e reflui.' },
    ]);
    const mine = (await inject(app, HOST, ['GET', '/cards'])).json().cards;
    expect(mine.length).toBeGreaterThan(0);
    const queue = await inject(app, HOST, ['GET', '/review']);
    expect(queue.statusCode).toBe(200);
    expect(queue.json().cards.length).toBe(mine.length);
    const id = mine[0]?.id ?? 1;
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    expect((await inject(app, bia, ['GET', '/cards'])).json().cards).toEqual(
      [],
    );
    for (const [method, path, payload] of [
      ['POST', `/cards/${id}/review`, { grade: 'good' }],
      ['PATCH', `/cards/${id}`, { suspended: true }],
      ['DELETE', `/cards/${id}`],
    ] as const)
      expect((await inject(app, bia, [method, path, payload])).statusCode).toBe(
        404,
      );
    const graded = await inject(app, HOST, [
      'POST',
      `/cards/${id}/review`,
      { grade: 'good' },
    ]);
    expect(graded.statusCode).toBe(200);
    expect(graded.json().reps).toBe(1);
  });

  it('D2: with study mode hidden, a member reads no queue and no cards', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    await call(app, 'PUT', ['/hidden', { hidden: true }]);
    expect((await inject(app, bia, ['GET', '/review'])).statusCode).toBe(403);
    expect((await inject(app, bia, ['GET', '/cards'])).statusCode).toBe(403);
    expect(
      (
        await inject(app, bia, [
          'POST',
          '/cards',
          { kind: 'short', front: 'F', back: 'B' },
        ])
      ).statusCode,
    ).toBe(403);
    expect((await inject(app, HOST, ['GET', '/review'])).statusCode).toBe(200);
  });
});

describe('study path routes (KBC-201)', () => {
  it('AC-2, AC-3, AC-5, AC-6: made from the map, edited, a cycle refused, the edit kept on a new run', async () => {
    const { app } = await start();
    expect((await call(app, 'POST', ['/path'])).statusCode).toBe(404);
    await call(app, 'PUT', ['/goal', GOAL]);
    const run = await call(app, 'POST', ['/path']);
    expect(run.statusCode).toBe(200);
    expect(events(run.body).at(-1)?.type).toBe('done');
    const state = studyStateSchema.parse((await call(app, 'GET', [''])).json());
    expect(state.path?.origin).toBe('map');
    const [first, second, third] = state.path?.items ?? [];
    expect(second?.requires).toEqual([first?.node]);
    expect(state.next).toMatchObject({ node: first?.node, reason: 'first' });

    const cycle = await call(app, 'POST', [
      '/path/edits',
      {
        edit: { kind: 'requires', node: first?.node, requires: [third?.node] },
      },
    ]);
    expect(cycle.statusCode).toBe(422);
    expect(cycle.json()).toMatchObject({
      error: {
        code: 'STUDY_PATH_CYCLE',
        details: {
          explanation: expect.stringContaining('não pode precisar de'),
        },
      },
    });

    const removed = await call(app, 'POST', [
      '/path/edits',
      { edit: { kind: 'remove', node: second?.node } },
    ]);
    expect(removed.statusCode).toBe(200);
    await call(app, 'POST', ['/path']);
    const again = studyStateSchema.parse((await call(app, 'GET', [''])).json());
    expect(again.path?.items.map((item) => item.node)).not.toContain(
      second?.node,
    );
  });

  it('FR-3: an edit with no path is a 404, and a bad edit a 400', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    const none = await call(app, 'POST', [
      '/path/edits',
      { edit: { kind: 'remove', node: 'cabala' } },
    ]);
    expect(none.statusCode).toBe(404);
    const bad = await call(app, 'POST', [
      '/path/edits',
      { edit: { kind: 'explode', node: 'cabala' } },
    ]);
    expect(bad.statusCode).toBe(400);
  });

  it('BR-2: another person sees no path of mine; without research the routes are refused', async () => {
    const { app, member } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/path']);
    const bia = await member(['hermetismo'], ['research']);
    const hers = studyStateSchema.parse(
      (await as([app, bia], 'GET', [''])).json(),
    );
    expect(hers.path).toBeNull();
    const plain = await member(['hermetismo'], []);
    for (const path of ['/path', '/path/edits', '/path/changes'])
      expect((await as([app, plain], 'POST', [path, {}])).statusCode).toBe(403);
    // Made by the person's AI: acting as them may not spend their own AI.
    expect(STUDY_AI_ROUTES).toContain('/api/v1/topics/:topic/study/path');
  });

  it('D2: with study mode hidden, a member may not make or edit a path', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], ['research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    await call(app, 'PUT', ['/hidden', { hidden: true }]);
    expect((await as([app, bia], 'POST', ['/path'])).statusCode).toBe(403);
    expect(
      (await as([app, bia], 'POST', ['/path/changes', { action: 'ignore' }]))
        .statusCode,
    ).toBe(403);
  });
});

describe('tutor routes (KBC-204)', () => {
  const inject = (
    server: FastifyInstance,
    headers: Record<string, string>,
    [method, path, payload]: ['GET' | 'POST', string, object?],
  ) =>
    server.inject({
      method,
      url: `${STUDY}${path}`,
      headers,
      ...(payload && { payload }),
    });
  const TUTOR = '/tutor/lei-do-ritmo';

  it('the tutor hints, "Já sei isso" proves the subject, and another person reaches nothing', async () => {
    const { app, member } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/lessons/lei-do-ritmo']);
    expect((await inject(app, HOST, ['GET', TUTOR])).json().messages).toEqual(
      [],
    );
    const hinted = await inject(app, HOST, [
      'POST',
      TUTOR,
      { text: 'O saldo é 4', mode: 'tutor' },
    ]);
    expect(hinted.statusCode).toBe(200);
    expect(hinted.json().messages.at(-1)).toMatchObject({
      strategy: 'hint',
      errorKind: 'distraction',
    });
    const opened = await inject(app, HOST, ['POST', `${TUTOR}/know`]);
    expect(opened.json().check).toEqual({ total: 3, current: 1 });
    for (const text of ['2', '4', '10'])
      await inject(app, HOST, ['POST', TUTOR, { text, mode: 'tutor' }]);
    expect((await inject(app, HOST, ['GET', TUTOR])).json().mastered).toBe(
      true,
    );
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    expect((await inject(app, bia, ['GET', TUTOR])).statusCode).toBe(404);
    expect(
      (await inject(app, bia, ['POST', TUTOR, { text: 'oi', mode: 'tutor' }]))
        .statusCode,
    ).toBe(404);
  });

  it('with study mode hidden, a member reaches no tutor', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    await call(app, 'PUT', ['/hidden', { hidden: true }]);
    expect((await inject(app, bia, ['GET', TUTOR])).statusCode).toBe(403);
    expect(
      (await inject(app, bia, ['POST', TUTOR, { text: 'oi', mode: 'tutor' }]))
        .statusCode,
    ).toBe(403);
    expect((await inject(app, bia, ['POST', `${TUTOR}/know`])).statusCode).toBe(
      403,
    );
  });

  it('an empty message is refused', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    const refused = await inject(app, HOST, [
      'POST',
      TUTOR,
      { text: '  ', mode: 'tutor' },
    ]);
    expect(refused.statusCode).toBe(400);
  });
});

describe('progress routes (KBC-205)', () => {
  const inject = (
    server: FastifyInstance,
    headers: Record<string, string>,
    [method, path, payload]: ['GET' | 'POST', string, object?],
  ) =>
    server.inject({
      method,
      url: `${STUDY}${path}`,
      headers,
      ...(payload && { payload }),
    });

  it('the diagnostic runs through the stub, the panel counts per goal line, and another person reaches nothing', async () => {
    const { app, member } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    expect(
      (await inject(app, HOST, ['POST', '/diagnostic'])).json().error.code,
    ).toBe('STUDY_DIAGNOSTIC_NO_PATH');
    await call(app, 'POST', ['/path']);
    const opened = await inject(app, HOST, ['POST', '/diagnostic']);
    expect(opened.json()).toMatchObject({ total: 10, current: 1 });
    expect(opened.body).not.toContain('Gabarito');
    let last = opened.json();
    for (let n = 1; n <= 10; n += 1) {
      const answered = await inject(app, HOST, [
        'POST',
        '/diagnostic/answers',
        { question: n, answer: '2 ATP' },
      ]);
      expect(answered.statusCode).toBe(200);
      last = answered.json();
    }
    expect(last.current).toBeNull();
    const late = await inject(app, HOST, [
      'POST',
      '/diagnostic/answers',
      { question: 10, answer: '2 ATP' },
    ]);
    expect(late.json().error.code).toBe('STUDY_DIAGNOSTIC_MOVED');
    expect(last.known.length).toBeGreaterThan(0);
    const panel = (await inject(app, HOST, ['GET', '/progress'])).json();
    expect(panel.goals.length).toBe(GOAL.card.length);
    expect(
      panel.subjects.some(
        (one: { knownFrom: string | null }) => one.knownFrom === 'diagnostic',
      ),
    ).toBe(true);
    const bia = await member(['hermetismo'], ['search', 'research']);
    expect((await inject(app, bia, ['GET', '/progress'])).statusCode).toBe(404);
  });

  it('with study mode hidden, a member reaches no panel, adjustment or diagnostic', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    await call(app, 'PUT', ['/hidden', { hidden: true }]);
    expect((await inject(app, bia, ['GET', '/progress'])).statusCode).toBe(403);
    expect(
      (
        await inject(app, bia, [
          'POST',
          '/progress',
          { kind: 'external', line: 1, note: 'x' },
        ])
      ).statusCode,
    ).toBe(403);
    expect((await inject(app, bia, ['POST', '/diagnostic'])).statusCode).toBe(
      403,
    );
  });

  it('a malformed adjustment or an empty answer is refused', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    expect(
      (
        await inject(app, HOST, [
          'POST',
          '/progress',
          { kind: 'mastery', node: 'x', mastery: 'genius' },
        ])
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await inject(app, HOST, [
          'POST',
          '/diagnostic/answers',
          { question: 1, answer: ' ' },
        ])
      ).statusCode,
    ).toBe(400);
  });
});

describe('plan routes (KBC-206)', () => {
  const inject = (
    server: FastifyInstance,
    headers: Record<string, string>,
    [method, path, payload]: ['GET' | 'POST' | 'PUT', string, object?],
  ) =>
    server.inject({
      method,
      url: `${STUDY}${path}`,
      headers,
      ...(payload && { payload }),
    });
  const WEEK = {
    blocks: [{ days: [1, 2, 3, 4, 5], minutes: 30, device: 'phone' }],
    weights: { '1': 2 },
  };

  it('the week is kept, the plan reads it, a timing counts, and another person reaches nothing', async () => {
    const { app, member } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    await call(app, 'POST', ['/path']);
    const saved = await inject(app, HOST, ['PUT', '/availability', WEEK]);
    expect(saved.statusCode).toBe(204);
    const timed = await inject(app, HOST, [
      'POST',
      '/timings',
      { kind: 'quick', minutes: 2 },
    ]);
    expect(timed.statusCode).toBe(204);
    const plan = await inject(app, HOST, [
      'GET',
      '/plan?minutes=15&device=phone',
    ]);
    expect(plan.statusCode).toBe(200);
    expect(plan.json().availability).toEqual(WEEK);
    expect(plan.json().activity).toMatchObject({ reason: 'next_on_path' });
    expect(['quick', 'short_lesson']).toContain(plan.json().activity.kind);
    expect(plan.json().week.available).toBe(150);
    const bia = await member(['hermetismo'], ['search', 'research']);
    expect((await inject(app, bia, ['GET', '/plan'])).statusCode).toBe(404);
    expect(
      (await inject(app, bia, ['PUT', '/availability', WEEK])).statusCode,
    ).toBe(404);
  });

  it('with study mode hidden, a member reaches no plan, week or timing', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], ['search', 'research']);
    await as([app, bia], 'PUT', ['/goal', GOAL]);
    await call(app, 'PUT', ['/hidden', { hidden: true }]);
    expect((await inject(app, bia, ['GET', '/plan'])).statusCode).toBe(403);
    expect(
      (await inject(app, bia, ['PUT', '/availability', WEEK])).statusCode,
    ).toBe(403);
    expect(
      (
        await inject(app, bia, [
          'POST',
          '/timings',
          { kind: 'quick', minutes: 2 },
        ])
      ).statusCode,
    ).toBe(403);
  });

  it('a time, device, block or timing out of range is refused', async () => {
    const { app } = await start();
    await call(app, 'PUT', ['/goal', GOAL]);
    for (const query of ['minutes=7', 'minutes=abc', 'device=tv'])
      expect(
        (await inject(app, HOST, ['GET', `/plan?${query}`])).statusCode,
      ).toBe(400);
    expect(
      (
        await inject(app, HOST, [
          'PUT',
          '/availability',
          {
            blocks: [{ days: [9], minutes: 30, device: 'phone' }],
            weights: {},
          },
        ])
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await inject(app, HOST, [
          'POST',
          '/timings',
          { kind: 'lesson', minutes: 0 },
        ])
      ).statusCode,
    ).toBe(400);
  });
});
