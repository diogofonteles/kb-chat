import { describe, expect, it } from 'vitest';
import {
  CHECK_START,
  TUTOR_START,
  checkQuestion,
  parseTutorReply,
  tutorQuestion,
  type TutorContext,
} from './tutor-prompts.js';

const CONTEXT: TutorContext = {
  name: 'Glicólise',
  lesson: 'A glicólise quebra a glicose [1@p.12].',
  prerequisites: ['Enzimas', 'Lipídios'],
  history: [
    { role: 'person', text: 'Onde acontece?' },
    { role: 'tutor', text: 'No citosol [1@p.12].' },
  ],
  message: 'O saldo é 4',
  solution: false,
  hints: 1,
  strategy: 'hint',
  detour: null,
};

describe('tutorQuestion (KBC-204)', () => {
  it('BR-1: before the solution is due, asks only for the smallest hint', () => {
    const question = tutorQuestion(CONTEXT);
    expect(question.startsWith(`${TUTOR_START} Glicólise`)).toBe(true);
    expect(question).toContain('Pistas já dadas: 1 de 2');
    expect(question).toContain('nunca a solução');
    expect(question).toContain(
      'Pré-requisitos no percurso: Enzimas; Lipídios.',
    );
    expect(question).toContain('Estudante: Onde acontece?');
    expect(question).toContain('Última mensagem do estudante: «O saldo é 4»');
    expect(question).not.toContain('Vocês estão num desvio');
  });

  it('BR-1 and BR-2: the solution when due, and the way back from an open detour', () => {
    const question = tutorQuestion({
      ...CONTEXT,
      prerequisites: [],
      solution: true,
      detour: { node: 'enzimas', name: 'Enzimas' },
    });
    expect(question).toContain('Agora mostre a solução comentada');
    expect(question).toContain('Pré-requisitos no percurso: nenhum.');
    expect(question).toContain('Vocês estão num desvio curto sobre Enzimas');
  });

  it('BR-4: the check asks for one to three keyed questions', () => {
    const question = checkQuestion({ name: 'Glicólise', lesson: 'Aula.' });
    expect(question.startsWith(`${CHECK_START} Glicólise`)).toBe(true);
    expect(question).toContain('## Gabarito');
  });
});

describe('parseTutorReply (KBC-204)', () => {
  it('reads every field and the message after it', () => {
    const reply = parseTutorReply(
      [
        '**Tipo de erro:** lacuna conceitual',
        '- Estratégia: Desvio',
        'Desvio: «Enzimas».',
        'Motivo: Falta o fundamento.',
        'Mensagem:',
        'Vamos ver enzimas [1@p.12].',
        'Depois voltamos.',
      ].join('\n'),
    );
    expect(reply).toEqual({
      errorKind: 'concept_gap',
      right: false,
      strategy: 'detour',
      detour: 'Enzimas',
      reason: 'Falta o fundamento.',
      message: 'Vamos ver enzimas [1@p.12].\nDepois voltamos.',
    });
  });

  it('"fim" closes a detour; "nada", "nenhum" and nothing open none', () => {
    const of = (detour: string) =>
      parseTutorReply(`Estratégia: explicação\nDesvio: ${detour}\nMensagem: Oi`)
        .detour;
    expect(of('fim')).toBe('end');
    expect(of('nada')).toBeNull();
    expect(of('nenhum')).toBeNull();
    expect(of('')).toBeNull();
  });

  it('a message on the label line, and no reason when none is given', () => {
    const reply = parseTutorReply(
      'Tipo de erro: nenhum\nEstratégia: solução\nMensagem: 2 ATP [1].',
    );
    expect(reply).toMatchObject({
      errorKind: null,
      strategy: 'solution',
      reason: null,
      message: '2 ATP [1].',
    });
  });

  it('a reply without the format is all message, with nothing known', () => {
    expect(parseTutorReply('Só um texto.')).toEqual({
      errorKind: null,
      right: false,
      strategy: null,
      detour: null,
      reason: null,
      message: 'Só um texto.',
    });
  });

  it('an unknown strategy is left unknown', () => {
    expect(
      parseTutorReply('Estratégia: improviso\nMensagem: x').strategy,
    ).toBeNull();
  });

  it('a reply with fields but no "Mensagem:" shows the rest without the field lines', () => {
    expect(
      parseTutorReply(
        'Tipo de erro: distração\nEstratégia: pista\nConfira o investimento.',
      ),
    ).toMatchObject({ strategy: 'hint', message: 'Confira o investimento.' });
  });

  it('BR-1 (review R2, R3): a right attempt is asked for as "certo" and read back as right; "nenhum" is no attempt', () => {
    expect(tutorQuestion(CONTEXT)).toContain(
      'Quando a tentativa estiver certa, escreva "Tipo de erro: certo"',
    );
    expect(
      parseTutorReply(
        'Tipo de erro: certo\nEstratégia: pergunta\nMensagem: Isso.',
      ).right,
    ).toBe(true);
    expect(
      parseTutorReply(
        'Tipo de erro: nenhum\nEstratégia: pista\nMensagem: Outra.',
      ).right,
    ).toBe(false);
    expect(parseTutorReply('Estratégia: pergunta\nMensagem: E?').right).toBe(
      false,
    );
  });
});
