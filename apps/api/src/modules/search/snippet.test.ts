import { describe, expect, it } from 'vitest';
import { cleanSnippet, snippetPages } from './snippet.js';

const body =
  'A NATUREZA SÉTUPLA\n\nTodas as manifestações vibratórias compreendem a setuplicidade.\nO ser humano tem sete corpos.';

describe('cleanSnippet', () => {
  it('keeps body lines and strips QMD line numbers and hunk headers', () => {
    const raw =
      '58: @@ -57,3 @@ (56 before)\n59: Todas as manifestações vibratórias compreendem a setuplicidade.\n60: O ser humano tem sete corpos.';
    expect(cleanSnippet(raw, { body, summary: 'resumo' })).toBe(
      'Todas as manifestações vibratórias compreendem a setuplicidade. O ser humano tem sete corpos.',
    );
  });

  it('uses the summary when the snippet fell inside the frontmatter', () => {
    const raw =
      '11: @@ -10,4 @@\n12:     - document\n13: title: A  NATUREZA  SÉTUPLA\n14: type: source';
    expect(
      cleanSnippet(raw, {
        body,
        summary: 'A aula apresenta a natureza sétupla.',
      }),
    ).toBe('A aula apresenta a natureza sétupla.');
  });

  it('falls back to the start of the body without a summary', () => {
    expect(cleanSnippet('title: x', { body, summary: null })).toMatch(
      /^A NATUREZA SÉTUPLA Todas/,
    );
  });

  it('accepts a line cut with an ellipsis', () => {
    const raw = '5: O ser humano tem sete...';
    expect(cleanSnippet(raw, { body, summary: null })).toBe(
      'O ser humano tem sete...',
    );
  });

  it('truncates long snippets on a word boundary', () => {
    const longBody = 'palavra '.repeat(100);
    const result = cleanSnippet('x', { body: longBody, summary: null });
    expect(result.length).toBeLessThanOrEqual(321);
    expect(result.endsWith('…')).toBe(true);
  });
});

describe('snippetPages (KBC-199 FR-2)', () => {
  const pdf = [
    '<!-- página 11 -->',
    'A glicose entra na célula pelo GLUT.',
    '<!-- página 12 -->',
    'A glicólise quebra a glicose em duas moléculas de piruvato.',
    'O saldo é de dois ATP.',
    '<!-- página 13 -->',
    'O piruvato segue para a mitocôndria.',
  ].join('\n');

  it('AC-1: names the page the snippet is on', () => {
    const raw =
      '4: A glicólise quebra a glicose em duas moléculas de piruvato.';
    expect(snippetPages(raw, { body: pdf, summary: null })).toEqual({
      kind: 'page',
      from: 12,
      to: 12,
    });
  });

  it('AC-4: a snippet that runs into the next page names both', () => {
    const raw =
      '5: O saldo é de dois ATP.\n6: <!-- página 13 -->\n7: O piruvato segue';
    expect(snippetPages(raw, { body: pdf, summary: null })).toEqual({
      kind: 'page',
      from: 12,
      to: 13,
    });
  });

  it('AC-5: a text without markers has none', () => {
    expect(
      snippetPages('5: O ser humano tem sete...', { body, summary: null }),
    ).toBeUndefined();
  });

  it('AC-6: a photo is p. 1; a snippet outside the body has none', () => {
    const photo = { body: 'Enzimas aceleram reações.', summary: null };
    expect(
      snippetPages('1: Enzimas aceleram', {
        ...photo,
        original: { name: 'a.jpg' },
      }),
    ).toEqual({ kind: 'page', from: 1, to: 1 });
    expect(
      snippetPages('title: x', { ...photo, original: { name: 'a.jpg' } }),
    ).toBeUndefined();
  });

  it('a line repeated on every page is placed by the line that follows it', () => {
    const handout = [
      '<!-- página 11 -->',
      'Exercícios',
      'Calcule o saldo da fermentação.',
      '<!-- página 12 -->',
      'Exercícios',
      'Calcule o saldo da glicólise.',
    ].join('\n');
    const raw = '5: Exercícios\n6: Calcule o saldo da glicólise.';
    expect(snippetPages(raw, { body: handout, summary: null })).toEqual({
      kind: 'page',
      from: 12,
      to: 12,
    });
  });
});
