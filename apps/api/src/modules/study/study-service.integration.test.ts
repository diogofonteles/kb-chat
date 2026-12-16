import type { AnswerSource, ResearchEvent } from '@kb-chat/contracts';
import { describe, expect, it } from 'vitest';
import { memoryStudyStore } from '../../../test/study-factories.js';
import type { LevelView } from '../../ports/level-view.js';
import type {
  ResearchInput,
  ResearchRunnerPort,
} from '../../ports/research-runner.js';
import type { VaultReaderPort } from '../../ports/vault-reader.js';
import type { CatalogEntry } from '../catalog/index.js';
import { StudyMap } from './study-map.js';
import { StudyService, nextActivity, type StudyTurn } from './study-service.js';
import { StudyReviews } from './study-reviews.js';
import { firstSchedule } from './study-schedule.js';
import { LESSON_START } from './study-prompts.js';

const TOPIC = 'bioquimica';
const HANDOUT = 'raw/articles/apostila.md';
const SECRET = 'raw/articles/gabarito.md';
const PAGED_BODY = [
  '<!-- página 11 -->',
  'Introdução ao metabolismo.',
  '<!-- página 12 -->',
  'A glicólise quebra a glicose em duas moléculas de piruvato.',
].join('\n');

const TREE = {
  format: 1,
  nodes: [
    { id: 'metabolismo', name: 'Metabolismo', parent: null },
    { id: 'glicolise', name: 'Glicólise', parent: 'metabolismo' },
    { id: 'ciclo-de-krebs', name: 'Ciclo de Krebs', parent: 'metabolismo' },
    { id: 'enzimas', name: 'Enzimas', parent: null },
    { id: 'lipidios', name: 'Lipídios', parent: null },
    { id: 'gabaritos', name: 'Gabaritos', parent: null },
  ],
  // A subject the tree places sections in, with no dossier (most of a real map).
  assignments: { [`${SECRET}#s001`]: { nodes: ['gabaritos'] } },
};

const start = PAGED_BODY.indexOf('A glicólise');
const MAP: Record<string, unknown> = {
  'tree.json': TREE,
  'dossiers/glicolise.json': {
    node: 'glicolise',
    sections: [`${HANDOUT}#s002`, `${SECRET}#s001`],
    aspects: [{ central: [`${HANDOUT}#s002`] }],
  },
  'dossiers/lipidios.json': { node: 'lipidios', sections: [], aspects: [] },
  'dossiers/enzimas.json': {
    node: 'enzimas',
    sections: [`${SECRET}#s001`],
    aspects: [],
  },
  [`sections/${HANDOUT}.json`]: {
    doc: HANDOUT,
    sections: [
      { id: 's001', start: 0, end: start, status: 'ok' },
      { id: 's002', start, end: PAGED_BODY.length, status: 'ok' },
    ],
  },
  [`sections/${SECRET}.json`]: {
    doc: SECRET,
    sections: [{ id: 's001', start: 0, end: 20, status: 'ok' }],
  },
};

const vault: VaultReaderPort = {
  listTopics: () => Promise.resolve([]),
  listDocuments: () => Promise.resolve([]),
  readDocument: (_topic, id) =>
    Promise.resolve(
      id === HANDOUT
        ? `---\ntitle: Apostila\n---\n${PAGED_BODY}`
        : id === SECRET
          ? '---\ntitle: Gabarito\n---\nResposta do exame.'
          : null,
    ),
  readMapFile: (_topic, path) =>
    Promise.resolve(path in MAP ? JSON.stringify(MAP[path]) : null),
};

const entry = (id: string, title: string): CatalogEntry =>
  ({ id, title, media: null }) as unknown as CatalogEntry;
const ENTRIES = new Map([
  [HANDOUT, entry(HANDOUT, 'Apostila de Bioquímica')],
  [SECRET, entry(SECRET, 'Gabarito da prova')],
]);

/** A student who may not see the answer key (AC-6). */
const studentView = {
  allows: (_collection: string, doc: { id: string }) => doc.id !== SECRET,
} as unknown as LevelView;

const SOURCE: AnswerSource = {
  n: 1,
  id: HANDOUT,
  title: 'Apostila de Bioquímica',
  pages: [{ at: 'p.12', kind: 'page', from: 12, to: 12 }],
};

/** A research runner that answers with `answer`, counting its turns and keeping their questions. */
function fakeRunner(answer: string) {
  const questions: string[] = [];
  const views: unknown[] = [];
  const runner: ResearchRunnerPort = {
    model: 'stub/model',
    billing: 'per-token',
    configured: () => true,
    async *run(input: ResearchInput): AsyncIterable<ResearchEvent> {
      questions.push(input.question);
      views.push(input.view);
      await Promise.resolve();
      yield { type: 'sources', sources: [SOURCE] };
      yield { type: 'token', text: answer, segment: 0 };
      yield {
        type: 'done',
        usd: 0.01,
        billing: 'per-token',
        model: 'stub/model',
        interrupted: false,
        steps: 2,
      };
    },
  };
  return { runner, questions, views };
}

function setup(
  entries: ReadonlyMap<string, CatalogEntry> = ENTRIES,
  now: () => string = () => '2026-12-15T12:00:00.000Z',
) {
  const store = memoryStudyStore();
  const service = new StudyService({
    store,
    map: new StudyMap(vault),
    vault,
    entryOf: (_topic, id) => entries.get(id),
    entriesOf: () => [...entries.values()],
    titleOf: () => 'Bioquímica',
    now,
  });
  const key = { person: 'p-1', topic: TOPIC };
  store.saveGoal(
    key,
    {
      answers: {
        purpose: 'passar na prova',
        deadline: '',
        start: '',
        materials: '',
        examDate: '',
      },
      card: ['Vou conseguir a', 'Vou conseguir b', 'Vou conseguir c'],
    },
    '2026-12-15T12:00:00.000Z',
  );
  return { service, key, store };
}

const turnOf = (runner: ResearchRunnerPort): StudyTurn => ({
  runner,
  view: studentView,
  signal: new AbortController().signal,
});

const LESSON = [
  'A glicólise quebra a glicose em duas moléculas de piruvato [1@p.12].',
  '> **Explicação do tutor:** é como uma linha de produção [1@p.12].',
].join('\n\n');

