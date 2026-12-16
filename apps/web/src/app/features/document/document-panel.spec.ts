import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { fireEvent, render, screen, within } from '@testing-library/angular';
import { aDocument } from '../../testing/fixtures.js';
import { DocumentPanel, withoutTitleHeading } from './document-panel.js';

/** The occurrences' counter as read: "1 de 3" and "ocorrências" are two spans (cmDoc). */
const counterWith = (text: string): HTMLElement =>
  screen.getByText((_, element) =>
    Boolean(
      element?.classList.contains('counter') &&
      element.textContent?.replace(/\s+/g, ' ').trim() === text,
    ),
  );

const URL = '/api/v1/topics/hermetismo/documents/a.md';

async function renderPanel() {
  const closed = vi.fn();
  const view = await render(DocumentPanel, {
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
    ],
    inputs: {
      topic: 'hermetismo',
      documentId: 'a.md',
      fallbackTitle: 'Título do cartão',
    },
    on: { closed },
  });
  return { ...view, closed, http: TestBed.inject(HttpTestingController) };
}

/** "Sobre este documento", where the authorship is told in full. */
const about = (): HTMLElement =>
  screen.getByRole('complementary', { name: 'Sobre este documento' });

describe('DocumentPanel', () => {
  it('shows the card title while loading and focuses it', async () => {
    const view = await renderPanel();
    expect(
      screen.getByRole('heading', { name: 'Título do cartão' }),
    ).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Carregando/);
    expect(document.activeElement?.id).toBe(
      (view.fixture.nativeElement as HTMLElement).getAttribute(
        'aria-labelledby',
      ),
    );
    expect(document.activeElement?.id).toMatch(/^document-title-/);
    view.http.expectOne(URL).flush(aDocument());
  });

  it('renders a document without summary or subjects', async () => {
    const view = await renderPanel();
    view.http.expectOne(URL).flush(
      aDocument({
        summary: null,
        concepts: [],
        genre: null,
        depth: null,
        relevance: null,
      }),
    );
    await view.fixture.whenStable();
    expect(screen.queryByText('Resumo')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Assuntos' })).toBeNull();
    expect(
      screen.getByRole('heading', { name: 'A Lei do Ritmo' }),
    ).toBeTruthy();
  });

  it('closes from the back button', async () => {
    const view = await renderPanel();
    view.http.expectOne(URL).flush(aDocument());
    await view.fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Fechar' }));
    expect(view.closed).toHaveBeenCalledOnce();
  });

  it('returns to the top and focuses the new title when the document changes', async () => {
    const view = await renderPanel();
    view.http.expectOne(URL).flush(aDocument());
    await view.fixture.whenStable();
    const host = view.fixture.nativeElement as HTMLElement;
    host.scrollTop = 500;
    screen.getByRole('button', { name: 'Fechar' }).focus();
    view.fixture.componentRef.setInput('documentId', 'b.md');
    TestBed.tick();
    view.http
      .expectOne('/api/v1/topics/hermetismo/documents/b.md')
      .flush(aDocument({ id: 'b.md', title: 'Outro documento' }));
    await view.fixture.whenStable();
    expect(host.scrollTop).toBe(0);
    expect(document.activeElement?.id).toBe(
      host.getAttribute('aria-labelledby'),
    );
    expect(document.activeElement?.id).toMatch(/^document-title-/);
    expect(
      screen.getByRole('heading', { name: 'Outro documento' }),
    ).toBeTruthy();
  });
});

