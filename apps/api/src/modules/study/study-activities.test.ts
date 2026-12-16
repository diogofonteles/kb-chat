import type { ResearchEvent } from '@kb-chat/contracts';
import { describe, expect, it } from 'vitest';
import {
  inLessonOrder,
  interleavingOffered,
  parseActivities,
  parseCorrection,
  splitKey,
  withoutKeyStream,
} from './study-activities.js';

const LESSON = [
  'Intro sem título [1@p.2].',
  '## Explicação',
  'A glicólise quebra a glicose [1@p.12].',
  '## Exemplo resolvido',
  'Saldo: 4 − 2 = 2 ATP [1@p.13].',
  '## Exercício com passos faltando',
  'Saldo: 4 − ___ = ___ ATP.',
  '## **Exercício aberto**',
  'Qual o saldo de duas glicoses?',
  '## Pergunta sem consulta',
  'O que a glicólise produz?',
  '## Gabarito',
  '4: 2 e 2 [1@p.13]',
  '5: 4 ATP de saldo',
  'critério: mostrar a conta',
  '6: piruvato e ATP',
].join('\n');

describe('lesson activities (KBC-202)', () => {
  it('BR-2, BR-3: reads the sections by heading and keeps each exercise’s key apart', () => {
    const activities = parseActivities(LESSON);
    expect(activities.map((one) => one.kind)).toEqual([
      'explanation',
      'explanation',
      'worked_example',
      'faded_exercise',
      'open_exercise',
      'retrieval',
    ]);
    expect(activities[3]?.key).toBe('2 e 2 [1@p.13]');
    expect(activities[4]?.key).toBe(
      '4 ATP de saldo\ncritério: mostrar a conta',
    );
    expect(activities.every((one) => !one.body.includes('Gabarito'))).toBe(
      true,
    );
    expect(splitKey(LESSON)[0]).not.toContain('piruvato e ATP');
  });

  it('AC-1: a new subject starts with the worked example, then the exercise with steps missing', () => {
    const order = inLessonOrder(parseActivities(LESSON), false);
    expect(order.slice(0, 2).map((one) => one.kind)).toEqual([
      'worked_example',
      'faded_exercise',
    ]);
    expect(order.at(-1)?.kind).toBe('retrieval');
  });

  it('AC-2: a subject already studied starts with a question with no material at hand', () => {
    const order = inLessonOrder(parseActivities(LESSON), true);
    expect(order[0]?.kind).toBe('retrieval');
    expect(order[0]?.id).toBe(5);
  });

  it('AC-5, BR-6: an interleaved list needs two related subjects studied', () => {
    const related = (a: string, b: string) =>
      [a, b].sort().join() === 'enzimas,glicolise';
    expect(interleavingOffered(new Set(['glicolise']), related)).toBe(false);
    expect(
      interleavingOffered(new Set(['glicolise', 'lipidios']), related),
    ).toBe(false);
    expect(
      interleavingOffered(new Set(['enzimas', 'glicolise']), related),
    ).toBe(true);
  });

  it('BR-4: reads the grade, the error’s kind and the comment, in the forms models write', () => {
    expect(
      parseCorrection(
        '**Nota:** 0,5\nTipo de erro: lacuna conceitual\nComentário: falta o gasto [1@p.13].\nReveja a fase de investimento.',
      ),
    ).toEqual({
      score: 0.5,
      errorKind: 'concept_gap',
      comment: 'falta o gasto [1@p.13].\nReveja a fase de investimento.',
    });
    expect(
      parseCorrection(
        'Nota: 7/10\nTipo de erro: distração\nComentário: conta errada.',
      ),
    ).toMatchObject({
      score: 0.7,
      errorKind: 'distraction',
    });
    expect(
      parseCorrection('Nota: 100%\nTipo de erro: nenhum\nComentário: certo.'),
    ).toMatchObject({
      score: 1,
      errorKind: null,
    });
    expect(
      parseCorrection(
        'Nota: 0\nTipo de erro: falha de transferência\nComentário: x',
      ),
    ).toMatchObject({
      errorKind: 'transfer_failure',
    });
    expect(parseCorrection('Sem formato nenhum.')).toBeNull();
  });

  const streamed = (chunks: readonly ResearchEvent[]) => {
    const sent: ResearchEvent[] = [];
    const send = withoutKeyStream<ResearchEvent>((event) => sent.push(event));
    for (const chunk of chunks) send(chunk);
    const text = sent
      .map((event) => (event.type === 'token' ? event.text : ''))
      .join('');
    return { sent, text };
  };
  const token = (text: string, segment = 0): ResearchEvent => ({
    type: 'token',
    text,
    segment,
  });
  const done: ResearchEvent = {
    type: 'done',
    usd: 0,
    billing: 'per-token',
    model: 'stub/model',
    interrupted: false,
    steps: 1,
  };

  it.each([
    '### Gabarito',
    '**Gabarito:**',
    '# Gabaritos',
    'Gabarito',
    '  ## gabarito das questões',
    '## *Gabarito*',
    '- **Gabarito**',
    '> Gabarito:',
    '1. Gabarito',
    '***Gabarito***',
    '**_Gabarito_**',
    '## 📝 Gabarito',
    '• Gabarito',
    '| Gabarito |',
  ])('BR-3: a key headed "%s" is neither streamed nor kept', (heading) => {
    const answer = `## Exercício aberto\nQual o saldo?\n${heading}\n1: saldo de 2 ATP`;
    const { text } = streamed([
      token(answer.slice(0, 20)),
      token(answer.slice(20)),
      done,
    ]);
    expect(text).toContain('Qual o saldo?');
    expect(text).not.toContain('saldo de 2 ATP');
    expect(text.toLowerCase()).not.toContain('gaba');
    const [activity] = parseActivities(answer);
    expect(activity?.body).toBe('Qual o saldo?');
    expect(activity?.key).toBe('saldo de 2 ATP');
  });

  it('BR-3: a heading cut between tokens sends no part of it', () => {
    const { text } = streamed([
      token('## Exercício aberto\nQual o saldo?\n## Gaba'),
      token('rito\n1: 2 ATP'),
      done,
    ]);
    expect(text).toBe('## Exercício aberto\nQual o saldo?\n');
  });

  it('BR-3: a line still being written goes out at the end of the turn', () => {
    const { text, sent } = streamed([token('Qual o saldo de ATP?'), done]);
    expect(text).toBe('Qual o saldo de ATP?');
    expect(sent.at(-1)?.type).toBe('done');
  });

  it('BR-3: a retracted draft that named the key does not silence the answer', () => {
    const { text } = streamed([
      token('rascunho\n## Gabarito\n1: x\n', 0),
      { type: 'retract', segment: 0 },
      token('## Explicação\nA glicose vira piruvato.\n', 1),
      done,
    ]);
    expect(text).toContain('A glicose vira piruvato.');
    expect(text).not.toContain('1: x');
  });

  it('BR-5: an activity asked for later comes after the lesson’s own, whatever its kind', () => {
    const order = inLessonOrder(
      [
        ...parseActivities(LESSON),
        {
          id: 6,
          kind: 'worked_example' as const,
          body: 'Outro.',
          key: '',
          added: true,
        },
      ],
      false,
    );
    expect(order.at(-1)?.id).toBe(6);
    expect(order[0]?.kind).toBe('worked_example');
  });

  it('BR-4: reads a correction written as a list', () => {
    expect(
      parseCorrection(
        '- **Nota**: 0,5\n- **Tipo de erro**: distração\n- **Comentário**: faltou o sinal.',
      ),
    ).toEqual({
      score: 0.5,
      errorKind: 'distraction',
      comment: 'faltou o sinal.',
    });
    expect(
      parseCorrection(
        '1. Nota: 1\n2. Tipo de erro: nenhum\n3. Comentário: certo.',
      ),
    ).toMatchObject({ score: 1, errorKind: null, comment: 'certo.' });
  });

  it('BR-3: the word "gabarito" in the middle of a line hides nothing', () => {
    const { text } = streamed([
      token('Veja o '),
      token('gabarito abaixo e siga.\n'),
      token('## Exemplo resolvido\nSaldo de 2 ATP.\n'),
      done,
    ]);
    expect(text).toBe(
      'Veja o gabarito abaixo e siga.\n## Exemplo resolvido\nSaldo de 2 ATP.\n',
    );
  });
});
