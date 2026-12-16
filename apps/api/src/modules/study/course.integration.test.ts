import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  studyCoursePlanSchema,
  studyCourseProposalSchema,
  studyCourseReadingSchema,
  studyCourseSchema,
  studyPlanSchema,
  studyStateSchema,
  type Feature,
} from '@kb-chat/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestAuth, signInAs } from '../../../test/auth-factories.js';
import { FIXTURE_VAULT } from '../../../test/fixture-paths.js';
import { FsVaultAdapter } from '../../adapters/fs-vault-adapter.js';
import { MemorySpendLedger } from '../../adapters/memory-spend-ledger.js';
import { StubLlmAdapter } from '../../adapters/stub-llm-adapter.js';
import { buildApp } from '../../app.js';
import { loadConfig } from '../../config.js';
import { createLogger } from '../../logger.js';
import { createSearchIndex } from '../../search-index-factory.js';

const COURSE = '/api/v1/study/course';
const PDFS = join(import.meta.dirname, '../../../test/fixtures/course');
const pdf = (name: string) => readFileSync(join(PDFS, name));
const DAY = 24 * 60 * 60 * 1000;

/** A PDF of `pages` pages, each with one line of text (the page limit's test). */
function pagesPdf(pages: number): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = Array.from({ length: pages }, (_, n) => `${3 + n * 2} 0 R`);
  objects.push(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`);
  const font = 3 + pages * 2;
  for (let n = 0; n < pages; n += 1) {
    const content = `BT /F1 12 Tf 50 700 Td (Pagina ${n + 1}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${4 + n * 2} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets = objects.map((object, n) => {
    const at = out.length;
    out += `${n + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const inDays = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(llm = new StubLlmAdapter()) {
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
  });
  const owner = { host: 'localhost', ...(await signInAs(auth)).headers };
  /** Bia, a member who sees only the collections given. */
  const member = async (topics: string[], features: Feature[]) => {
    const { person, headers } = await signInAs(auth, 'bia@example.com');
    await auth.people.update(
      person.id,
      { topics, features },
      'owner@example.com',
    );
    return { host: 'localhost', ...headers };
  };
  return { app, llm, ledger, owner, member };
}

type Headers = Record<string, string>;

const send = (
  server: FastifyInstance,
  headers: Headers,
  [method, path, payload]: ['GET' | 'POST' | 'PUT', string, object?],
) =>
  server.inject({
    method,
    url: `${COURSE}${path}`,
    headers,
    ...(payload && { payload }),
  });

const upload = (server: FastifyInstance, headers: Headers, file: Buffer) =>
  server.inject({
    method: 'POST',
    url: `${COURSE}/readings`,
    headers: { ...headers, 'content-type': 'application/pdf' },
    payload: file,
  });

const discipline = (key: string, over: object = {}) => ({
  key,
  name: key,
  semester: 1,
  status: 'current',
  ...over,
});

describe('the course grid (KBC-207)', () => {
  it('AC-1: a curriculum PDF and "4º semestre" give disciplines with a proposed status, nothing saved', async () => {
    const { app, llm, ledger, owner } = await start();
    const read = await upload(app, owner, pdf('matriz.pdf'));
    expect(read.statusCode).toBe(201);
    const reading = studyCourseReadingSchema.parse(read.json());
    expect(reading.pages).toBe(1);
    expect(reading.estimateUsd).toBeGreaterThan(0);
    // The cost shows before the AI reads anything (D2).
    expect(llm.calls).toBe(0);
    const proposed = await send(app, owner, [
      'POST',
      `/readings/${reading.id}/disciplines`,
      { semester: 4 },
    ]);
    expect(proposed.statusCode).toBe(200);
    const { disciplines } = studyCourseProposalSchema.parse(proposed.json());
    expect(disciplines).toContainEqual(
      expect.objectContaining({
        key: 'bioquimica',
        name: 'Bioquímica',
        semester: 1,
        status: 'done',
      }),
    );
    expect(disciplines).toContainEqual(
      expect.objectContaining({ name: 'Bromatologia', status: 'current' }),
    );
    expect(disciplines).toContainEqual(
      expect.objectContaining({
        key: 'nutricao-clinica',
        status: 'future',
        requires: ['bioquimica', 'fisiologia'],
      }),
    );
    expect(llm.calls).toBe(1);
    expect(ledger.entries).toHaveLength(1);
    const course = studyCourseSchema.parse(
      (await send(app, owner, ['GET', ''])).json(),
    );
    expect(course.course).toBeNull();
    // A reading is used once.
    const again = await send(app, owner, [
      'POST',
      `/readings/${reading.id}/disciplines`,
      { semester: 4 },
    ]);
    expect(again.statusCode).toBe(404);
  });

  it('AC-5: a scanned PDF or a file that is no PDF is refused before any AI; a PDF that is no curriculum after one', async () => {
    const { app, llm, owner } = await start();
    for (const file of [pdf('digitalizado.pdf'), Buffer.from('not a pdf')]) {
      const read = await upload(app, owner, file);
      expect(read.statusCode).toBe(422);
      expect(read.json()).toMatchObject({
        error: { code: 'STUDY_COURSE_UNREADABLE' },
      });
    }
    expect(llm.calls).toBe(0);
    const reading = studyCourseReadingSchema.parse(
      (await upload(app, owner, pdf('nao-matriz.pdf'))).json(),
    );
    const proposed = await send(app, owner, [
      'POST',
      `/readings/${reading.id}/disciplines`,
      { semester: 1 },
    ]);
    expect(proposed.statusCode).toBe(422);
    expect(proposed.json()).toMatchObject({
      error: { code: 'STUDY_COURSE_UNREADABLE' },
    });
    expect(llm.calls).toBe(1);
    // Typing the grid afterwards costs nothing.
    const typed = await send(app, owner, [
      'PUT',
      '',
      { semester: 1, disciplines: [discipline('bioquimica')] },
    ]);
    expect(typed.statusCode).toBe(200);
    expect(llm.calls).toBe(1);
    expect(studyCourseSchema.parse(typed.json()).course?.disciplines).toEqual([
      expect.objectContaining({ key: 'bioquimica', access: null, goal: false }),
    ]);
  });

  it('AC-8: without an AI the upload says so and typing the grid still works', async () => {
    const { app, owner } = await start(
      new StubLlmAdapter({ configured: false }),
    );
    const read = await upload(app, owner, pdf('matriz.pdf'));
    expect(read.statusCode).toBe(409);
    expect(read.json()).toMatchObject({
      error: { code: 'LLM_NOT_CONFIGURED' },
    });
    const typed = await send(app, owner, [
      'PUT',
      '',
      { semester: 2, disciplines: [discipline('anatomia')] },
    ]);
    expect(typed.statusCode).toBe(200);
  });

  it('AC-6: an exam already past is refused; one ahead is kept', async () => {
    const { app, owner } = await start();
    const past = await send(app, owner, [
      'PUT',
      '',
      {
        semester: 1,
        disciplines: [
          discipline('a', {
            deadlines: [{ kind: 'exam', date: inDays(-2) }],
          }),
        ],
      },
    ]);
    expect(past.statusCode).toBe(400);
    expect(past.json()).toMatchObject({
      error: { code: 'STUDY_DEADLINE_PAST' },
    });
    const ahead = await send(app, owner, [
      'PUT',
      '',
      {
        semester: 1,
        disciplines: [
          discipline('a', {
            deadlines: [
              { kind: 'delivery', date: inDays(3), title: 'Trabalho' },
            ],
          }),
        ],
      },
    ]);
    expect(ahead.statusCode).toBe(200);
  });

  it('FR-2, E5: linking a collection makes its goal (no AI), and its exam drives that collection plan and the plan across goals', async () => {
    const { app, llm, owner } = await start();
    const exam = inDays(5);
    const saved = await send(app, owner, [
      'PUT',
      '',
      {
        semester: 1,
        blocks: [
          { days: [0, 1, 2, 3, 4, 5, 6], minutes: 30, device: 'desktop' },
        ],
        disciplines: [
          discipline('hermetica', {
            name: 'Filosofia Hermética',
            topic: 'hermetismo',
            weight: 2,
            deadlines: [{ kind: 'exam', date: exam, title: 'P1' }],
          }),
          discipline('estagio', { name: 'Estágio' }),
        ],
      },
    ]);
    expect(saved.statusCode).toBe(200);
    expect(
      studyCourseSchema.parse(saved.json()).course?.disciplines[0],
    ).toMatchObject({
      topicTitle: expect.any(String),
      access: 'ok',
      goal: true,
    });
    expect(llm.calls).toBe(0);
    const state = studyStateSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/topics/hermetismo/study',
          headers: owner,
        })
      ).json(),
    );
    expect(state.goal?.answers.purpose).toBe('Disciplina Filosofia Hermética');
    expect(state.goal?.card.length).toBeGreaterThanOrEqual(3);
    const topicPlan = studyPlanSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/topics/hermetismo/study/plan',
          headers: owner,
        })
      ).json(),
    );
    expect(topicPlan.week.examDate).toBe(exam);
    const plan = studyCoursePlanSchema.parse(
      (await send(app, owner, ['GET', '/plan?minutes=30'])).json(),
    );
    expect(plan.activity).toMatchObject({
      topic: 'hermetismo',
      discipline: 'Filosofia Hermética',
    });
    expect(plan.goals.map((one) => one.minutes)).toEqual([210, 0]);
    expect(plan.goals[0]?.deadlines[0]).toMatchObject({
      date: exam,
      kind: 'exam',
    });
  });

  it('AC-7, NFR-3: a collection the person does not see is not offered and linking it is 404; another person’s grid is not theirs', async () => {
    const { app, owner, member } = await start();
    await send(app, owner, [
      'PUT',
      '',
      {
        semester: 1,
        disciplines: [discipline('alq', { topic: 'alquimia' })],
      },
    ]);
    const bia = await member(['hermetismo'], ['research']);
    const hers = studyCourseSchema.parse(
      (await send(app, bia, ['GET', ''])).json(),
    );
    expect(hers.course).toBeNull();
    expect(hers.topics.map((one) => one.slug)).toEqual(['hermetismo']);
    const linked = await send(app, bia, [
      'PUT',
      '',
      { semester: 1, disciplines: [discipline('alq', { topic: 'alquimia' })] },
    ]);
    expect(linked.statusCode).toBe(404);
    const unknown = await send(app, bia, [
      'PUT',
      '',
      { semester: 1, disciplines: [discipline('x', { topic: 'nao-existe' })] },
    ]);
    expect(unknown.statusCode).toBe(404);
    expect((await send(app, bia, ['GET', '/plan'])).statusCode).toBe(404);
  });

  it('BR-5: a linked collection the person stops seeing leaves the plan as "removed", with no title', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo', 'alquimia'], ['research']);
    await send(app, bia, [
      'PUT',
      '',
      {
        semester: 1,
        disciplines: [discipline('alq', { topic: 'alquimia' })],
      },
    ]);
    await member(['hermetismo'], ['research']);
    const course = studyCourseSchema.parse(
      (await send(app, bia, ['GET', ''])).json(),
    );
    expect(course.course?.disciplines[0]).toMatchObject({
      topic: 'alquimia',
      topicTitle: null,
      access: 'removed',
      goal: false,
    });
    const plan = studyCoursePlanSchema.parse(
      (await send(app, bia, ['GET', '/plan'])).json(),
    );
    expect(plan.activity).toBeNull();
    expect(plan.goals[0]).toMatchObject({ access: 'removed', minutes: 0 });
    // Saving the grid again keeps the link that was made before.
    const again = await send(app, bia, [
      'PUT',
      '',
      {
        semester: 2,
        disciplines: [discipline('alq', { topic: 'alquimia' })],
      },
    ]);
    expect(again.statusCode).toBe(200);
  });

  it('E1: more than 40 pages or more than 5 MB is refused before any AI', async () => {
    const { app, llm, owner } = await start();
    const many = await upload(app, owner, pagesPdf(41));
    expect(many.statusCode).toBe(413);
    expect(many.json()).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
    const big = await upload(
      app,
      owner,
      Buffer.concat([pdf('matriz.pdf'), Buffer.alloc(5 * 1024 * 1024)]),
    );
    expect(big.statusCode).toBe(413);
    expect(llm.calls).toBe(0);
  });

  it('R1-01, R1-07: a day that is not in the calendar, a hidden collection and one collection on two disciplines are refused', async () => {
    const { app, owner } = await start();
    const impossible = await send(app, owner, [
      'PUT',
      '',
      {
        semester: 1,
        disciplines: [
          discipline('a', {
            deadlines: [{ kind: 'exam', date: '2026-13-01' }],
          }),
        ],
      },
    ]);
    expect(impossible.statusCode).toBe(400);
    const twice = await send(app, owner, [
      'PUT',
      '',
      {
        semester: 1,
        disciplines: [
          discipline('a', { topic: 'hermetismo' }),
          discipline('b', { topic: 'hermetismo' }),
        ],
      },
    ]);
    expect(twice.statusCode).toBe(400);
    await app.inject({
      method: 'PUT',
      url: '/api/v1/topics/alquimia/study/hidden',
      headers: owner,
      payload: { hidden: true },
    });
    const listed = studyCourseSchema.parse(
      (await send(app, owner, ['GET', ''])).json(),
    );
    expect(listed.topics.map((one) => one.slug)).not.toContain('alquimia');
    const hidden = await send(app, owner, [
      'PUT',
      '',
      { semester: 1, disciplines: [discipline('a', { topic: 'alquimia' })] },
    ]);
    expect(hidden.statusCode).toBe(404);
  });

  it('a person without research does not reach the grid', async () => {
    const { app, member } = await start();
    const bia = await member(['hermetismo'], []);
    expect((await send(app, bia, ['GET', ''])).statusCode).toBe(403);
  });
});
