import { describe, expect, it } from 'vitest';
import {
  DIAGNOSTIC_START,
  diagnosticQuestion,
  parseDiagnostic,
} from './progress-prompts.js';

const SUBJECTS = [
  { node: 'bioenergetica', name: 'Bioenergética' },
  { node: 'glicolise', name: 'Glicólise' },
];

describe('diagnostic prompts (KBC-205)', () => {
  it('names the subjects on its first line and asks for 10 to 15 rising questions', () => {
    const question = diagnosticQuestion(SUBJECTS);
    expect(question.split('\n')[0]).toBe(
      `${DIAGNOSTIC_START} Bioenergética; Glicólise`,
    );
    expect(question).toContain('de 10 a 15 perguntas');
    expect(question).toContain('dificuldade crescente');
  });

  it('reads each question with its subject and key; drops one off the path or without a key', () => {
    const read = parseDiagnostic(
      [
        '## Pergunta 1',
        'Assunto: bioenergetica',
        'O que é ATP?',
        'Gabarito: a moeda de energia [1@p.3]',
        '## Pergunta 2',
        '**Assunto:** Lipídios',
        'Fora do percurso?',
        'Gabarito: sim',
        '## Pergunta 3',
        'Assunto: Glicólise',
        'Sem gabarito?',
      ].join('\n'),
      SUBJECTS,
    );
    expect(read).toEqual([
      {
        node: 'bioenergetica',
        name: 'Bioenergética',
        body: 'O que é ATP?',
        key: 'a moeda de energia [1@p.3]',
      },
    ]);
  });

  it('keeps at most 15 questions', () => {
    const many = Array.from(
      { length: 20 },
      (_, n) =>
        `## Pergunta ${n + 1}\nAssunto: Glicólise\nQ${n}?\nGabarito: ${n}`,
    ).join('\n');
    expect(parseDiagnostic(many, SUBJECTS)).toHaveLength(15);
  });
});
