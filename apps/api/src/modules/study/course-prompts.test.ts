import { describe, expect, it } from 'vitest';
import { disciplinesOf, proposedStatus } from './course-prompts.js';

describe('reading a curriculum (KBC-207)', () => {
  it('D2: proposes done, current and future by the semester the person is in', () => {
    expect([1, 4, 6].map((one) => proposedStatus(one, 4))).toEqual([
      'done',
      'current',
      'future',
    ]);
  });

  it('AC-1/AC-2: parses lines, keys them and keeps prerequisites among them', () => {
    const answer = [
      'Aqui está:',
      '2 | Bioquímica | ',
      '4 | Fisiologia',
      '6 | Nutrição Clínica | bioquimica; Fisiologia; Inexistente',
      '6 | Nutrição clínica | ',
      '40 | Fora | ',
    ].join('\n');
    expect(disciplinesOf(answer, 4)).toEqual([
      expect.objectContaining({
        key: 'bioquimica',
        name: 'Bioquímica',
        semester: 2,
        status: 'done',
        requires: [],
      }),
      expect.objectContaining({ key: 'fisiologia', status: 'current' }),
      expect.objectContaining({
        key: 'nutricao-clinica',
        status: 'future',
        requires: ['bioquimica', 'fisiologia'],
        topic: null,
        weight: 1,
        deadlines: [],
      }),
    ]);
  });

  it('AC-5: an answer with no lines is no discipline', () => {
    expect(disciplinesOf('NENHUMA', 1)).toEqual([]);
  });
});
