import type { ResearchEvent } from '@kb-chat/contracts';
import { describe, expect, it } from 'vitest';
import { memoryStudyStore } from '../../../test/study-factories.js';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type {
  ResearchInput,
  ResearchRunnerPort,
} from '../../ports/research-runner.js';
import type { VaultReaderPort } from '../../ports/vault-reader.js';
import type { CatalogEntry } from '../catalog/index.js';
import { StudyMap } from './study-map.js';
import { StudyService, type StudyTurn } from './study-service.js';

const TOPIC = 'bioquimica';
const HANDOUT = 'raw/articles/apostila.md';
const SYLLABUS = 'raw/articles/ementa.md';
const NEW_DOC = 'raw/articles/lipidios.md';

const TREE = {
  format: 1,
  nodes: [
    { id: 'enzimas', name: 'Enzimas', parent: null },
    { id: 'bioenergetica', name: 'Bioenergética', parent: null },
    { id: 'glicolise', name: 'Glicólise', parent: null },
  ],
  assignments: {},
};

/** The collection's world: a map (or none), its documents and who sees them. */
function world(options: { map?: boolean; docs?: string[]; hidden?: string[] }) {
  const tree = options.map === false ? null : TREE;
  const extra =
    options.docs?.includes(NEW_DOC) === true
      ? [...TREE.nodes, { id: 'lipidios', name: 'Lipídios', parent: null }]
      : TREE.nodes;
  const vault: VaultReaderPort = {
    listTopics: () => Promise.resolve([]),
    listDocuments: () => Promise.resolve([]),
    readDocument: (_topic, id) =>
      Promise.resolve(
        id === SYLLABUS
          ? '---\ntitle: Ementa\n---\nUnidade 1: Enzimas. Unidade 2: Ciclo de Krebs.'
          : null,
      ),
    readMapFile: (_topic, path) =>
      Promise.resolve(
        path === 'tree.json' && tree
          ? JSON.stringify({ ...tree, nodes: extra })
          : null,
      ),
  };
  const titles: Record<string, string> = {
    [HANDOUT]: 'Apostila de Bioquímica',
    [SYLLABUS]: 'Ementa da disciplina Bioquímica I',
    [NEW_DOC]: 'Lipídios, apostila 2',
  };
  const entries = (options.docs ?? [HANDOUT]).map(
    (id) => ({ id, title: titles[id], media: null }) as unknown as CatalogEntry,
  );
  const hidden = new Set(options.hidden ?? []);
  const view = {
    allows: (_topic: string, doc: { id: string }) => !hidden.has(doc.id),
  } as unknown as LevelView;
  return { vault, entries, view };
}