describe('StudyService (KBC-200)', () => {
  it('AC-2: lists the map subjects in the tree order with one next activity', async () => {
    const { service, key } = setup();
    const state = await service.state(key, studentView);
    expect(state.subjects.map((s) => [s.node, s.depth])).toEqual([
      ['lipidios', 0],
      ['metabolismo', 0],
      ['ciclo-de-krebs', 1],
      ['glicolise', 1],
    ]);
    expect(state.next).toEqual({
      node: 'lipidios',
      name: 'Lipídios',
      reason: 'first',
    });
    expect(state.mapMissing).toBe(false);
  });

  it('AC-3: the lesson cites by page and the tutor’s explanation carries no citation', async () => {
    const { service, key } = setup();
    const { runner, questions, views } = fakeRunner(LESSON);
    const plan = await service.plan(key, 'glicolise', studentView);
    expect(plan.kind).toBe('generate');
    if (plan.kind !== 'generate') return;
    expect(plan.question.startsWith(`${LESSON_START} Glicólise`)).toBe(true);
    expect(plan.question).toContain('- Apostila de Bioquímica (p. 12)');
    const lesson = await service.generate(key, plan, turnOf(runner));
    expect(questions).toHaveLength(1);
    // AC-6: the agent searches and reads with the person's view, never wider.
    expect(views).toEqual([studentView]);
    expect(lesson?.body).toContain('piruvato [1@p.12].');
    expect(lesson?.body).toContain(
      '> **Explicação do tutor:** é como uma linha de produção.',
    );
    expect(lesson?.sources[0]?.pages?.[0]?.from).toBe(12);
  });

  it('AC-6: a section of a document above the person’s level is never in the lesson', async () => {
    const { service, key } = setup();
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    expect(plan.question).not.toContain('Gabarito da prova');
  });

  it('AC-4: a subject with nothing the person may read says what is missing and calls no AI', async () => {
    const { service, key } = setup();
    const plan = await service.plan(key, 'lipidios', studentView);
    expect(plan.kind).toBe('insufficient');
    if (plan.kind !== 'insufficient') return;
    expect(plan.lesson.status).toBe('insufficient');
    expect(plan.lesson.body).toContain('falta consultar');
    expect(plan.lesson.sources).toEqual([]);
  });

  it('AC-7: a lesson generated once is served again with no new AI call', async () => {
    const { service, key } = setup();
    const { runner, questions } = fakeRunner(LESSON);
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(runner));
    const again = await service.plan(key, 'glicolise', studentView);
    expect(again.kind).toBe('stored');
    expect(questions).toHaveLength(1);
  });

  it('BR-5: a subject whose material is all above the person’s level is not even named', async () => {
    const { service, key } = setup();
    const state = await service.state(key, studentView);
    expect(state.subjects.map((s) => s.name)).not.toContain('Enzimas');
    expect(state.subjects.map((s) => s.name)).not.toContain('Gabaritos');
    await expect(
      service.plan(key, 'enzimas', studentView),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const everything = { allows: () => true } as unknown as LevelView;
    const master = await service.state(key, everything);
    expect(master.subjects.map((s) => s.name)).toContain('Enzimas');
    expect(master.subjects.map((s) => s.name)).toContain('Gabaritos');
  });

  it('BR-6: a stored lesson citing a sub-collection’s document is judged where it lives, and kept', async () => {
    const inSub = new Map([
      [
        HANDOUT,
        {
          ...ENTRIES.get(HANDOUT),
          home: { topic: 'bioquimica/apostilas', id: 'raw/articles/a.md' },
        } as unknown as CatalogEntry,
      ],
    ]);
    const { service, key } = setup(inSub);
    const asked: string[] = [];
    const subView = {
      allows: (collection: string, doc: { id: string }) => {
        asked.push(`${collection} ${doc.id}`);
        return doc.id !== SECRET;
      },
    } as unknown as LevelView;
    const plan = await service.plan(key, 'glicolise', subView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, {
      ...turnOf(fakeRunner(LESSON).runner),
      view: subView,
    });
    expect((await service.plan(key, 'glicolise', subView)).kind).toBe('stored');
    expect(asked).toContain('bioquimica/apostilas raw/articles/a.md');
  });

  it('a source gone from the catalog keeps the lesson where no scale closes it', async () => {
    const { service, key, store } = setup();
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(fakeRunner(LESSON).runner));
    const kept = store.lesson(key, 'glicolise');
    if (!kept) throw new Error('expected a lesson');
    const gone = setup(new Map());
    gone.store.saveLesson(key, kept);
    expect((await gone.service.plan(key, 'glicolise', studentView)).kind).toBe(
      'stored',
    );
  });

  it('BR-5: a stored lesson whose source was restricted since is written again, not served', async () => {
    const { service, key, store } = setup();
    const { runner } = fakeRunner(LESSON);
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(runner));
    const noHandout = {
      allows: (_c: string, doc: { id: string }) =>
        doc.id !== HANDOUT && doc.id !== SECRET,
    } as unknown as LevelView;
    // The handout went above the person's level: the subject has nothing they may read.
    await expect(
      service.plan(key, 'glicolise', noHandout),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(store.lesson(key, 'glicolise')).not.toBeNull();
    const plainView = {
      allows: (_c: string, doc: { id: string }) => doc.id === SECRET,
    } as unknown as LevelView;
    const again = await service.plan(key, 'glicolise', plainView);
    expect(again.kind).toBe('generate');
    expect(store.lesson(key, 'glicolise')).toBeNull();
  });

  it('a failed turn is an error: no card drafted, no progress kept', async () => {
    const { service, key, store } = setup();
    const failing: ResearchRunnerPort = {
      model: 'stub/model',
      billing: 'per-token',
      configured: () => true,
      async *run(): AsyncIterable<ResearchEvent> {
        await Promise.resolve();
        yield { type: 'error', code: 'DAILY_CAP_REACHED' };
      },
    };
    await expect(
      service.draft(
        key,
        {
          purpose: 'prova',
          deadline: '',
          start: '',
          materials: '',
          examDate: '',
        },
        turnOf(failing),
      ),
    ).rejects.toMatchObject({ code: 'DAILY_CAP_REACHED' });
    const lesson = fakeRunner(LESSON);
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(lesson.runner));
    await expect(
      service.close(
        key,
        { node: 'glicolise', summary: 'Resumo.' },
        turnOf(failing),
      ),
    ).rejects.toMatchObject({ code: 'DAILY_CAP_REACHED' });
    expect(store.progress(key)).toBeNull();
  });

  it('a close cut short (the person left) keeps no comment nor progress', async () => {
    const { service, key, store } = setup();
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(fakeRunner(LESSON).runner));
    const cut: ResearchRunnerPort = {
      model: 'stub/model',
      billing: 'per-token',
      configured: () => true,
      async *run(): AsyncIterable<ResearchEvent> {
        await Promise.resolve();
        yield { type: 'token', text: 'Certo. Reve', segment: 0 };
        yield {
          type: 'done',
          usd: 0,
          billing: 'per-token',
          model: 'stub/model',
          interrupted: true,
          steps: 1,
        };
      },
    };
    await expect(
      service.close(
        key,
        { node: 'glicolise', summary: 'Resumo.' },
        turnOf(cut),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(store.progress(key)).toBeNull();
  });

  it('a lesson that ends with no text is not kept', async () => {
    const { service, key, store } = setup();
    const { runner } = fakeRunner('');
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    expect(await service.generate(key, plan, turnOf(runner))).toBeNull();
    expect(store.lesson(key, 'glicolise')).toBeNull();
  });

  it('AC-5: closing keeps where the person stopped, the tutor’s comment in at most three sentences and the next step', async () => {
    const { service, key } = setup();
    const lesson = fakeRunner(LESSON);
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(lesson.runner));
    const tutor = fakeRunner('Certo. Reveja o saldo. Siga em frente. Sobrou.');
    const closed = await service.close(
      key,
      { node: 'glicolise', summary: 'A glicose vira piruvato.' },
      turnOf(tutor.runner),
    );
    expect(closed.comment).toBe('Certo. Reveja o saldo. Siga em frente.');
    expect(closed.nextStep).toBe('Estudar Lipídios');
    const state = await service.state(key, studentView);
    expect(state.resume).toMatchObject({
      node: 'glicolise',
      name: 'Glicólise',
      nextStep: 'Estudar Lipídios',
    });
    expect(state.next).toMatchObject({ node: 'lipidios', reason: 'continue' });
  });

  it('BR-1: deleting the goal deletes its lessons and progress', async () => {
    const { service, key, store } = setup();
    const { runner } = fakeRunner(LESSON);
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(runner));
    expect(service.deleteGoal(key)).toBe(true);
    expect(store.lesson(key, 'glicolise')).toBeNull();
    await expect(
      service.plan(key, 'glicolise', studentView),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a collection without a map has no subjects and says so', async () => {
    const service = new StudyService({
      store: memoryStudyStore(),
      map: new StudyMap({ ...vault, readMapFile: () => Promise.resolve(null) }),
      vault,
      entryOf: () => undefined,
      entriesOf: () => [],
      titleOf: () => 'X',
      now: () => 'now',
    });
    const state = await service.state({ person: 'p', topic: 'x' }, studentView);
    expect(state).toMatchObject({ subjects: [], mapMissing: true, goal: null });
  });

  it('the draft takes the AI’s “Vou conseguir” lines, and the map’s when too few', async () => {
    const { service, key } = setup();
    const answers = {
      purpose: 'prova',
      deadline: '',
      start: '',
      materials: '',
      examDate: '',
    };
    const good = fakeRunner(
      '1. Vou conseguir explicar a glicólise [1@p.12]\n- Vou conseguir calcular o saldo\n* Vou conseguir comparar vias',
    );
    expect(await service.draft(key, answers, turnOf(good.runner))).toEqual([
      'Vou conseguir explicar a glicólise',
      'Vou conseguir calcular o saldo',
      'Vou conseguir comparar vias',
    ]);
    const poor = fakeRunner('Não sei.');
    const card = await service.draft(key, answers, turnOf(poor.runner));
    expect(card[0]).toBe(
      'Vou conseguir explicar Lipídios com as minhas palavras',
    );
    expect(card.length).toBeGreaterThanOrEqual(3);
  });
});

describe('nextActivity', () => {
  const subject = (node: string, studied: boolean) => ({
    node,
    name: node,
    description: '',
    depth: 0,
    studied,
  });

  it('is "done" on the last subject when every one was studied', () => {
    expect(nextActivity([subject('a', true), subject('b', true)], 'b')).toEqual(
      { node: 'b', name: 'b', reason: 'done' },
    );
  });

  it('wraps around to an earlier subject not studied yet', () => {
    expect(
      nextActivity([subject('a', false), subject('b', true)], 'b'),
    ).toMatchObject({ node: 'a', reason: 'continue' });
  });
});

const PRACTICE = [
  '## Explicação',
  'A glicólise quebra a glicose em piruvato [1@p.12].',
  '## Exemplo resolvido',
  'Saldo: 4 produzidos − 2 gastos = 2 ATP [1@p.12].',
  '## Exercício com passos faltando',
  'Saldo: 4 − ___ = ___ ATP.',
  '## Exercício aberto',
  'Qual é o saldo de ATP da glicólise? Explique a conta.',
  '## Pergunta sem consulta',
  'O que a glicólise produz?',
  '## Gabarito',
  '3: 2 e 2 [1@p.12]',
  '4: saldo de 2 ATP: 4 produzidos menos 2 gastos [1@p.12]',
  '5: piruvato e ATP',
].join('\n');