describe('DocumentPanel reading tools (KBC-003)', () => {
  async function renderWith(
    inputs: Record<string, unknown>,
    doc = aDocument(),
  ) {
    const outputs = {
      navigated: vi.fn(),
      conceptSelected: vi.fn(),
      back: vi.fn(),
    };
    const view = await render(DocumentPanel, {
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
      inputs: { topic: 'hermetismo', documentId: 'a.md', ...inputs },
      on: outputs,
    });
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(URL).flush(doc);
    await view.fixture.whenStable();
    return { ...view, http, ...outputs };
  }

  const body =
    'A NATUREZA SÉTUPLA\n\nA natureza é sétupla.\n\nOutro parágrafo sobre a natureza.';

  it('highlights the question terms and steps through the occurrences (AC-1, AC-2)', async () => {
    const view = await renderWith(
      { highlight: 'o que é a natureza?' },
      aDocument({ body }),
    );
    const marks = view.container.querySelectorAll('mark');
    expect(marks).toHaveLength(3);
    expect(counterWith('1 de 3 ocorrências')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Próxima ocorrência' }));
    fireEvent.click(screen.getByRole('button', { name: 'Próxima ocorrência' }));
    await view.fixture.whenStable();
    expect(counterWith('3 de 3 ocorrências')).toBeTruthy();
    expect(marks[2]?.classList.contains('current')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Próxima ocorrência' }));
    await view.fixture.whenStable();
    expect(counterWith('1 de 3 ocorrências')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Ocorrência anterior' }),
    );
    await view.fixture.whenStable();
    expect(counterWith('3 de 3 ocorrências')).toBeTruthy();
  });

  it('copies the paragraph of the current occurrence (AC-9)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const view = await renderWith(
      { highlight: 'sétupla' },
      aDocument({ body }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copiar trecho' }));
    await view.fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith('A NATUREZA SÉTUPLA');
    expect(await screen.findByRole('button', { name: 'Copiado' })).toBeTruthy();
  });

  it('shows the transcription badge, the Obsidian link and the concept criterion (AC-8)', async () => {
    await renderWith(
      {},
      aDocument({ origin: 'audio', criterion: 'Documentos sobre a Cabala.' }),
    );
    expect(screen.getByText(/Transcrição automática de áudio/)).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Abrir no Obsidian' })
        .getAttribute('href'),
    ).toMatch(/^obsidian:\/\/open\?vault=/);
    expect(screen.getByText('Documentos sobre a Cabala.')).toBeTruthy();
  });

  it('shows the authorship badge with the author (KBC-020 AC-3)', async () => {
    await renderWith({}, aDocument());
    expect(within(about()).getByText(/Mestre Laércio/)).toBeTruthy();
    expect(within(about()).getByText('José Laércio do Egito')).toBeTruthy();
  });

  it('labels a synthesis of the collection without an author', async () => {
    await renderWith({}, aDocument({ authorship: 'sintese', author: null }));
    expect(within(about()).getByText(/Síntese do acervo/)).toBeTruthy();
    expect(screen.queryByText('José Laércio do Egito')).toBeNull();
  });

  it('offers "Ver original" when the document keeps its original (KBC-148 FR-3)', async () => {
    await renderWith(
      {},
      aDocument({
        original: { name: 'O Caibalion.pdf', generatedDescription: false },
      }),
    );
    const link = screen.getByRole('link', { name: 'Ver original' });
    expect(link.getAttribute('href')).toBe(`${URL}/original`);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('title')).toBe('O Caibalion.pdf');
    expect(screen.queryByText('Contém uma descrição gerada')).toBeNull();
  });

  it('KBC-199 AC-3: opened from "p. 12", shows the page and opens the PDF there', async () => {
    await renderWith(
      { citedPages: { kind: 'page', from: 12, to: 12 } },
      aDocument({
        original: { name: 'Lehninger cap 5.pdf', generatedDescription: false },
      }),
    );
    expect(document.querySelector('.cited-pages')?.textContent).toMatch(
      /Citado em\s+p\. 12/,
    );
    const link = screen.getByRole('link', { name: 'Ver original' });
    expect(link.getAttribute('href')).toBe(`${URL}/original#page=12`);
  });

  it('KBC-199 AC-6: a photo cited as "p. 1" opens as it is, with no page in the link', async () => {
    await renderWith(
      { citedPages: { kind: 'page', from: 1, to: 1 } },
      aDocument({
        original: { name: 'quadro.jpg', generatedDescription: false },
      }),
    );
    expect(screen.getByText(/p\. 1/)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Ver original' }).getAttribute('href'),
    ).toBe(`${URL}/original`);
  });

  it('KBC-199: a slide is named, and the presentation opens without a page', async () => {
    await renderWith(
      { citedPages: { kind: 'slide', from: 7, to: 7 } },
      aDocument({
        original: { name: 'aula 3.pptx', generatedDescription: false },
      }),
    );
    expect(screen.getByText(/slide 7/)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Ver original' }).getAttribute('href'),
    ).toBe(`${URL}/original`);
  });

  it('has no "Ver original" without one', async () => {
    await renderWith({});
    expect(screen.queryByRole('link', { name: 'Ver original' })).toBeNull();
  });

  it('marks a body that holds a generated description (BR-4)', async () => {
    await renderWith(
      {},
      aDocument({
        original: { name: 'mandala.png', generatedDescription: true },
      }),
    );
    expect(screen.getByText('Contém uma descrição gerada')).toBeTruthy();
    expect(screen.getByText(/Não é texto do autor/)).toBeTruthy();
  });

  it('shows the OCR badge', async () => {
    await renderWith({}, aDocument({ origin: 'ocr' }));
    expect(screen.getByText(/Texto extraído de imagem \(OCR\)/)).toBeTruthy();
  });

  it('emits a subject to filter the conversation (AC-7) and offers "Voltar" when it can', async () => {
    const view = await renderWith({ canGoBack: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'Filtrar a conversa por Cabala' }),
    );
    expect(view.conceptSelected).toHaveBeenCalledWith('Cabala');
    fireEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    expect(view.back).toHaveBeenCalledOnce();
  });

  it('opens a "Veja também" link in the panel and hides empty groups (AC-6, AC-10)', async () => {
    const view = await renderWith({});
    expect(screen.getByRole('heading', { name: 'Veja também' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Relacionados' })).toBeNull();
    // Named by its title; its facets describe it.
    const cabala = screen.getByRole('button', {
      name: 'Cabala',
      description: 'Assunto · síntese do acervo',
    });
    fireEvent.click(cabala);
    expect(view.navigated).toHaveBeenCalledWith({
      id: 'wiki/concepts/Cabala.md',
      title: 'Cabala',
    });
  });

  it('loads more references with "Ver todos" (AC-5)', async () => {
    const refs = Array.from({ length: 5 }, (_, i) => ({
      id: `d${i}.md`,
      title: `Doc ${i}`,
      genre: 'paper' as const,
      depth: 2 as const,
      relevance: 'core' as const,
    }));
    const empty = { items: [], total: 0 };
    const seeAlso = {
      ...aDocument().seeAlso,
      exampleOf: empty,
      examples: { items: refs, total: 8 },
    };
    const view = await renderWith({}, aDocument({ concepts: [], seeAlso }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Ver mais (3 restantes)' }),
    );
    view.http
      .expectOne(
        (req) =>
          req.url ===
          '/api/v1/topics/hermetismo/documents/a.md/relations/examples',
      )
      .flush({
        items: [
          {
            id: 'd5.md',
            title: 'Doc 5',
            genre: null,
            depth: null,
            relevance: null,
          },
        ],
        total: 8,
        nextOffset: null,
      });
    await view.fixture.whenStable();
    expect(screen.getByRole('button', { name: 'Doc 5' })).toBeTruthy();
  });

  it('does not show the see-also section without relations', async () => {
    const empty = { items: [], total: 0 };
    const seeAlso = {
      exampleOf: empty,
      extends: empty,
      related: empty,
      examples: empty,
      extendedBy: empty,
      relatedFrom: empty,
    };
    await renderWith({}, aDocument({ seeAlso }));
    expect(screen.queryByRole('heading', { name: 'Veja também' })).toBeNull();
  });

  it('renders long documents progressively with a section index', async () => {
    const paragraph = 'Texto de estudo. '.repeat(500);
    const long = [
      '# Primeira parte',
      ...Array.from({ length: 30 }, () => paragraph),
      '## Segunda parte',
      ...Array.from({ length: 30 }, () => paragraph),
    ].join('\n\n');
    const view = await renderWith({}, aDocument({ body: long }));
    expect(
      screen.getByRole('button', {
        name: /Continuar lendo \(faltam \d+% do documento\)/,
      }),
    ).toBeTruthy();
    expect(view.container.querySelectorAll('.body h4')).toHaveLength(0);
    fireEvent.click(screen.getByText('Seções (2)'));
    fireEvent.click(screen.getByRole('button', { name: 'Segunda parte' }));
    await view.fixture.whenStable();
    expect(screen.getByRole('heading', { name: 'Segunda parte' })).toBeTruthy();
  });

  it('says when the passage could not be copied', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    await renderWith(
      { highlight: 'sétupla' },
      aDocument({ body: 'A NATUREZA SÉTUPLA\n\nTexto.' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copiar trecho' }));
    expect(
      await screen.findByRole('button', { name: 'Não consegui copiar' }),
    ).toBeTruthy();
  });

  it('hides "Copiar trecho" when nothing is highlighted', async () => {
    await renderWith({ highlight: null });
    expect(screen.queryByRole('button', { name: 'Copiar trecho' })).toBeNull();
  });

  it('reports a failed "Ver mais" and keeps the references already shown', async () => {
    const refs = Array.from({ length: 5 }, (_, i) => ({
      id: `d${i}.md`,
      title: `Doc ${i}`,
      genre: null,
      depth: null,
      relevance: null,
    }));
    const empty = { items: [], total: 0 };
    const seeAlso = {
      ...aDocument().seeAlso,
      exampleOf: empty,
      examples: { items: refs, total: 8 },
    };
    const view = await renderWith({}, aDocument({ concepts: [], seeAlso }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Ver mais (3 restantes)' }),
    );
    await view.fixture.whenStable();
    expect(screen.getByRole('button', { name: 'Carregando…' })).toBeTruthy();
    view.http
      .expectOne((req) => req.url.endsWith('/relations/examples'))
      .flush(
        { error: { code: 'INTERNAL', message: 'x' } },
        { status: 500, statusText: 'Error' },
      );
    await view.fixture.whenStable();
    expect(screen.getByRole('alert').textContent).toMatch(
      /Não consegui carregar mais/,
    );
    expect(screen.getByRole('button', { name: 'Doc 4' })).toBeTruthy();
  });
});

describe('withoutTitleHeading (chat-document-see-also)', () => {
  it('drops a first heading that only repeats the name, and keeps any other text', () => {
    expect(withoutTitleHeading('# Cabala', 'Cabala')).toBe('');
    expect(withoutTitleHeading('## cabala\n\nO texto.', 'Cabala')).toBe(
      '\nO texto.',
    );
    expect(withoutTitleHeading('# A Árvore\n\nCabala', 'Cabala')).toBe(
      '# A Árvore\n\nCabala',
    );
    expect(withoutTitleHeading('Cabala é…', 'Cabala')).toBe('Cabala é…');
  });
});
