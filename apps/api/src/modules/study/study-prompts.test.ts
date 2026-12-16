import { describe, expect, it } from 'vitest';
import {
  cardLines,
  fallbackCard,
  pathQuestion,
  threeSentences,
  withUncitedTutor,
} from './study-prompts.js';

describe('study prompts (KBC-200)', () => {
  it('keeps at most eight distinct "Vou conseguir" lines, without citations or bold', () => {
    const answer = [
      'Aqui está:',
      ...Array.from(
        { length: 10 },
        (_, i) => `- **Vou conseguir** item ${i} [2@p.3]`,
      ),
      '- Vou conseguir item 0 [2@p.3]',
    ].join('\n');
    const lines = cardLines(answer);
    expect(lines).toHaveLength(8);
    expect(lines[0]).toBe('Vou conseguir item 0');
  });

  it('a card from the map always has three to eight lines', () => {
    expect(fallbackCard([])).toHaveLength(3);
    expect(
      fallbackCard(Array.from({ length: 20 }, (_, i) => `S${i}`)),
    ).toHaveLength(8);
  });

  it('cuts the tutor’s comment at three sentences, keeping a citation with its sentence', () => {
    expect(threeSentences('Um [1@p.2]. Dois! Três? Quatro.')).toBe(
      'Um [1@p.2]. Dois! Três?',
    );
    expect(threeSentences('Sem ponto final')).toBe('Sem ponto final');
  });

  it('BR-3: drops citations only inside the tutor’s explanation', () => {
    const body =
      'Fato [1@p.2].\n\n> **Explicação do tutor:** analogia [1@p.2].';
    expect(withUncitedTutor(body)).toBe(
      'Fato [1@p.2].\n\n> **Explicação do tutor:** analogia.',
    );
  });

  it('I3: with a syllabus, the path question also names the map subjects to reuse', () => {
    const question = pathQuestion({
      topicTitle: 'Bioquímica',
      purpose: 'prova',
      card: ['Vou conseguir a'],
      syllabus: { title: 'Ementa', text: 'Unidade 1: Metabolismo energético.' },
      subjects: ['Glicólise', 'Ciclo de Krebs'],
    });
    expect(question).toContain('Unidade 1: Metabolismo energético.');
    expect(question).toContain(
      'escreva-o com o nome do mapa: Glicólise; Ciclo de Krebs',
    );
  });
});
