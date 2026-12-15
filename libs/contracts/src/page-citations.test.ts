import { describe, expect, it } from 'vitest';
import {
  formatPages,
  opensAtPage,
  pageCitationAt,
  pageMarker,
  pageMarkers,
  pageSpanIn,
  pageSpanOf,
  parsePageCitation,
} from './page-citations.js';
import { SOURCE_CITATION } from './track-citations.js';

/** A converted PDF of `pages` pages, each opening with its marker (ADR 0040). */
function pdfBody(
  pages: number,
  perPage = 'Glicólise e ciclo de Krebs. ',
): string {
  return Array.from(
    { length: pages },
    (_, i) => `${pageMarker('page', i + 1)}\n\n${perPage.repeat(20)}`,
  ).join('\n\n');
}

describe('page citations (KBC-199)', () => {
  it('AC-1: a passage on page 12 of a 40-page PDF is "p. 12"', () => {
    const body = pdfBody(40);
    const start = body.indexOf(pageMarker('page', 12)) + 40;
    const span = pageSpanOf(body, { start, end: start + 60 });
    expect(span).toEqual({ kind: 'page', from: 12, to: 12 });
    expect(span && formatPages(span)).toBe('p. 12');
  });

  it('AC-4: a passage from the end of page 12 into page 13 is "p. 12–13"', () => {
    const body = pdfBody(40);
    const thirteen = body.indexOf(pageMarker('page', 13));
    const span = pageSpanOf(body, { start: thirteen - 50, end: thirteen + 80 });
    expect(span).toEqual({ kind: 'page', from: 12, to: 13 });
    expect(span && formatPages(span)).toBe('p. 12–13');
  });

  it('a passage that ends right at the next marker stays on its page', () => {
    const body = pdfBody(3);
    const two = body.indexOf(pageMarker('page', 2));
    expect(pageSpanOf(body, { start: two - 30, end: two })).toEqual({
      kind: 'page',
      from: 1,
      to: 1,
    });
  });

  it('AC-2: a slide of a presentation is "slide 7", a run of them "slides 7–8"', () => {
    const body = Array.from(
      { length: 30 },
      (_, i) => `${pageMarker('slide', i + 1)}\n# Slide ${i + 1}\n\nTexto.`,
    ).join('\n\n');
    const seven = body.indexOf('# Slide 7\n');
    const span = pageSpanOf(body, { start: seven });
    expect(span).toEqual({ kind: 'slide', from: 7, to: 7 });
    expect(span && formatPages(span)).toBe('slide 7');
    expect(formatPages({ kind: 'slide', from: 7, to: 8 })).toBe('slides 7–8');
  });

  it('text before the first marker is on that marker’s page', () => {
    const body = `# Título\n\n${pdfBody(2)}`;
    expect(pageSpanOf(body, { start: 0 })).toEqual({
      kind: 'page',
      from: 1,
      to: 1,
    });
  });

  it('AC-5: a link, a text or a transcript has no page', () => {
    expect(
      pageSpanOf('# Página da web\n\nTexto sem marcadores.', { start: 3 }),
    ).toBeNull();
    expect(
      pageSpanOf('[0:41] Uma faixa.', { start: 0 }, { name: 'aula.html' }),
    ).toBeNull();
  });

  it('AC-6: a photo of a printed page is "p. 1"', () => {
    const span = pageSpanOf(
      '## Texto da imagem (OCR)\n\nEnzimas',
      { start: 5 },
      { name: 'quadro.JPG' },
    );
    expect(span).toEqual({ kind: 'page', from: 1, to: 1 });
  });

  it('only a PDF opens at a page in the browser', () => {
    expect(opensAtPage('Lehninger cap 5.pdf')).toBe(true);
    expect(opensAtPage('aula.pptx')).toBe(false);
    expect(opensAtPage('quadro.jpg')).toBe(false);
  });

  it('reads the page a citation wrote, and writes it back', () => {
    expect(parsePageCitation('p.12')).toEqual({
      kind: 'page',
      from: 12,
      to: 12,
    });
    expect(parsePageCitation('p. 12-13')).toEqual({
      kind: 'page',
      from: 12,
      to: 13,
    });
    expect(parsePageCitation('p12–13')?.to).toBe(13);
    expect(parsePageCitation('slide 7')).toEqual({
      kind: 'slide',
      from: 7,
      to: 7,
    });
    expect(parsePageCitation('slides 7-8')?.to).toBe(8);
    expect(parsePageCitation('0:41')).toBeNull();
    expect(parsePageCitation('p.13-12')).toBeNull();
    expect(parsePageCitation('p.0')).toBeNull();
    expect(parsePageCitation('')).toBeNull();
    expect(pageCitationAt({ kind: 'page', from: 12, to: 13 })).toBe('p.12-13');
    expect(pageCitationAt({ kind: 'slide', from: 7, to: 7 })).toBe('slide 7');
  });

  it('finds page citations among the others in an answer', () => {
    const text =
      'A glicólise [3@p.12], o ciclo [3@p.12-13]; a aula [4@slide 7] e [2@0:41] [5].';
    expect(
      [...text.matchAll(new RegExp(SOURCE_CITATION.source, 'g'))].map((m) => [
        m[1],
        m[2],
      ]),
    ).toEqual([
      ['3', 'p.12'],
      ['3', 'p.12-13'],
      ['4', 'slide 7'],
      ['2', '0:41'],
      ['5', undefined],
    ]);
  });

  it('NFR-1: the page of a passage costs well under 5 ms at the p95', () => {
    const body = pdfBody(400);
    const times: number[] = [];
    for (let i = 0; i < 1000; i += 1) {
      const start = Math.floor((body.length * i) / 1000);
      const began = performance.now();
      pageSpanIn(pageMarkers(body), start, start + 300);
      times.push(performance.now() - began);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(5);
  });
});