/** A runner that answers each question with `answerOf(question)`. */
function fakeRunner(answerOf: (question: string) => string, fails = false) {
  const questions: string[] = [];
  const runner: ResearchRunnerPort = {
    model: 'stub/model',
    billing: 'per-token',
    configured: () => true,
    async *run(input: ResearchInput): AsyncIterable<ResearchEvent> {
      questions.push(input.question);
      await Promise.resolve();
      if (fails) {
        yield { type: 'error', code: 'PROVIDER_UNAVAILABLE' };
        return;
      }
      yield { type: 'token', text: answerOf(input.question), segment: 0 };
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

const PATH_ANSWER = [
  '- Enzimas | essencial | precisa: | metas: 1',
  '- Bioenergética | essencial | precisa: | metas: 1, 2',
  '- Glicólise | essencial | precisa: Enzimas; Bioenergética | metas: 2, 3',
].join('\n');

function setup(options: Parameters<typeof world>[0] = {}) {
  const store = memoryStudyStore();
  const shape = { docs: [HANDOUT], ...options };
  const current = { world: world(shape) };
  const readMap = (topic: string, path: string) =>
    current.world.vault.readMapFile?.(topic, path) ?? Promise.resolve(null);
  const service = new StudyService({
    store,
    map: new StudyMap({
      ...current.world.vault,
      readMapFile: (topic, path) => readMap(topic, path),
    }),
    vault: {
      ...current.world.vault,
      readDocument: (topic, id) => current.world.vault.readDocument(topic, id),
    },
    entryOf: (_topic, id) =>
      current.world.entries.find((entry) => entry.id === id),
    entriesOf: () => current.world.entries,
    titleOf: () => 'Bioquímica',
    now: () => '2026-12-15T12:00:00.000Z',
  });
  const key = { person: 'p-1', topic: TOPIC };
  const saveGoal = (purpose: string) =>
    store.saveGoal(
      key,
      {
        answers: {
          purpose,
          deadline: '',
          start: '',
          materials: '',
          examDate: '',
        },
        card: ['Explicar a', 'Resolver b', 'Comparar c'],
      },
      '2026-12-15T12:00:00.000Z',
    );
  saveGoal('passar na prova');
  const turn = (runner: ResearchRunnerPort): StudyTurn => ({
    runner,
    view: current.world.view,
    signal: new AbortController().signal,
  });
  const generate = async (runner: ResearchRunnerPort) => {
    const goal = store.goal(key);
    if (!goal) throw new Error('no goal');
    const plan = await service.paths.plan(key, goal, current.world.view);
    return service.paths.generate(key, plan, turn(runner));
  };
  const state = () => service.state(key, current.world.view);
  const change = (next: Parameters<typeof world>[0]) => {
    current.world = world({ ...shape, ...next });
  };
  return { service, key, store, generate, state, change, saveGoal, turn };
}

describe('the study path (KBC-201)', () => {
  it('AC-2, AC-3, FR-4: from the map, Glicólise needs Enzimas and Bioenergética, and the next is the first unlocked', async () => {
    const { generate, state } = setup();
    const { runner, questions } = fakeRunner(() => PATH_ANSWER);
    expect(await generate(runner)).toBe(true);
    expect(questions[0]).toContain('Percurso de estudo para: Bioquímica');
    const mapLine = questions[0]
      ?.split('\n')
      .find((line) => line.startsWith('Assuntos do mapa do acervo: '));
    expect(mapLine?.split(': ')[1]?.split('; ').sort()).toEqual([
      'Bioenergética',
      'Enzimas',
      'Glicólise',
    ]);
    const shown = await state();
    expect(shown.path?.origin).toBe('map');
    expect(
      shown.path?.items.find((item) => item.node === 'glicolise'),
    ).toMatchObject({
      requires: ['enzimas', 'bioenergetica'],
      unlocked: false,
    });
    expect(shown.next).toEqual({
      node: 'enzimas',
      name: 'Enzimas',
      reason: 'first',
    });
  });

  it('AC-1: a syllabus sent to the collection is what the path follows', async () => {
    const { generate, state } = setup({ docs: [HANDOUT, SYLLABUS] });
    const { runner, questions } = fakeRunner(
      () =>
        '- Enzimas | essencial | metas: 1\n- Ciclo de Krebs | essencial | precisa: Enzimas | metas: 2',
    );
    await generate(runner);
    expect(questions[0]).toContain(
      'Ementa enviada ao acervo, “Ementa da disciplina Bioquímica I”',
    );
    expect(questions[0]).toContain('Unidade 2: Ciclo de Krebs.');
    const shown = await state();
    expect(shown.path?.origin).toBe('syllabus');
    expect(shown.path?.items.map((item) => item.node)).toEqual([
      'enzimas',
      'ciclo-de-krebs',
    ]);
  });

  it('BR-1, level: a syllabus the person may not see is not read', async () => {
    const { generate, state } = setup({
      docs: [HANDOUT, SYLLABUS],
      hidden: [SYLLABUS],
    });
    const { runner, questions } = fakeRunner(() => PATH_ANSWER);
    await generate(runner);
    expect(questions[0]).not.toContain('Ementa');
    expect(questions[0]).not.toContain('Ciclo de Krebs');
    expect((await state()).path?.origin).toBe('map');
  });

  it('BR-1: with no syllabus and no map, the AI proposes from the sources', async () => {
    const { generate, state } = setup({ map: false });
    const { runner, questions } = fakeRunner(() => PATH_ANSWER);
    await generate(runner);
    expect(questions[0]).toContain('O acervo não tem ementa nem mapa');
    expect((await state()).path?.origin).toBe('ai');
  });

  it('AC-4: the goal’s purpose sets the depth', async () => {
    const answerOf = (question: string) =>
      question.includes('curiosidade')
        ? '- Glicólise | opcional | metas: 1'
        : '- Glicólise | aprofundamento | metas: 1';
    const exam = setup();
    await exam.generate(fakeRunner(answerOf).runner);
    const curious = setup();
    curious.saveGoal('curiosidade pessoal');
    await curious.generate(fakeRunner(answerOf).runner);
    expect((await exam.state()).path?.items[0]?.depth).toBe('deep');
    expect((await curious.state()).path?.items[0]?.depth).toBe('optional');
  });

  it('AC-5: an edit that closes a cycle is refused with the explanation, and nothing is kept', async () => {
    const { generate, service, key, store } = setup();
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    const attempt = () =>
      service.paths.edit(key, {
        kind: 'requires',
        node: 'enzimas',
        requires: ['glicolise'],
      });
    expect(attempt).toThrow(AppError);
    try {
      attempt();
    } catch (err) {
      expect((err as AppError).code).toBe('STUDY_PATH_CYCLE');
      expect((err as AppError).details).toEqual({
        explanation:
          'Glicólise já precisa de Enzimas: Enzimas não pode precisar de Glicólise.',
      });
    }
    expect(store.pathEdits(key)).toEqual([]);
  });

  it('AC-6, BR-5: a removed subject and a changed depth survive a new generation', async () => {
    const { generate, service, key, state } = setup();
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    service.paths.edit(key, { kind: 'remove', node: 'bioenergetica' });
    service.paths.edit(key, {
      kind: 'depth',
      node: 'glicolise',
      depth: 'deep',
    });
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    const items = (await state()).path?.items ?? [];
    expect(items.map((item) => item.node)).toEqual(['enzimas', 'glicolise']);
    expect(items[1]).toMatchObject({ depth: 'deep', requires: ['enzimas'] });
  });

  it('FR-4: "já sei" unlocks what needs it', async () => {
    const { generate, service, key, state } = setup();
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    service.paths.edit(key, { kind: 'known', node: 'enzimas', value: true });
    service.paths.edit(key, {
      kind: 'known',
      node: 'bioenergetica',
      value: true,
    });
    const shown = await state();
    expect(shown.next).toEqual({
      node: 'glicolise',
      name: 'Glicólise',
      reason: 'unlocked',
    });
  });

  it('AC-7, FR-5: new documents are suggested, and the path changes only when accepted', async () => {
    const { generate, service, key, state, change } = setup();
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    change({ docs: [HANDOUT, NEW_DOC] });
    const before = await state();
    expect(before.path?.changes).toEqual({
      newDocs: 1,
      suggestions: [{ node: 'lipidios', name: 'Lipídios' }],
    });
    expect(before.path?.items).toHaveLength(3);
    await service.paths.settle(
      key,
      'accept',
      world({ docs: [HANDOUT, NEW_DOC] }).view,
    );
    const after = await state();
    expect(after.path?.changes).toBeNull();
    expect(after.path?.items.at(-1)).toMatchObject({
      node: 'lipidios',
      depth: 'intermediate',
      goals: [],
    });
    // M4: what the person accepted stays when the path is made again.
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    expect((await state()).path?.items.map((item) => item.node)).toContain(
      'lipidios',
    );
  });

  it('FR-5: ignoring keeps the path as it was and stops suggesting', async () => {
    const { generate, service, key, state, change } = setup();
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    change({ docs: [HANDOUT, NEW_DOC] });
    await service.paths.settle(
      key,
      'ignore',
      world({ docs: [HANDOUT, NEW_DOC] }).view,
    );
    const after = await state();
    expect(after.path?.changes).toBeNull();
    expect(after.path?.items).toHaveLength(3);
  });

  it('BR-6, level: a new document the person may not see is no change for them', async () => {
    const { generate, state, change } = setup();
    await generate(fakeRunner(() => PATH_ANSWER).runner);
    change({ docs: [HANDOUT, NEW_DOC], hidden: [NEW_DOC] });
    expect((await state()).path?.changes).toBeNull();
  });

  it('a failed turn keeps no path, and an answer with no subject keeps none either', async () => {
    const { generate, state } = setup();
    await expect(
      generate(fakeRunner(() => PATH_ANSWER, true).runner),
    ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    expect(await generate(fakeRunner(() => 'Não sei.').runner)).toBe(false);
    expect((await state()).path).toBeNull();
  });

  it('an edit with no path is a 404', async () => {
    const { service, key } = setup();
    expect(() =>
      service.paths.edit(key, { kind: 'remove', node: 'enzimas' }),
    ).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});