describe('practice (KBC-202)', () => {
  async function lesson() {
    const context = setup();
    const { service, key } = context;
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    const kept = await service.generate(
      key,
      plan,
      turnOf(fakeRunner(PRACTICE).runner),
    );
    if (!kept) throw new Error('expected a lesson');
    return { ...context, kept };
  }

  it('AC-1, BR-3: a new subject starts with the worked example, then the steps missing; no key reaches the page', async () => {
    const { kept } = await lesson();
    expect(kept.activities.map((one) => one.kind)).toEqual([
      'worked_example',
      'faded_exercise',
      'explanation',
      'open_exercise',
      'retrieval',
    ]);
    expect(JSON.stringify(kept)).not.toContain('piruvato e ATP');
    expect(kept.body).not.toContain('Gabarito');
  });

  it('AC-3, BR-4: a wrong answer on the ATP balance gets the grade, the error kind and the page', async () => {
    const { service, key, kept } = await lesson();
    const open = kept.activities.find((one) => one.kind === 'open_exercise');
    const tutor = fakeRunner(
      'Nota: 0\nTipo de erro: lacuna conceitual\nComentário: o saldo é 2 ATP, não 4: faltou descontar o investimento [1@p.12].',
    );
    const correction = await service.practice.correct(
      key,
      { node: 'glicolise', activity: open?.id ?? -1, answer: '4 ATP' },
      turnOf(tutor.runner),
    );
    expect(correction).toMatchObject({
      score: 0,
      errorKind: 'concept_gap',
      answer: '4 ATP',
    });
    expect(correction.comment).toContain('[1@p.12]');
    expect(correction.sources[0]?.pages?.[0]?.from).toBe(12);
    // The tutor corrects against the key, which the page never got.
    expect(tutor.questions[0]).toContain(
      'saldo de 2 ATP: 4 produzidos menos 2 gastos',
    );
    const again = await service.plan(key, 'glicolise', studentView);
    expect(again.kind === 'stored' && again.lesson.corrections).toEqual([
      correction,
    ]);
  });

  it('a worked example is not an exercise to correct', async () => {
    const { service, key, kept } = await lesson();
    const example = kept.activities.find(
      (one) => one.kind === 'worked_example',
    );
    await expect(
      service.practice.correct(
        key,
        { node: 'glicolise', activity: example?.id ?? -1, answer: 'x' },
        turnOf(fakeRunner('Nota: 1').runner),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('AC-2: once the lesson was closed, it starts with a question with no material at hand', async () => {
    const { service, key } = await lesson();
    await service.close(
      key,
      { node: 'glicolise', summary: 'Glicose vira piruvato.' },
      turnOf(fakeRunner('Boa síntese [1@p.12].').runner),
    );
    const again = await service.plan(key, 'glicolise', studentView);
    expect(again.kind === 'stored' && again.lesson.activities[0]?.kind).toBe(
      'retrieval',
    );
  });

  it('AC-4, BR-5: "explique de outro jeito" adds a new explanation to the kept lesson', async () => {
    const { service, key, kept } = await lesson();
    const other = fakeRunner(
      '## Explicação\nComo um orçamento: gasta-se antes de ganhar [1@p.12].',
    );
    const added = await service.practice.more(
      key,
      { node: 'glicolise', kind: 'another_way' },
      turnOf(other.runner),
    );
    expect(added).toBe(true);
    expect(other.questions[0]).toContain('de outro jeito');
    const again = await service.plan(key, 'glicolise', studentView);
    const activities = again.kind === 'stored' ? again.lesson.activities : [];
    expect(activities).toHaveLength(kept.activities.length + 1);
    expect(
      activities.find((one) => one.id === kept.activities.length),
    ).toMatchObject({
      kind: 'explanation',
      body: 'Como um orçamento: gasta-se antes de ganhar [1@p.12].',
    });
  });

  it('AC-5, BR-6: no interleaved list with one subject studied; offered after two of one parent', async () => {
    const { service, key, store } = await lesson();
    const close = (node: string) =>
      store.closeLesson(key, node, '2026-12-15T13:00:00.000Z');
    close('glicolise');
    expect((await service.state(key, studentView)).interleaved.offered).toBe(
      false,
    );
    await expect(
      service.practice.interleave(key, turnOf(fakeRunner('').runner)),
    ).rejects.toMatchObject({ code: 'STUDY_INTERLEAVING_UNAVAILABLE' });
    store.saveLesson(key, {
      node: 'ciclo-de-krebs',
      name: 'Ciclo de Krebs',
      body: 'x',
      sources: [],
      engine: 'stub',
      costUsd: 0,
      createdAt: '2026-12-15T12:00:00.000Z',
      activities: [],
    });
    close('ciclo-de-krebs');
    expect((await service.state(key, studentView)).interleaved.offered).toBe(
      true,
    );
    const list = fakeRunner(
      '## Exercício aberto\nQuantos ATP?\n## Exercício aberto\nOnde ocorre o ciclo?\n## Gabarito\n1: 2 [1@p.12]\n2: na mitocôndria [1@p.12]',
    );
    expect(await service.practice.interleave(key, turnOf(list.runner))).toBe(
      true,
    );
    expect(list.questions[0]).toContain('Glicólise');
    expect(list.questions[0]).toContain('Ciclo de Krebs');
    const state = await service.state(key, studentView);
    expect(state.interleaved.activities.map((one) => one.body)).toEqual([
      'Quantos ATP?',
      'Onde ocorre o ciclo?',
    ]);
    expect(JSON.stringify(state.interleaved)).not.toContain('mitocôndria');
  });

  it('a lesson citing what the person no longer sees takes no "more" and no correction', async () => {
    const { service, key, store, kept } = await lesson();
    store.deleteLesson(key, 'glicolise');
    store.saveLesson(key, {
      node: 'glicolise',
      name: 'Glicólise',
      body: 'x',
      sources: [{ n: 1, id: SECRET, title: 'Gabarito da prova' }],
      engine: 'stub',
      costUsd: 0,
      createdAt: '2026-12-15T12:00:00.000Z',
      activities: [{ id: 0, kind: 'open_exercise', body: 'Q?', key: 'R' }],
    });
    const runner = fakeRunner('## Explicação\nOutra [1@p.12].');
    await expect(
      service.practice.more(
        key,
        { node: 'glicolise', kind: 'another_way' },
        turnOf(runner.runner),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.practice.correct(
        key,
        { node: 'glicolise', activity: 0, answer: 'x' },
        turnOf(runner.runner),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(runner.questions).toHaveLength(0);
    expect(kept.activities.length).toBeGreaterThan(0);
  });

  it('BR-5: a lesson holds at most 40 activities; one asked for past that is refused', async () => {
    const { service, key, store, kept } = await lesson();
    store.addActivities(key, 'glicolise', {
      max: 40,
      activities: Array.from(
        { length: 40 - kept.activities.length },
        (_, at) => ({
          id: kept.activities.length + at,
          kind: 'explanation' as const,
          body: `Mais ${at}`,
          key: '',
          added: true,
        }),
      ),
    });
    const runner = fakeRunner('## Explicação\nOutra.');
    await expect(
      service.practice.more(
        key,
        { node: 'glicolise', kind: 'another_way' },
        turnOf(runner.runner),
      ),
    ).rejects.toMatchObject({ code: 'STUDY_LESSON_FULL' });
    expect(runner.questions).toHaveLength(0);
  });

  it('BR-1: a subject studied stays studied when its lesson is written again', async () => {
    const { key, store } = await lesson();
    store.closeLesson(key, 'glicolise', '2026-12-15T13:00:00.000Z');
    store.deleteLesson(key, 'glicolise');
    expect(store.closedNodes(key).has('glicolise')).toBe(true);
  });

  it('FR-4: a list keeps at most 20 exercises', async () => {
    const { service, key, store } = await lesson();
    for (const node of ['glicolise', 'ciclo-de-krebs'])
      store.closeLesson(key, node, '2026-12-15T13:00:00.000Z');
    const many = Array.from(
      { length: 25 },
      (_, at) => `## Exercício aberto\nPergunta ${at}?`,
    ).join('\n');
    await service.practice.interleave(key, turnOf(fakeRunner(many).runner));
    const state = await service.state(key, studentView);
    expect(state.interleaved.activities).toHaveLength(20);
  });

  it('BR-5: two "more" at once never share an id nor pass the cap', async () => {
    const { key, store, kept } = await lesson();
    const one = (body: string) => [
      { id: 0, kind: 'explanation' as const, body, key: '', added: true },
    ];
    const max = kept.activities.length + 1;
    expect(
      store.addActivities(key, 'glicolise', { activities: one('a'), max }),
    ).toBe(true);
    expect(
      store.addActivities(key, 'glicolise', { activities: one('b'), max }),
    ).toBe(false);
    const ids = store.lesson(key, 'glicolise')?.activities.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids?.length);
    expect(ids?.at(-1)).toBe(kept.activities.length);
  });
});

describe('spaced review (KBC-203)', () => {
  async function closed(now?: () => string) {
    const context = setup(ENTRIES, now);
    const { service, key } = context;
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(fakeRunner(PRACTICE).runner));
    await service.close(
      key,
      { node: 'glicolise', summary: 'Glicose vira piruvato.' },
      turnOf(fakeRunner('Boa síntese [1@p.12].').runner),
    );
    return context;
  }

  it('AC-1: a closed lesson gives up to 8 cards, each with its source; closing again adds none', async () => {
    const { service, key } = await closed();
    const cards = await service.reviews.all(key, studentView);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.length).toBeLessThanOrEqual(8);
    expect(cards.every((card) => card.source?.id === HANDOUT)).toBe(true);
    expect(cards.some((card) => card.source?.pages?.from === 12)).toBe(true);
    await service.close(
      key,
      { node: 'glicolise', summary: 'De novo.' },
      turnOf(fakeRunner('Boa [1@p.12].').runner),
    );
    expect(await service.reviews.all(key, studentView)).toHaveLength(
      cards.length,
    );
    const state = await service.state(key, studentView);
    expect(state.review.due).toBe(cards.length);
  });

  it('BR-1: a corrected error becomes a card', async () => {
    const { service, key } = await closed();
    const before = (await service.reviews.all(key, studentView)).length;
    const lesson = await service.plan(key, 'glicolise', studentView);
    const open =
      lesson.kind === 'stored'
        ? lesson.lesson.activities.find((one) => one.kind === 'open_exercise')
        : undefined;
    await service.practice.correct(
      key,
      { node: 'glicolise', activity: open?.id ?? -1, answer: '4 ATP' },
      turnOf(
        fakeRunner(
          'Nota: 0\nTipo de erro: lacuna conceitual\nComentário: o saldo é 2 [1@p.12].',
        ).runner,
      ),
    );
    const cards = await service.reviews.all(key, studentView);
    expect(cards).toHaveLength(before + 1);
    expect(cards.at(-1)).toMatchObject({ origin: 'error', kind: 'open' });
  });

  it('AC-5, FR-3: a card deleted never comes back; one suspended leaves the queue', async () => {
    const { service, key } = await closed();
    const [first, second] = await service.reviews.all(key, studentView);
    const count = (await service.reviews.all(key, studentView)).length;
    await service.reviews.remove(key, {
      id: first?.id ?? 0,
      view: studentView,
    });
    await service.reviews.patch(
      key,
      { id: second?.id ?? 0, view: studentView },
      { suspended: true },
    );
    const queue = (await service.reviews.queue(key, studentView)).cards.map(
      (c) => c.id,
    );
    expect(queue).not.toContain(first?.id);
    expect(queue).not.toContain(second?.id);
    await expect(
      service.reviews.remove(key, { id: first?.id ?? 0, view: studentView }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await service.close(
      key,
      { node: 'glicolise', summary: 'Outra vez.' },
      turnOf(fakeRunner('Boa [1@p.12].').runner),
    );
    const after = await service.reviews.all(key, studentView);
    expect(after).toHaveLength(count - 1);
    expect(after.map((c) => c.front)).not.toContain(first?.front);
  });

  it('BR-3: an open answer gets the tutor’s reading and a suggested grade; a closed card no AI', async () => {
    const { service, key } = await closed();
    const card = (await service.reviews.all(key, studentView)).find(
      (one) => one.kind === 'open',
    );
    const tutor = fakeRunner(
      'Nota: 0,8\nTipo de erro: distração\nComentário: quase [1@p.12].',
    );
    const check = await service.reviews.check(
      key,
      { id: card?.id ?? 0, answer: 'saldo de 2' },
      turnOf(tutor.runner),
    );
    expect(check).toMatchObject({ score: 0.8, suggested: 'good' });
    expect(tutor.questions[0]).toContain(card?.back ?? 'x');
    const graded = await service.reviews.grade(
      key,
      { id: card?.id ?? 0, view: studentView },
      'good',
    );
    expect(graded.reps).toBe(1);
    expect(graded.due > '2026-12-15T12:00:00.000Z').toBe(true);
  });

  it('AC-3: of 40 due, 10 done today; tomorrow the other 30 come first', async () => {
    const store = memoryStudyStore();
    let clock = '2026-12-10T12:00:00.000Z';
    const reviews = new StudyReviews({
      store,
      now: () => clock,
      visible: () => true,
      subjects: () => Promise.resolve(null),
    });
    const key = { person: 'p-1', topic: TOPIC };
    store.saveGoal(
      key,
      {
        answers: {
          purpose: 'p',
          deadline: '',
          start: '',
          materials: '',
          examDate: '',
        },
        card: ['a', 'b', 'c'],
      },
      clock,
    );
    const old = Array.from({ length: 40 }, (_, at) =>
      reviews.create(key, { kind: 'short', front: `F${at}`, back: `B${at}` }),
    );
    clock = '2026-12-15T12:00:00.000Z';
    const today = (await reviews.queue(key, studentView)).cards;
    expect(today).toHaveLength(40);
    for (const card of today.slice(0, 10))
      await reviews.grade(key, { id: card.id, view: studentView }, 'easy');
    // A card made today is due today too, after the ones left over.
    const fresh = reviews.create(key, {
      kind: 'short',
      front: 'Nova',
      back: 'N',
    });
    clock = '2026-12-16T12:00:00.000Z';
    const tomorrow = (await reviews.queue(key, studentView)).cards.map(
      (c) => c.id,
    );
    const left = old.slice(10).map((c) => c.id);
    expect(tomorrow.slice(0, 30)).toEqual(left);
    expect(tomorrow.indexOf(fresh.id)).toBeGreaterThanOrEqual(30);
  });

  it('AC-4, BR-6: setting an exam date brings every later card before it', async () => {
    const { service, key, store } = await closed();
    const card = (await service.reviews.all(key, studentView))[0];
    for (let i = 0; i < 3; i += 1)
      await service.reviews.grade(
        key,
        { id: card?.id ?? 0, view: studentView },
        'easy',
      );
    const goal = store.goal(key);
    if (!goal) throw new Error('expected a goal');
    await service.saveGoal(
      key,
      { card: goal.card, answers: { ...goal.answers, examDate: '2026-12-20' } },
      studentView,
    );
    expect(
      (await service.reviews.all(key, studentView)).every(
        (one) => one.due <= '2026-12-19T12:00:00.000Z',
      ),
    ).toBe(true);
  });

  it('review R1 (KBC-202 BR-6): once the handout is above the person, its cards are gone from every path', async () => {
    const { service, key } = await closed();
    const [card] = await service.reviews.all(key, studentView);
    if (!card) throw new Error('expected a card');
    const raised = {
      allows: (_collection: string, doc: { id: string }) =>
        doc.id !== SECRET && doc.id !== HANDOUT,
    } as unknown as LevelView;
    expect(await service.reviews.all(key, raised)).toEqual([]);
    expect((await service.reviews.queue(key, raised)).cards).toEqual([]);
    expect((await service.state(key, raised)).review).toMatchObject({
      due: 0,
      total: 0,
    });
    const target = { id: card.id, view: raised };
    await expect(
      service.reviews.grade(key, target, 'good'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.reviews.patch(key, target, { front: 'x' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const tutor = fakeRunner('Nota: 1\nComentário: certo.');
    await expect(
      service.reviews.check(
        key,
        { id: card.id, answer: 'x' },
        { ...turnOf(tutor.runner), view: raised },
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(tutor.questions).toEqual([]);
    // Back at the person's level, the cards are there again, untouched.
    expect((await service.reviews.all(key, studentView))[0]).toEqual(card);
  });

  it('review R2: a card whose subject left the map is gone; one of the person’s own stays', async () => {
    const store = memoryStudyStore();
    const off = new Set<string>();
    const reviews = new StudyReviews({
      store,
      now: () => '2026-12-15T12:00:00.000Z',
      visible: () => true,
      subjects: () => Promise.resolve(off),
    });
    const key = { person: 'p-1', topic: TOPIC };
    store.saveGoal(
      key,
      {
        answers: {
          purpose: 'p',
          deadline: '',
          start: '',
          materials: '',
          examDate: '',
        },
        card: ['a', 'b', 'c'],
      },
      '2026-12-15T12:00:00.000Z',
    );
    const own = reviews.create(key, {
      kind: 'short',
      front: 'Minha',
      back: 'B',
    });
    const [gone] = store.cards.add(key, [
      {
        card: {
          node: 'glicolise',
          subject: 'Glicólise',
          kind: 'short',
          origin: 'lesson',
          originKey: 'lesson:glicolise:t:1',
          front: 'Da aula',
          back: 'B',
          source: null,
          docs: [],
        },
        schedule: firstSchedule(new Date('2026-12-15T12:00:00.000Z')),
      },
    ]);
    expect((await reviews.all(key, studentView)).map((c) => c.id)).toEqual([
      own.id,
    ]);
    expect(
      (await reviews.queue(key, studentView)).cards.map((c) => c.id),
    ).toEqual([own.id]);
    await expect(
      reviews.grade(key, { id: gone?.id ?? 0, view: studentView }, 'good'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    off.add('glicolise');
    expect(await reviews.all(key, studentView)).toHaveLength(2);
  });

  it('review R1: a lesson written again gives its own cards, not blocked by the old ones', async () => {
    let minute = 0;
    const clock = () =>
      `2026-12-15T12:${String(minute++ % 60).padStart(2, '0')}:00.000Z`;
    const { service, key, store } = await closed(clock);
    const before = (await service.reviews.all(key, studentView)).length;
    store.deleteLesson(key, 'glicolise');
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(fakeRunner(PRACTICE).runner));
    await service.close(
      key,
      { node: 'glicolise', summary: 'De novo.' },
      turnOf(fakeRunner('Boa [1@p.12].').runner),
    );
    expect(
      (await service.reviews.all(key, studentView)).length,
    ).toBeGreaterThan(before);
  });

  it('review R3: saving the goal again with the same exam date leaves reviewed cards alone', async () => {
    let clock = '2026-12-24T20:00:00.000Z';
    const { service, key, store } = await closed(() => clock);
    const goal = store.goal(key);
    if (!goal) throw new Error('expected a goal');
    const withExam = {
      card: goal.card,
      answers: { ...goal.answers, examDate: '2026-12-25' },
    };
    await service.saveGoal(key, withExam, studentView);
    for (const card of (await service.reviews.queue(key, studentView)).cards)
      await service.reviews.grade(
        key,
        { id: card.id, view: studentView },
        'easy',
      );
    expect((await service.reviews.queue(key, studentView)).cards).toEqual([]);
    clock = '2026-12-24T21:00:00.000Z';
    await service.saveGoal(key, withExam, studentView);
    expect((await service.reviews.queue(key, studentView)).cards).toEqual([]);
  });

  it('NFR-1: a queue of 500 due cards opens in at most 300 ms', async () => {
    const store = memoryStudyStore();
    const reviews = new StudyReviews({
      store,
      now: () => '2026-12-15T12:00:00.000Z',
      visible: () => true,
      subjects: () => Promise.resolve(null),
    });
    const key = { person: 'p-1', topic: TOPIC };
    store.saveGoal(
      key,
      {
        answers: {
          purpose: 'p',
          deadline: '',
          start: '',
          materials: '',
          examDate: '',
        },
        card: ['a', 'b', 'c'],
      },
      '2026-12-15T12:00:00.000Z',
    );
    for (let at = 0; at < 500; at += 1)
      reviews.create(key, { kind: 'short', front: `F${at}`, back: `B${at}` });
    const started = performance.now();
    const queue = await reviews.queue(key, studentView);
    expect(queue.cards).toHaveLength(500);
    expect(performance.now() - started).toBeLessThan(300);
  });
});

/** A runner that answers each turn with the next reply; `sources: []` is a turn that found nothing. */
function scriptedRunner(
  replies: readonly { text: string; sources?: AnswerSource[] }[],
) {
  const questions: string[] = [];
  const runner: ResearchRunnerPort = {
    model: 'stub/model',
    billing: 'per-token',
    configured: () => true,
    async *run(input: ResearchInput): AsyncIterable<ResearchEvent> {
      const reply = replies[questions.length] ?? { text: '' };
      questions.push(input.question);
      await Promise.resolve();
      yield { type: 'sources', sources: reply.sources ?? [SOURCE] };
      yield { type: 'token', text: reply.text, segment: 0 };
      yield {
        type: 'done',
        usd: 0.01,
        billing: 'per-token',
        model: 'stub/model',
        interrupted: false,
        steps: 2,
      };
    },
  };
  return { runner, questions };
}

const tutorSays = (fields: {
  kind?: string;
  strategy: string;
  detour?: string;
  reason?: string;
  message: string;
}): string =>
  [
    `Tipo de erro: ${fields.kind ?? 'nenhum'}`,
    `Estratégia: ${fields.strategy}`,
    `Desvio: ${fields.detour ?? 'nada'}`,
    ...(fields.reason ? [`Motivo: ${fields.reason}`] : []),
    'Mensagem:',
    fields.message,
  ].join('\n');

const CHECK = [
  '## Pergunta sem consulta',
  'Quantos ATP de saldo?',
  '## Pergunta sem consulta',
  'Quantos ATP no pagamento?',
  '## Pergunta sem consulta',
  'Quantas etapas?',
  '## Gabarito',
  '1: 2 ATP [1@p.12]',
  '2: 4 ATP [1@p.12]',
  '3: 10 etapas [1@p.12]',
].join('\n');

const RIGHT = 'Nota: 1\nTipo de erro: nenhum\nComentário: Certo [1@p.12].';
const WRONG =
  'Nota: 0\nTipo de erro: lacuna conceitual\nComentário: Não é isso [1@p.12].';

describe('tutor (KBC-204)', () => {
  /**
   * A lesson of Glicólise, on a path where Glicólise needs Lipídios and Enzimas (a subject the
   * student does not see: its only section is the answer key) and Ciclo de Krebs needs Glicólise.
   */
  async function lessonOnPath() {
    const context = setup();
    const { service, key, store } = context;
    store.savePath(key, {
      origin: 'map',
      docs: [HANDOUT],
      generatedAt: '2026-12-15T12:00:00.000Z',
      items: [
        {
          node: 'enzimas',
          name: 'Enzimas',
          depth: 'essential',
          requires: [],
          goals: [],
        },
        {
          node: 'lipidios',
          name: 'Lipídios',
          depth: 'essential',
          requires: [],
          goals: [],
        },
        {
          node: 'glicolise',
          name: 'Glicólise',
          depth: 'essential',
          requires: ['enzimas', 'lipidios'],
          goals: [],
        },
        {
          node: 'ciclo-de-krebs',
          name: 'Ciclo de Krebs',
          depth: 'essential',
          requires: ['glicolise'],
          goals: [],
        },
      ],
    });
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    await service.generate(key, plan, turnOf(fakeRunner(PRACTICE).runner));
    return context;
  }

  const ask = (text: string, solution = false) => ({
    node: 'glicolise',
    ask: { text, mode: 'tutor' as const, solution },
  });

  it('AC-1: a wrong attempt gets a hint, and a solution written early is held back', async () => {
    const { service, key } = await lessonOnPath();
    const { runner, questions } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'distração',
          strategy: 'pista',
          message: 'Confira o investimento [1@p.12].',
        }),
      },
      {
        text: tutorSays({
          kind: 'distração',
          strategy: 'solução',
          message: 'A resposta é 2 ATP [1@p.12].',
        }),
      },
    ]);
    const first = await service.tutor.ask(
      key,
      ask('O saldo é 4'),
      turnOf(runner),
    );
    const hint = first.messages.at(-1);
    expect(hint).toMatchObject({
      role: 'tutor',
      strategy: 'hint',
      errorKind: 'distraction',
    });
    expect(first.hints).toBe(1);
    expect(questions[0]).toContain('dê só a menor pista útil');
    expect(questions[0]).not.toContain('Agora mostre a solução');
    const second = await service.tutor.ask(key, ask('É 6'), turnOf(runner));
    const held = second.messages.at(-1);
    expect(held?.strategy).toBe('hint');
    expect(held?.text).not.toContain('2 ATP');
    expect(second.hints).toBe(2);
  });

  it('AC-2: after two hints, asking shows the commented solution with its source', async () => {
    const { service, key } = await lessonOnPath();
    const hint = tutorSays({
      kind: 'distração',
      strategy: 'pista',
      message: 'Pista [1@p.12].',
    });
    const { runner, questions } = scriptedRunner([
      { text: hint },
      { text: hint },
      {
        text: tutorSays({
          strategy: 'solução',
          message: '4 − 2 = 2 ATP [1@p.12].',
        }),
      },
    ]);
    await service.tutor.ask(key, ask('4'), turnOf(runner));
    await service.tutor.ask(key, ask('6'), turnOf(runner));
    const done = await service.tutor.ask(
      key,
      ask('Mostre', true),
      turnOf(runner),
    );
    expect(questions[2]).toContain('Agora mostre a solução');
    expect(done.messages.at(-1)).toMatchObject({
      strategy: 'solution',
      text: '4 − 2 = 2 ATP [1@p.12].',
    });
    expect(done.messages.at(-1)?.sources[0]?.id).toBe(HANDOUT);
    expect(done.hints).toBe(0);
    expect(done.messages.at(-1)?.reason).toBe(
      'Mudei de pista para solução comentada porque você pediu a solução.',
    );
  });

  it('AC-3: a gap in a prerequisite opens a short detour to it and comes back', async () => {
    const { service, key } = await lessonOnPath();
    const { runner, questions } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'lacuna conceitual',
          strategy: 'desvio',
          detour: 'Lipídios',
          message: 'Vejamos lipídios [1@p.12].',
        }),
      },
      {
        text: tutorSays({
          strategy: 'explicação',
          detour: 'fim',
          reason: 'Lipídios ficou claro.',
          message: 'De volta [1@p.12].',
        }),
      },
    ]);
    const away = await service.tutor.ask(
      key,
      ask('Não sei o que é lipídio'),
      turnOf(runner),
    );
    // BR-5: Enzimas, a prerequisite the student does not see, is never offered.
    expect(questions[0]).toContain('Pré-requisitos no percurso: Lipídios.');
    expect(away.detour).toEqual({ node: 'lipidios', name: 'Lipídios' });
    expect(away.messages.at(-1)).toMatchObject({
      strategy: 'detour',
      errorKind: 'concept_gap',
    });
    const back = await service.tutor.ask(key, ask('Entendi'), turnOf(runner));
    expect(questions[1]).toContain('desvio curto sobre Lipídios');
    expect(back.detour).toBeNull();
    expect(back.messages.at(-1)?.reason).toBe('Lipídios ficou claro.');
  });

  it('BR-2: a detour to a prerequisite the person does not see is not opened', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'lacuna conceitual',
          strategy: 'desvio',
          detour: 'Enzimas',
          message: 'Vejamos enzimas [1@p.12].',
        }),
      },
    ]);
    const thread = await service.tutor.ask(key, ask('Não sei'), turnOf(runner));
    expect(thread.detour).toBeNull();
  });

  it('BR-2: a detour to a subject that is not a prerequisite is not opened', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'lacuna conceitual',
          strategy: 'explicação',
          detour: 'Ciclo de Krebs',
          message: 'Outra explicação [1@p.12].',
        }),
      },
    ]);
    const thread = await service.tutor.ask(
      key,
      ask('Não entendi'),
      turnOf(runner),
    );
    expect(thread.detour).toBeNull();
    expect(thread.messages.at(-1)?.strategy).toBe('explanation');
  });

  it('AC-4: a change of strategy says why, in the model’s sentence or else in one of the server’s', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'distração',
          strategy: 'pergunta',
          message: 'O que a fase gasta? [1@p.12]',
        }),
      },
      {
        text: tutorSays({
          kind: 'lacuna conceitual',
          strategy: 'explicação',
          message: 'Explico direto [1@p.12].',
        }),
      },
      {
        text: tutorSays({
          kind: 'falha de transferência',
          strategy: 'casos',
          reason: 'Veja outros casos.',
          message: 'Caso 1 [1@p.12].',
        }),
      },
    ]);
    const first = await service.tutor.ask(key, ask('4'), turnOf(runner));
    expect(first.messages.at(-1)?.reason).toBeNull();
    const second = await service.tutor.ask(key, ask('não sei'), turnOf(runner));
    expect(second.messages.at(-1)?.reason).toBe(
      'Mudei de pergunta socrática para explicação direta porque o erro mostra uma lacuna no conceito.',
    );
    const third = await service.tutor.ask(key, ask('e agora?'), turnOf(runner));
    expect(third.messages.at(-1)?.reason).toBe('Veja outros casos.');
  });

  it('AC-5: "Já sei isso" with three right answers marks the subject known and unlocks the next', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      { text: CHECK },
      { text: RIGHT },
      { text: RIGHT },
      { text: RIGHT },
    ]);
    const opened = await service.tutor.know(key, 'glicolise', turnOf(runner));
    expect(opened.check).toEqual({ total: 3, current: 1 });
    expect(opened.messages.at(-1)?.text).toContain('Pergunta 1 de 3');
    expect(opened.messages.at(-1)?.text).not.toContain('10 etapas');
    await service.tutor.ask(key, ask('2'), turnOf(runner));
    const second = await service.tutor.ask(key, ask('4'), turnOf(runner));
    expect(second.check).toEqual({ total: 3, current: 3 });
    const done = await service.tutor.ask(key, ask('10'), turnOf(runner));
    expect(done.check).toBeNull();
    expect(done.mastered).toBe(true);
    const state = await service.state(key, studentView);
    const krebs = state.path?.items.find(
      (item) => item.node === 'ciclo-de-krebs',
    );
    expect(krebs?.unlocked).toBe(true);
    expect(
      state.path?.items.find((item) => item.node === 'glicolise')?.known,
    ).toBe(true);
  });

  it('AC-6: one wrong answer ends the check, nothing is marked and the lesson goes on', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      { text: CHECK },
      { text: RIGHT },
      { text: WRONG },
    ]);
    await service.tutor.know(key, 'glicolise', turnOf(runner));
    await service.tutor.ask(key, ask('2'), turnOf(runner));
    const failed = await service.tutor.ask(key, ask('7'), turnOf(runner));
    expect(failed.check).toBeNull();
    expect(failed.mastered).toBe(false);
    expect(failed.messages.at(-1)?.text).toContain('vamos continuar a aula');
    expect(failed.messages.at(-1)?.errorKind).toBe('concept_gap');
    const state = await service.state(key, studentView);
    expect(
      state.path?.items.find((item) => item.node === 'glicolise')?.known,
    ).toBe(false);
  });

  it('AC-7: a turn that found nothing in the collection says so and does not invent', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      {
        text: tutorSays({
          strategy: 'explicação',
          message: 'A capital da França é Paris.',
        }),
        sources: [],
      },
      { text: 'Paris.', sources: [] },
    ]);
    const tutor = await service.tutor.ask(
      key,
      ask('Qual é a capital da França?'),
      turnOf(runner),
    );
    expect(tutor.messages.at(-1)?.text).toContain('O acervo não cobre isso');
    const research = await service.tutor.ask(
      key,
      {
        node: 'glicolise',
        ask: { text: 'Capital da França?', mode: 'research', solution: false },
      },
      turnOf(runner),
    );
    expect(research.messages.at(-1)).toMatchObject({ mode: 'research' });
    expect(research.messages.at(-1)?.text).toContain('O acervo não cobre isso');
  });

  it('BR-6: research and tutor turns share the conversation, each with its mode', async () => {
    const { service, key } = await lessonOnPath();
    const { runner, questions } = scriptedRunner([
      { text: 'A glicólise acontece no citosol [1@p.12].' },
      {
        text: tutorSays({
          kind: 'distração',
          strategy: 'pista',
          message: 'Pista [1@p.12].',
        }),
      },
    ]);
    await service.tutor.ask(
      key,
      {
        node: 'glicolise',
        ask: { text: 'Onde acontece?', mode: 'research', solution: false },
      },
      turnOf(runner),
    );
    const thread = await service.tutor.ask(key, ask('4'), turnOf(runner));
    expect(questions[0]).toBe('Onde acontece?');
    expect(questions[1]).toContain('Estudante: Onde acontece?');
    expect(thread.messages.map((one) => [one.role, one.mode])).toEqual([
      ['person', 'research'],
      ['tutor', 'research'],
      ['person', 'tutor'],
      ['tutor', 'tutor'],
    ]);
  });

  it('BR-5: a message citing a source above the person’s level today is left out', async () => {
    const { service, key } = await lessonOnPath();
    const secret: AnswerSource = {
      n: 2,
      id: SECRET,
      title: 'Gabarito da prova',
    };
    const { runner, questions } = scriptedRunner([
      {
        text: tutorSays({
          strategy: 'explicação',
          message: 'Pelo gabarito [2].',
        }),
        sources: [secret],
      },
      { text: tutorSays({ strategy: 'pergunta', message: 'E agora?' }) },
    ]);
    const thread = await service.tutor.ask(
      key,
      ask('me explique'),
      turnOf(runner),
    );
    expect(thread.messages.map((one) => one.role)).toEqual(['person']);
    // Nor does it reach the next request's history.
    await service.tutor.ask(key, ask('e depois?'), turnOf(runner));
    expect(questions[1]).not.toContain('Pelo gabarito');
  });

  it('BR-1 (review R1): a right attempt starts the hints over, so the next exercise begins with a hint', async () => {
    const { service, key } = await lessonOnPath();
    const hint = (message: string) => ({
      text: tutorSays({ kind: 'distração', strategy: 'pista', message }),
    });
    const { runner, questions } = scriptedRunner([
      hint('Confira o investimento [1@p.12].'),
      hint('Some os ATP do pagamento [1@p.12].'),
      // A right attempt confirmed with a question, as a model often does (review R2).
      {
        text: tutorSays({
          kind: 'certo',
          strategy: 'pergunta',
          message: 'Isso. E por quê [1@p.12]?',
        }),
      },
      hint('Releia a fase de pagamento [1@p.12].'),
    ]);
    for (const text of ['4', '6', '2', '8'])
      await service.tutor.ask(key, ask(text), turnOf(runner));
    expect(questions[2]).toContain('Agora mostre a solução comentada');
    expect(questions[3]).not.toContain('Agora mostre a solução comentada');
    const thread = await service.tutor.thread(key, 'glicolise', studentView);
    expect(thread.hints).toBe(1);
    expect(thread.messages.at(-1)?.strategy).toBe('hint');
  });

  it('BR-1 (review R1): a reply without the format is held back unless the solution is due', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      { text: 'Estratégia: solução\nO saldo é 2 ATP [1@p.12].' },
      { text: 'O saldo é 2 ATP: 4 menos 2 [1@p.12].' },
    ]);
    const first = await service.tutor.ask(key, ask('4'), turnOf(runner));
    expect(first.messages.at(-1)?.text).toContain(
      'Ainda não vou dar a solução',
    );
    const asked = await service.tutor.ask(
      key,
      ask('mostre', true),
      turnOf(runner),
    );
    expect(asked.messages.at(-1)?.text).toBe(
      'O saldo é 2 ATP: 4 menos 2 [1@p.12].',
    );
  });

  it('review R3: an empty reply when the solution was asked does not say the solution is held', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      { text: tutorSays({ strategy: 'solução', message: '' }) },
    ]);
    const thread = await service.tutor.ask(
      key,
      ask('mostre', true),
      turnOf(runner),
    );
    expect(thread.messages.at(-1)?.text).toContain('Não consegui escrever');
  });

  it('BR-5 (review R1): a reply that cites the lesson without searching again keeps the lesson’s sources', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'distração',
          strategy: 'pista',
          message: 'Volte ao exemplo [1@p.12].',
        }),
        sources: [],
      },
    ]);
    const thread = await service.tutor.ask(key, ask('4'), turnOf(runner));
    expect(thread.messages.at(-1)?.text).toBe('Volte ao exemplo [1@p.12].');
    expect(thread.messages.at(-1)?.sources[0]?.id).toBe(HANDOUT);
  });

  it('BR-6 (review R1): an answer to an open check is the tutor’s, whatever mode was on', async () => {
    const { service, key } = await lessonOnPath();
    const { runner } = scriptedRunner([{ text: CHECK }, { text: WRONG }]);
    await service.tutor.know(key, 'glicolise', turnOf(runner));
    const thread = await service.tutor.ask(
      key,
      {
        node: 'glicolise',
        ask: { text: '7', mode: 'research', solution: false },
      },
      turnOf(runner),
    );
    const person = thread.messages.filter((one) => one.role === 'person');
    expect(person.at(-1)).toMatchObject({ text: '7', mode: 'tutor' });
  });

  it('BR-4 (review R1): an answer graded after another tab moved the check is refused and marks nothing', async () => {
    const { service, key, store } = await lessonOnPath();
    const { runner } = scriptedRunner([{ text: CHECK }]);
    await service.tutor.know(key, 'glicolise', turnOf(runner));
    const late: ResearchRunnerPort = {
      ...runner,
      async *run(input: ResearchInput): AsyncIterable<ResearchEvent> {
        // Another tab answers while this one is being graded.
        const state = store.tutor.state(key, 'glicolise');
        store.tutor.append(key, 'glicolise', {
          messages: [],
          state: { ...state, check: null },
        });
        yield* scriptedRunner([{ text: RIGHT }]).runner.run(input);
      },
    };
    await expect(
      service.tutor.ask(key, ask('2'), turnOf(late)),
    ).rejects.toMatchObject({ code: 'STUDY_TUTOR_CHANGED' });
    const thread = await service.tutor.thread(key, 'glicolise', studentView);
    expect(thread.messages.at(-1)?.role).toBe('tutor');
    expect(store.tutor.mastered(key).has('glicolise')).toBe(false);
  });

  it('KBC-205 FR-1: a wrong attempt is a miss with help; one right after a hint, right with help; a check answer, alone', async () => {
    const { service, key, store } = await lessonOnPath();
    const { runner } = scriptedRunner([
      {
        text: tutorSays({
          kind: 'distração',
          strategy: 'pista',
          message: 'Confira [1@p.12].',
        }),
      },
      {
        text: tutorSays({
          kind: 'certo',
          strategy: 'resposta',
          message: 'Isso [1@p.12].',
        }),
      },
      { text: CHECK },
      { text: RIGHT },
    ]);
    await service.tutor.ask(key, ask('4'), turnOf(runner));
    await service.tutor.ask(key, ask('2'), turnOf(runner));
    await service.tutor.know(key, 'glicolise', turnOf(runner));
    await service.tutor.ask(key, ask('2'), turnOf(runner));
    const facts = store.evidence
      .all(key)
      .map((one) => [one.kind, one.right, one.support]);
    expect(facts).toEqual([
      ['tutor', false, 'with'],
      ['tutor', true, 'with'],
      ['check', true, 'alone'],
    ]);
  });

  it('the conversation of a subject without a lesson is refused', async () => {
    const { service, key } = setup();
    await expect(
      service.tutor.thread(key, 'glicolise', studentView),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('mastery and progress (KBC-205)', () => {
  const everything = { allows: () => true } as unknown as LevelView;
  const item = (node: string, name: string, goals: number[] = [1]) => ({
    node,
    name,
    depth: 'essential' as const,
    requires: [],
    goals,
  });

  /** A goal whose first line is served by five subjects (all seen by a master's view). */
  function fivePath(card?: string[]) {
    let at = '2026-12-15T10:00:00.000Z';
    const context = setup(ENTRIES, () => at);
    const { store, key } = context;
    const answers = store.goal(key)?.answers;
    if (card && answers) store.saveGoal(key, { answers, card }, at);
    store.savePath(key, {
      origin: 'map',
      docs: [HANDOUT],
      generatedAt: at,
      items: [
        item('metabolismo', 'Metabolismo'),
        item('glicolise', 'Glicólise'),
        item('ciclo-de-krebs', 'Ciclo de Krebs'),
        item('enzimas', 'Enzimas'),
        item('lipidios', 'Lipídios', [1, 2]),
      ],
    });
    return { ...context, setNow: (now: string) => (at = now) };
  }

  const alone = (node: string, at: string) => ({
    node,
    kind: 'activity' as const,
    right: true,
    support: 'alone' as const,
    at,
  });

  it('AC-1: right answers alone in the lesson on one day build; on another day, autonomous', async () => {
    const { service, key, setNow } = fivePath();
    const plan = await service.plan(key, 'glicolise', studentView);
    if (plan.kind !== 'generate') throw new Error('expected a plan');
    const kept = await service.generate(
      key,
      plan,
      turnOf(fakeRunner(PRACTICE).runner),
    );
    const open = kept?.activities.find((one) => one.kind === 'open_exercise');
    const right = fakeRunner(RIGHT).runner;
    const answer = () =>
      service.practice.correct(
        key,
        { node: 'glicolise', activity: open?.id ?? -1, answer: '2 ATP' },
        turnOf(right),
      );
    await answer();
    await answer();
    const sameDay = await service.mastery.progress(key, studentView);
    expect(
      sameDay.subjects.find((one) => one.node === 'glicolise'),
    ).toMatchObject({
      mastery: 'building',
      last: { kind: 'activity', right: true, support: 'alone' },
    });
    setNow('2026-12-16T09:00:00.000Z');
    await answer();
    const next = await service.mastery.progress(key, studentView);
    expect(next.subjects.find((one) => one.node === 'glicolise')?.mastery).toBe(
      'autonomous',
    );
  });

  it('AC-3, BR-4: a line with five subjects, two autonomous, shows 2/5 and the three missing', async () => {
    const { service, key, store } = fivePath();
    for (const node of ['glicolise', 'lipidios']) {
      store.evidence.add(key, alone(node, '2026-12-14T10:00:00.000Z'));
      store.evidence.add(key, alone(node, '2026-12-15T10:00:00.000Z'));
    }
    const progress = await service.mastery.progress(key, everything);
    const [first, second] = progress.goals;
    expect(first).toMatchObject({
      line: 1,
      reached: 2,
      total: 5,
      external: false,
    });
    const missing = progress.subjects
      .filter((one) => first?.subjects.includes(one.node))
      .filter((one) => one.mastery === 'new' || one.mastery === 'building')
      .map((one) => one.name);
    expect(missing).toEqual(['Metabolismo', 'Ciclo de Krebs', 'Enzimas']);
    expect(second).toMatchObject({ line: 2, reached: 1, total: 1 });
  });

  it('BR-5 (level): a subject the person does not see today is neither listed nor counted', async () => {
    const { service, key } = fivePath();
    const progress = await service.mastery.progress(key, studentView);
    expect(progress.subjects.map((one) => one.node)).not.toContain('enzimas');
    expect(progress.goals[0]?.total).toBe(4);
  });

  it('AC-4, BR-5: a state set by hand wins and says so; cleared, the evidence speaks again', async () => {
    const { service, key } = fivePath();
    const set = await service.mastery.adjust(
      key,
      { kind: 'mastery', node: 'glicolise', mastery: 'autonomous' },
      studentView,
    );
    expect(set.subjects.find((one) => one.node === 'glicolise')).toMatchObject({
      mastery: 'autonomous',
      adjusted: true,
    });
    expect(set.goals[0]?.reached).toBe(1);
    const cleared = await service.mastery.adjust(
      key,
      { kind: 'clear', node: 'glicolise' },
      studentView,
    );
    expect(
      cleared.subjects.find((one) => one.node === 'glicolise'),
    ).toMatchObject({
      mastery: 'new',
      adjusted: false,
    });
    await expect(
      service.mastery.adjust(
        key,
        { kind: 'mastery', node: 'enzimas', mastery: 'new' },
        studentView,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('AC-5, BR-6: a lab practice says the AI does not watch it and takes a record by hand', async () => {
    const { service, key } = fivePath([
      'Vou conseguir explicar a glicólise',
      'Vou conseguir executar dosagem de glicose no laboratório',
      'Vou conseguir dizer onde está cada assunto',
    ]);
    const before = await service.mastery.progress(key, studentView);
    expect(before.goals.map((one) => one.external)).toEqual([
      false,
      true,
      false,
    ]);
    const after = await service.mastery.adjust(
      key,
      {
        kind: 'external',
        line: 2,
        note: 'Fiz a dosagem na aula prática de 10/12.',
      },
      studentView,
    );
    expect(after.goals[1]?.records).toEqual([
      expect.objectContaining({
        kind: 'external',
        note: 'Fiz a dosagem na aula prática de 10/12.',
      }),
    ]);
    await expect(
      service.mastery.adjust(
        key,
        { kind: 'external', line: 9, note: 'x' },
        studentView,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('AC-2, BR-3: a diagnostic all right on a subject marks it known and moves the next activity on; a miss is fragile', async () => {
    const { service, key } = fivePath();
    const questions = Array.from({ length: 10 }, (_, n) =>
      [
        `## Pergunta ${n + 1}`,
        `Assunto: ${n < 5 ? 'Metabolismo' : 'Glicólise'}`,
        `Pergunta ${n + 1}?`,
        'Gabarito: 2 [1@p.12]',
      ].join('\n'),
    ).join('\n\n');
    const grades = Array.from({ length: 10 }, (_, n) => ({
      text: n < 5 || n === 9 ? RIGHT : WRONG,
    }));
    const { runner, questions: asked } = scriptedRunner([
      { text: questions },
      ...grades,
    ]);
    const first = await service.mastery.diagnose(key, turnOf(runner));
    expect(first).toMatchObject({
      total: 10,
      current: 1,
      subject: 'Metabolismo',
    });
    expect(JSON.stringify(first)).not.toContain('Gabarito');
    expect(asked[0]).toContain(
      'Metabolismo; Glicólise; Ciclo de Krebs; Lipídios',
    );
    const before = await service.state(key, studentView);
    expect(before.next?.node).toBe('metabolismo');
    let last = first;
    for (let n = 1; n <= 10; n += 1)
      last = await service.mastery.answer(
        key,
        { question: n, answer: 'resposta' },
        turnOf(runner),
      );
    // Glicólise: missed four times, then right on the last question: not fragile (one rule).
    expect(last).toMatchObject({
      current: null,
      known: ['Metabolismo'],
      fragile: [],
    });
    const progress = await service.mastery.progress(key, studentView);
    expect(
      progress.subjects.find((one) => one.node === 'metabolismo'),
    ).toMatchObject({
      mastery: 'autonomous',
      knownFrom: 'diagnostic',
    });
    expect(
      progress.subjects.find((one) => one.node === 'glicolise')?.fragile,
    ).toBe(false);
    const after = await service.state(key, studentView);
    expect(after.next?.node).not.toBe('metabolismo');
  });

  it('FR-2: the diagnostic needs a path, and an open one is resumed, not asked again', async () => {
    const { service, key } = setup();
    const { runner, questions } = scriptedRunner([]);
    await expect(
      service.mastery.diagnose(key, turnOf(runner)),
    ).rejects.toMatchObject({
      code: 'STUDY_DIAGNOSTIC_NO_PATH',
    });
    await expect(
      service.mastery.answer(key, { question: 1, answer: 'x' }, turnOf(runner)),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(questions).toHaveLength(0);
  });

  it('FR-2: an answer to a question the page left behind is refused and not graded', async () => {
    const { service, key, store } = fivePath();
    const questions = Array.from({ length: 10 }, (_, n) =>
      [
        `## Pergunta ${n + 1}`,
        'Assunto: Glicólise',
        `Pergunta ${n + 1}?`,
        'Gabarito: 2 [1@p.12]',
      ].join('\n'),
    ).join('\n\n');
    const { runner, questions: asked } = scriptedRunner([
      { text: questions },
      { text: RIGHT },
    ]);
    await service.mastery.diagnose(key, turnOf(runner));
    await service.mastery.answer(
      key,
      { question: 1, answer: '2' },
      turnOf(runner),
    );
    await expect(
      service.mastery.answer(key, { question: 1, answer: '2' }, turnOf(runner)),
    ).rejects.toMatchObject({ code: 'STUDY_DIAGNOSTIC_MOVED' });
    expect(asked).toHaveLength(2);
    expect(store.evidence.all(key)).toHaveLength(1);
    expect(store.evidence.diagnostic(key)?.index).toBe(1);
  });

  it('FR-2: a diagnostic ending on a miss shows the subject fragile in the summary and the panel alike', async () => {
    const { service, key } = fivePath();
    const questions = Array.from({ length: 10 }, (_, n) =>
      [
        `## Pergunta ${n + 1}`,
        `Assunto: ${n < 5 ? 'Glicólise' : 'Lipídios'}`,
        `Pergunta ${n + 1}?`,
        'Gabarito: 2 [1@p.12]',
      ].join('\n'),
    ).join('\n\n');
    const grades = Array.from({ length: 10 }, (_, n) => ({
      text: n === 0 || n === 9 ? WRONG : RIGHT,
    }));
    const { runner } = scriptedRunner([{ text: questions }, ...grades]);
    await service.mastery.diagnose(key, turnOf(runner));
    let last = null as Awaited<
      ReturnType<typeof service.mastery.answer>
    > | null;
    for (let n = 1; n <= 10; n += 1)
      last = await service.mastery.answer(
        key,
        { question: n, answer: 'x' },
        turnOf(runner),
      );
    expect(last?.fragile).toEqual(['Lipídios']);
    const progress = await service.mastery.progress(key, studentView);
    const fragile = progress.subjects
      .filter((one) => one.fragile)
      .map((one) => one.name);
    expect(fragile).toEqual(['Lipídios']);
  });

  it('FR-1: a card recalled and a tutor attempt judged right are evidence too', async () => {
    const { service, key, store } = fivePath();
    store.cards.add(key, [
      {
        card: {
          node: 'lipidios',
          subject: 'Lipídios',
          kind: 'short',
          origin: 'lesson',
          originKey: 'lesson:lipidios:t:1',
          front: 'O que são lipídios?',
          back: 'Gorduras',
          source: null,
          docs: [],
        },
        schedule: firstSchedule(new Date('2026-12-15T10:00:00.000Z')),
      },
    ]);
    const [card] = store.cards.due(key, '2030-01-01T00:00:00.000Z');
    await service.reviews.grade(
      key,
      { id: card?.id ?? -1, view: studentView },
      'good',
    );
    const kinds = store.evidence
      .all(key)
      .map((one) => [one.node, one.kind, one.right]);
    expect(kinds).toContainEqual(['lipidios', 'card', true]);
  });
});

describe('the plan by time and device (KBC-206)', () => {
  const item = (node: string, name: string, goals: number[] = [1]) => ({
    node,
    name,
    depth: 'essential' as const,
    requires: [],
    goals,
  });

  /** Tuesday 15 Dec 2026, 07:00 in Recife; a path of three subjects. */
  /** The clock the plan reads; a test moves it to replan a later day. */
  const clock = { now: '2026-12-15T10:00:00.000Z' };

  function planned(examDate = '') {
    const at = '2026-12-15T10:00:00.000Z';
    clock.now = at;
    const context = setup(ENTRIES, () => clock.now);
    const { store, key } = context;
    const goal = store.goal(key);
    if (goal)
      store.saveGoal(
        key,
        { answers: { ...goal.answers, examDate }, card: goal.card },
        at,
      );
    store.savePath(key, {
      origin: 'map',
      docs: [HANDOUT],
      generatedAt: at,
      items: [
        item('glicolise', 'Glicólise'),
        item('ciclo-de-krebs', 'Ciclo de Krebs'),
        item('lipidios', 'Lipídios', [2]),
      ],
    });
    return context;
  }

  const dueCards = (store: ReturnType<typeof setup>['store'], n: number) =>
    store.cards.add(
      { person: 'p-1', topic: TOPIC },
      Array.from({ length: n }, (_, i) => ({
        card: {
          node: 'glicolise',
          subject: 'Glicólise',
          kind: 'short' as const,
          origin: 'lesson' as const,
          originKey: `lesson:glicolise:t:${i}`,
          front: `Pergunta ${i}`,
          back: 'B',
          source: null,
          docs: [],
        },
        schedule: firstSchedule(new Date('2026-12-14T10:00:00.000Z')),
      })),
    );

  it('AC-1: 10 min on the phone with 12 cards due: the review first, with its time', async () => {
    const { service, key, store } = planned();
    dueCards(store, 12);
    const plan = await service.plans.plan(
      key,
      { minutes: 10, device: 'phone' },
      studentView,
    );
    expect(plan.activity).toMatchObject({
      kind: 'cards',
      cards: 12,
      minutes: 6,
      reason: 'reviews_due',
    });
  });

  it('AC-2: 60 min on the computer, no reviews, exam in 5 days: a full lesson of the exam’s subject', async () => {
    const { service, key, store } = planned('2026-12-20');
    store.closeLesson(key, 'glicolise', '2026-12-14T10:00:00.000Z');
    service.plans.saveAvailability(key, { blocks: [], weights: { '2': 3 } });
    const plan = await service.plans.plan(
      key,
      { minutes: 60, device: 'desktop' },
      studentView,
    );
    expect(plan.activity).toMatchObject({
      kind: 'lesson',
      node: 'ciclo-de-krebs',
      reason: 'exam_close',
    });
  });

  it('AC-3: a week with no study is replanned: postponed, cut and whether the exam is covered', async () => {
    const { service, key } = planned('2026-12-23');
    // Saved on Tuesday 8 Dec; the days behind (from Monday 14) had no study.
    clock.now = '2026-12-08T10:00:00.000Z';
    service.plans.saveAvailability(key, {
      blocks: [{ days: [1, 2, 3, 4, 5], minutes: 15, device: 'phone' }],
      weights: {},
    });
    const fresh = await service.plans.plan(
      key,
      { device: 'phone' },
      studentView,
    );
    // A week just saved owes nothing.
    expect(fresh.week.postponed).toEqual([]);
    // Monday 21 Dec: last week's five 15-min days asked for all three; the exam on Wednesday
    // 23 leaves Monday and Tuesday, two lessons of 15 min: the third is cut.
    clock.now = '2026-12-21T10:00:00.000Z';
    const { week } = await service.plans.plan(
      key,
      { device: 'phone' },
      studentView,
    );
    expect(week).toMatchObject({
      available: 75,
      planned: ['Glicólise', 'Ciclo de Krebs', 'Lipídios'],
      done: [],
      postponed: ['Glicólise', 'Ciclo de Krebs'],
      cut: ['Lipídios'],
      examCovered: false,
      examDate: '2026-12-23',
    });
  });

  it('AC-4: lessons that took 25 min against 15 estimated raise the estimate', async () => {
    const { service, key } = planned();
    for (let n = 0; n < 10; n += 1)
      service.plans.addTiming(key, { kind: 'lesson', minutes: 25 });
    const plan = await service.plans.plan(
      key,
      { minutes: 60, device: 'desktop' },
      studentView,
    );
    expect(plan.estimates.lesson).toBe(25);
    expect(plan.activity?.minutes).toBe(25);
  });

  it('AC-5: 5 min on the phone, nothing due: a quick question, never a long answer', async () => {
    const { service, key } = planned();
    const plan = await service.plans.plan(
      key,
      { minutes: 5, device: 'phone' },
      studentView,
    );
    expect(plan.activity).toMatchObject({ kind: 'quick', node: 'glicolise' });
  });

  it('negatives: another person has no plan; a weight for a line not on the card is refused', async () => {
    const { service } = planned();
    const other = { person: 'p-2', topic: TOPIC };
    await expect(
      service.plans.plan(other, { device: 'desktop' }, studentView),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(() =>
      service.plans.addTiming(other, { kind: 'lesson', minutes: 5 }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    const { service: mine, key } = planned();
    expect(() =>
      mine.plans.saveAvailability(key, { blocks: [], weights: { '9': 2 } }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('a weight of a goal line removed later is dropped, and the week can be saved again', async () => {
    const { service, key, store } = planned();
    const goal = store.goal(key);
    if (!goal) throw new Error('no goal');
    const longer = [...goal.card, 'Vou conseguir revisar sozinho'];
    store.saveGoal(
      key,
      { answers: goal.answers, card: longer },
      '2026-12-15T10:30:00.000Z',
    );
    service.plans.saveAvailability(key, {
      blocks: [],
      weights: { [String(longer.length)]: 3 },
    });
    // The card shrinks back: the last line's weight has nowhere to go.
    store.saveGoal(
      key,
      { answers: goal.answers, card: goal.card },
      '2026-12-15T11:00:00.000Z',
    );
    const plan = await service.plans.plan(
      key,
      { device: 'desktop' },
      studentView,
    );
    expect(plan.availability.weights).toEqual({});
    expect(() =>
      service.plans.saveAvailability(key, plan.availability),
    ).not.toThrow();
  });
});
