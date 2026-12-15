import { pageMarker } from '@kb-chat/contracts';
import { describe, expect, it } from 'vitest';
import { windowOf } from './body-window.js';
import {
  pagingLabel,
  pagingOf,
  showHitPages,
  showPagedWindow,
} from './paged-window.js';
import { SourceBook } from './source-book.js';
import { hitLine, pagedLines } from './tool-output.js';
import { resolvePages, resolveTurnPassages } from './passage-resolution.js';

const pdf = Array.from(
  { length: 40 },
  (_, i) =>
    `${pageMarker('page', i + 1)}\n\n${
      i + 1 === 12
        ? 'A glicólise quebra a glicose em piruvato.'
        : `Página ${i + 1}.`
    }\n\n${'Texto de enchimento da apostila. '.repeat(30)}`,
).join('\n\n');

function bookWith(id = 'raw/articles/lehninger.md') {
  const book = new SourceBook();
  const n = book.number({ id, title: 'Lehninger cap 5' });
  return { book, n };
}

describe('paged texts in the research tools (KBC-199 FR-2)', () => {
  it('a window that starts inside a page opens with its marker; the match’s page is the focus and shows its pages', () => {
    const { book, n } = bookWith();
    const paging = pagingOf(pdf, { name: 'Lehninger cap 5.pdf' });
    expect(pagingLabel(paging)).toBe('page');
    const window = windowOf(pdf, { around: 'glicólise', size: 600 });
    const shown = showPagedWindow(book, n, {
      body: pdf,
      window,
      around: 'glicólise',
      paging: paging ?? { kind: 'photo' },
    });
    expect(window.text).not.toMatch(/^<!-- página/);
    expect(shown.text).toMatch(/^<!-- página 1[12] -->\n/);
    expect(book.pagesShownOf(n)?.last).toEqual({
      kind: 'page',
      from: 12,
      to: 12,
    });
  });

  it('a photo is one page; a text without markers is not paged', () => {
    expect(pagingLabel(pagingOf('OCR do quadro', { name: 'quadro.jpg' }))).toBe(
      'photo',
    );
    expect(pagingOf('Um texto da web.', { name: 'page.html' })).toBeNull();
    expect(pagingOf('Um texto da web.', undefined)).toBeNull();
  });

  it('tells the model how to cite, and a hit names its page', () => {
    expect(pagedLines(3, 'page').join()).toContain('[3@p.N]');
    expect(pagedLines(3, 'slide').join()).toContain('[3@slide N]');
    expect(pagedLines(3, 'photo').join()).toContain('[3@p.1]');
    expect(pagedLines(3, null)).toEqual([]);
    const line = hitLine(
      3,
      {
        topic: 't',
        id: 'x.md',
        title: 'Lehninger',
        snippet: 'A glicólise',
        score: 1,
        copies: [],
        concepts: [],
        entities: [],
        authorship: 'outros-autores',
        pages: { kind: 'page', from: 12, to: 13 },
      } as never,
      { summary: null },
    );
    expect(line).toContain('Página: p. 12–13 (cite [3@p.12-13])');
  });
});

describe('page citations resolved at the end of a turn (KBC-199 FR-3)', () => {
  it('AC-1: a page shown is kept as written; one never shown falls to the last shown', () => {
    const { book, n } = bookWith();
    showHitPages(book, n, { kind: 'page', from: 12, to: 12 });
    const [source] = resolvePages({
      answer: `A glicólise [${n}@p.12] e o resto [${n}@p.30].`,
      sources: book.list(),
      shownOf: (k) => book.pagesShownOf(k),
    });
    expect(source?.pages).toEqual([
      { at: 'p.12', kind: 'page', from: 12, to: 12 },
      { at: 'p.30', kind: 'page', from: 12, to: 12 },
    ]);
  });

  it('AC-4: a range is kept only when both pages were shown', () => {
    const { book, n } = bookWith();
    book.showPages(n, {
      spans: [{ kind: 'page', from: 12, to: 13 }],
      focus: { kind: 'page', from: 12, to: 12 },
    });
    const sources = resolveTurnPassages(`O saldo [${n}@p.12-13].`, { book });
    expect(sources?.[0]?.pages).toEqual([
      { at: 'p.12-13', kind: 'page', from: 12, to: 13 },
    ]);
  });

  it('AC-5: a text whose pages were never shown is left as it is, and nothing is sent again', () => {
    const { book, n } = bookWith('raw/articles/web.md');
    expect(resolveTurnPassages(`Um link [${n}].`, { book })).toBeNull();
  });

  it('a plain [n] of a paged text gets the page shown last', () => {
    const { book, n } = bookWith();
    showHitPages(book, n, { kind: 'slide', from: 7, to: 7 });
    const sources = resolveTurnPassages(`A aula [${n}].`, { book });
    expect(sources?.[0]?.pages).toEqual([
      { at: '', kind: 'slide', from: 7, to: 7 },
    ]);
  });
});
