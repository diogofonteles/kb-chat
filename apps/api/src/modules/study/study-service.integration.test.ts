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
