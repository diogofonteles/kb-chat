import type { StudyPathEdit, StudyPathItem } from '@kb-chat/contracts';
import { describe, expect, it } from 'vitest';
import {
  PathCycleError,
  applyEdits,
  checkEdit,
  inStudyOrder,
  nextInPath,
  parsePath,
  pathEntries,
  slugOf,
} from './study-path.js';

const item = (
  node: string,
  requires: string[] = [],
  over: Partial<StudyPathItem> = {},
): StudyPathItem => ({
  node,
  name: node[0]?.toUpperCase() + node.slice(1),
  depth: 'essential',
  requires,
  goals: [1],
  ...over,
});

const GENERATED = [
  item('enzimas'),
  item('bioenergetica'),
  item('glicolise', ['enzimas', 'bioenergetica']),
  item('lipidios', [], { depth: 'optional', goals: [] }),
];

describe('study path rules (KBC-201)', () => {
  it('AC-5: a need that closes a cycle is refused with the explanation', () => {
    const edit = {
      kind: 'requires' as const,
      node: 'enzimas',
      requires: ['glicolise'],
    };
    expect(() => checkEdit(GENERATED, edit)).toThrow(PathCycleError);
    try {
      checkEdit(GENERATED, edit);
    } catch (err) {
      expect((err as PathCycleError).explanation).toBe(
        'Glicolise já precisa de Enzimas: Enzimas não pode precisar de Glicolise.',
      );
    }
    expect(() =>
      checkEdit(GENERATED, {
        kind: 'requires',
        node: 'enzimas',
        requires: ['enzimas'],
      }),
    ).toThrow('Enzimas não pode precisar de si mesmo.');
    expect(() =>
      checkEdit(GENERATED, {
        kind: 'requires',
        node: 'lipidios',
        requires: ['glicolise'],
      }),
    ).not.toThrow();
  });

  it('AC-6: a removed subject stays out of a new generation, and its needers no longer wait for it', () => {
    const edits = [{ kind: 'remove' as const, node: 'bioenergetica' }];
    const regenerated = [...GENERATED, item('ciclo', ['glicolise'])];
    const path = applyEdits(regenerated, edits);
    expect(path.items.map((one) => one.node)).toEqual([
      'enzimas',
      'glicolise',
      'lipidios',
      'ciclo',
    ]);
    expect(
      path.items.find((one) => one.node === 'glicolise')?.requires,
    ).toEqual(['enzimas']);
    expect(path.removed.has('bioenergetica')).toBe(true);
  });

  it('BR-5: the person’s edits win, and an edit of a subject no longer there is skipped', () => {
    const path = applyEdits(GENERATED, [
      { kind: 'depth', node: 'lipidios', depth: 'deep' },
      { kind: 'known', node: 'enzimas', value: true },
      { kind: 'move', node: 'lipidios', to: 0 },
      { kind: 'depth', node: 'gone', depth: 'deep' },
      { kind: 'known', node: 'enzimas', value: false },
      { kind: 'known', node: 'bioenergetica', value: true },
    ]);
    expect(path.items[0]).toMatchObject({ node: 'lipidios', depth: 'deep' });
    expect([...path.known]).toEqual(['bioenergetica']);
  });

  it('merging takes the needs and goals along; who needed it needs the other', () => {
    const path = applyEdits(
      [...GENERATED, item('ciclo', ['bioenergetica'], { goals: [3] })],
      [{ kind: 'merge', node: 'bioenergetica', into: 'enzimas' }],
    );
    expect(path.items.map((one) => one.node)).not.toContain('bioenergetica');
    expect(path.items.find((one) => one.node === 'ciclo')?.requires).toEqual([
      'enzimas',
    ]);
    expect(
      path.items.find((one) => one.node === 'glicolise')?.requires,
    ).toEqual(['enzimas']);
  });

  it('BR-4: the order puts each subject after what it needs, otherwise keeping the given order', () => {
    const order = inStudyOrder([
      item('glicolise', ['enzimas']),
      item('lipidios'),
      item('enzimas'),
    ]);
    expect(order.map((one) => one.node)).toEqual([
      'lipidios',
      'enzimas',
      'glicolise',
    ]);
  });

  it('FR-4: the next activity is the first subject whose needs are studied or known', () => {
    const path = applyEdits(GENERATED, [
      { kind: 'known', node: 'enzimas', value: true },
    ]);
    const first = pathEntries(path, new Set());
    // Nothing it needs: it just comes next, it was not "unlocked" (M2).
    expect(nextInPath(first)).toEqual({
      node: 'bioenergetica',
      name: 'Bioenergetica',
      reason: 'continue',
    });
    const later = pathEntries(path, new Set(['bioenergetica']));
    expect(later.find((one) => one.node === 'glicolise')?.unlocked).toBe(true);
    expect(nextInPath(later)).toEqual({
      node: 'glicolise',
      name: 'Glicolise',
      reason: 'unlocked',
    });
    expect(
      nextInPath(pathEntries(applyEdits(GENERATED, []), new Set())),
    ).toEqual({
      node: 'enzimas',
      name: 'Enzimas',
      reason: 'first',
    });
  });

  it('FR-1, BR-3: reads the AI’s lines, matches the map’s names and makes a subject that serves no goal optional', () => {
    const answer = [
      'Percurso sugerido:',
      '- Enzimas | essencial | precisa: | metas: 1',
      '- **Bioenergética** | intermediária | metas: 2',
      '- Glicólise | essencial | precisa: Enzimas; Bioenergética; Desconhecido | metas: 1, 3, 9',
      '- Lipídios | aprofundamento | precisa: | metas:',
      '- Glicólise | essencial | metas: 1',
      'texto solto sem barra',
    ].join('\n');
    const items = parsePath(
      answer,
      [
        { node: 'glicolise', name: 'Glicólise' },
        { node: 'enzimas', name: 'Enzimas' },
      ],
      3,
    );
    expect(items).toEqual([
      {
        node: 'enzimas',
        name: 'Enzimas',
        depth: 'essential',
        requires: [],
        goals: [1],
      },
      {
        node: 'bioenergetica',
        name: 'Bioenergética',
        depth: 'intermediate',
        requires: [],
        goals: [2],
      },
      {
        node: 'glicolise',
        name: 'Glicólise',
        depth: 'essential',
        requires: ['enzimas', 'bioenergetica'],
        goals: [1, 3],
      },
      {
        node: 'lipidios',
        name: 'Lipídios',
        depth: 'optional',
        requires: [],
        goals: [],
      },
    ]);
  });

  it('a generated cycle loses the need that closes it', () => {
    const items = parsePath(
      [
        '- A | essencial | precisa: B | metas: 1',
        '- B | essencial | precisa: A | metas: 1',
      ].join('\n'),
      [],
      3,
    );
    expect(items.map((one) => [one.node, one.requires])).toEqual([
      ['a', ['b']],
      ['b', []],
    ]);
  });

  it('a new subject’s id is its folded name', () => {
    expect(slugOf('Ciclo de Krebs (TCA)')).toBe('ciclo-de-krebs-tca');
  });

  it('M1: with every subject done, the next activity is to review the last one studied', () => {
    const done = pathEntries(
      applyEdits(GENERATED, [{ kind: 'known', node: 'lipidios', value: true }]),
      new Set(['enzimas', 'bioenergetica', 'glicolise']),
    );
    expect(nextInPath(done)).toEqual({
      node: 'glicolise',
      name: 'Glicolise',
      reason: 'done',
    });
  });

  it('BR-5: a need the person set wins over a new generation that says the opposite', () => {
    const mine: StudyPathEdit[] = [
      { kind: 'requires', node: 'glicolise', requires: ['enzimas'] },
    ];
    const regenerated = [item('glicolise'), item('enzimas', ['glicolise'])];
    const path = applyEdits(regenerated, mine);
    expect(
      path.items.find((one) => one.node === 'glicolise')?.requires,
    ).toEqual(['enzimas']);
    expect(path.items.find((one) => one.node === 'enzimas')?.requires).toEqual(
      [],
    );
  });

  it('B3: moving up counts places in the order shown, not in the stored list', () => {
    // Shown as a, b, c (b needs a): "Subir c" puts c between a and b.
    const stored = [item('b', ['a']), item('a'), item('c')];
    const moved = applyEdits(stored, [{ kind: 'move', node: 'c', to: 1 }]);
    expect(inStudyOrder(moved.items).map((one) => one.node)).toEqual([
      'a',
      'c',
      'b',
    ]);
    const down = applyEdits(stored, [{ kind: 'move', node: 'a', to: 1 }]);
    // a cannot pass b's need: it stays first.
    expect(inStudyOrder(down.items).map((one) => one.node)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('I2: a merge that would make a subject need itself is refused', () => {
    const items = [item('a'), item('b', ['a']), item('c', ['b'])];
    expect(() =>
      checkEdit(items, { kind: 'merge', node: 'c', into: 'a' }),
    ).toThrow(PathCycleError);
    expect(() =>
      checkEdit(items, { kind: 'merge', node: 'b', into: 'c' }),
    ).not.toThrow();
  });

  it('I4: reads a Markdown table, depths with punctuation and other labels for needs', () => {
    const answer = [
      '| Assunto | Profundidade | Pré-requisitos | Metas |',
      '|---|---|---|---|',
      '| **Enzimas** | Essencial. | — | metas: 1 |',
      '| Glicólise | Aprofundamento | pré-requisitos: Enzimas | objetivos: 2 |',
    ].join('\n');
    expect(parsePath(answer, [], 3)).toEqual([
      {
        node: 'enzimas',
        name: 'Enzimas',
        depth: 'essential',
        requires: [],
        goals: [1],
      },
      {
        node: 'glicolise',
        name: 'Glicólise',
        depth: 'deep',
        requires: ['enzimas'],
        goals: [2],
      },
    ]);
  });

  it('I1: keeps at most 50 needs and never takes a prototype key for a depth', () => {
    const names = Array.from({ length: 60 }, (_, at) => `Assunto ${at}`);
    const answer = [
      ...names.map((name) => `- ${name} | essencial | metas: 1`),
      `- Final | constructor | precisa: ${names.join('; ')} | metas: 1`,
    ].join('\n');
    const last = parsePath(answer, [], 2).at(-1);
    expect(last?.requires).toHaveLength(50);
    expect(last?.depth).toBe('intermediate');
  });

  it('R2-1: a table names its columns in the header; citation markers are not names', () => {
    const answer = [
      '| Assunto | Profundidade | Pré-requisitos | Metas |',
      '| --- | --- | --- | --- |',
      '| Enzimas [1] | essencial | — | 1 |',
      '| Ciclo de Krebs [2] | aprofundamento | Enzimas [1] | 2, 3 |',
    ].join('\n');
    expect(parsePath(answer, [], 3)).toEqual([
      {
        node: 'enzimas',
        name: 'Enzimas',
        depth: 'essential',
        requires: [],
        goals: [1],
      },
      {
        node: 'ciclo-de-krebs',
        name: 'Ciclo de Krebs',
        depth: 'deep',
        requires: ['enzimas'],
        goals: [2, 3],
      },
    ]);
  });

  it('R3: the app’s citations, a list after a table, colons in cells and the subject in any column', () => {
    const answer = [
      '| Nº | Assunto | Profundidade | Pré-requisitos | Metas |',
      '|:---:|---|---|---|---|',
      '| 1 | Enzimas [1@p.2] | essencial | — | Meta 1: prova |',
      '| 2 | Glicólise | essencial | Enzimas: cinética, Enzimas [2@3:10] | 2 |',
      '',
      '- Lipídios | essencial | metas: 1',
    ].join('\n');
    const items = parsePath(answer, [], 3);
    expect(
      items.map((one) => [one.node, one.depth, one.requires, one.goals]),
    ).toEqual([
      ['enzimas', 'essential', [], [1]],
      ['glicolise', 'essential', ['enzimas'], [2]],
      ['lipidios', 'essential', [], [1]],
    ]);
  });
});
