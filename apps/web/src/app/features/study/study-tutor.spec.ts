import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StudyTutorMessage, StudyTutorThread } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { NEVER, of, throwError } from 'rxjs';
import { StudyTutorApi } from '@core/api/study-tutor-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { SettingsStore } from '@features/settings/settings-store.js';
import { StudyTutor } from './study-tutor.js';

const URL = '/api/v1/topics/bioquimica/study/tutor/glicolise';
const SOURCE = {
  n: 1,
  id: 'raw/articles/apostila.md',
  title: 'Apostila',
  pages: [{ kind: 'page' as const, from: 12, to: 12, at: 'p.12' }],
};

const message = (over: Partial<StudyTutorMessage> = {}): StudyTutorMessage => ({
  id: 1,
  role: 'tutor',
  mode: 'tutor',
  text: 'Confira o investimento [1@p.12].',
  strategy: 'hint',
  errorKind: 'distraction',
  reason: null,
  detour: null,
  sources: [SOURCE],
  at: '2026-12-15T12:00:00.000Z',
  ...over,
});

const thread = (over: Partial<StudyTutorThread> = {}): StudyTutorThread => ({
  node: 'glicolise',
  name: 'Glicólise',
  messages: [],
  hints: 0,
  detour: null,
  check: null,
  mastered: false,
  ...over,
});

async function open(
  answer: StudyTutorThread | 500,
  api: Partial<Record<keyof StudyTutorApi, unknown>> = {},
  inputs: Record<string, unknown> = {},
) {
  const rendered = await render(StudyTutor, {
    inputs: {
      topic: 'bioquimica',
      node: 'glicolise',
      name: 'Glicólise',
      ...inputs,
    },
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyTutorApi, useValue: api },
      {
        provide: SettingsStore,
        useValue: {
          aiStatus: {
            hasValue: () => true,
            value: () => ({ source: 'own', free: false }),
          },
        },
      },
      {
        provide: SpendStore,
        useValue: { configured: () => true, label: () => '', refresh: vi.fn() },
      },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  const request = http.expectOne(URL);
  if (answer === 500)
    request.flush('', { status: 500, statusText: 'Server Error' });
  else request.flush(answer);
  await rendered.fixture.whenStable();
  return rendered;
}

const type = (text: string) =>
  fireEvent.input(screen.getByLabelText('Sua tentativa ou pergunta'), {
    target: { value: text },
  });

describe('StudyTutor (KBC-204)', () => {
  it('FR-1: an empty conversation says how the tutor answers', async () => {
    await open(thread());
    expect(
      screen.getByRole('heading', { name: /Tutor\s+Glicólise/ }),
    ).toBeTruthy();
    expect(screen.getByText(/não com a resposta pronta/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Tutor' })).toHaveProperty(
      'checked',
      true,
    );
  });

  it('BR-1, BR-3: sends an attempt to the tutor and shows its hint, strategy and reason', async () => {
    const ask = vi.fn(() =>
      of(
        thread({
          messages: [
            message({
              id: 1,
              role: 'person',
              text: 'O saldo é 4',
              strategy: null,
              errorKind: null,
              sources: [],
            }),
            message({
              id: 2,
              reason: 'Mudei de pergunta para pista porque é um descuido.',
            }),
          ],
          hints: 1,
        }),
      ),
    );
    const { fixture } = await open(thread(), { ask });
    type('O saldo é 4');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await fixture.whenStable();
    expect(ask).toHaveBeenCalledWith('bioquimica', 'glicolise', {
      text: 'O saldo é 4',
      mode: 'tutor',
      solution: false,
    });
    expect(screen.getByText('Pista')).toBeTruthy();
    expect(
      screen.getByText('Mudei de pergunta para pista porque é um descuido.'),
    ).toBeTruthy();
    expect(screen.getByText('O tutor respondeu.')).toBeTruthy();
    expect(
      screen.getByLabelText<HTMLTextAreaElement>('Sua tentativa ou pergunta')
        .value,
    ).toBe('');
  });

  it('BR-6: switching to Pesquisa sends a research turn, and each message shows its mode', async () => {
    const ask = vi.fn(() =>
      of(thread({ messages: [message({ mode: 'research', strategy: null })] })),
    );
    const { fixture } = await open(thread(), { ask });
    fireEvent.click(screen.getByRole('radio', { name: 'Pesquisa' }));
    type('Onde acontece?');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await fixture.whenStable();
    expect(ask).toHaveBeenCalledWith('bioquimica', 'glicolise', {
      text: 'Onde acontece?',
      mode: 'research',
      solution: false,
    });
    expect(document.querySelector('.message .mode-name')?.textContent).toBe(
      'Pesquisa',
    );
  });

  it('AC-2: "Mostrar a solução" asks the tutor for it, even with nothing written', async () => {
    const ask = vi.fn(() => of(thread()));
    const { fixture } = await open(thread({ hints: 2 }), { ask });
    fireEvent.click(screen.getByRole('radio', { name: 'Pesquisa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar a solução' }));
    await fixture.whenStable();
    expect(ask).toHaveBeenCalledWith('bioquimica', 'glicolise', {
      text: 'Mostre a solução.',
      mode: 'tutor',
      solution: true,
    });
  });

  it('BR-4: "Já sei isso" opens the check; the other actions wait until it ends', async () => {
    const know = vi.fn(() =>
      of(
        thread({
          check: { total: 3, current: 1 },
          messages: [
            message({ strategy: 'check', text: 'Pergunta 1 de 3: quanto?' }),
          ],
        }),
      ),
    );
    const { fixture } = await open(thread(), { know });
    fireEvent.click(screen.getByRole('button', { name: 'Já sei isso' }));
    await fixture.whenStable();
    expect(know).toHaveBeenCalledWith('bioquimica', 'glicolise');
    expect(screen.getByText(/Verificação: pergunta 1 de 3/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Já sei isso' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Mostrar a solução' }),
    ).toBeNull();
  });

  it('BR-6 (review R1): during a check the mode choice gives way, and the answer goes as a tutor turn', async () => {
    const ask = vi.fn(() => of(thread()));
    await open(thread({ check: { total: 3, current: 1 } }), { ask });
    expect(screen.queryByRole('radio', { name: 'Pesquisa' })).toBeNull();
    expect(screen.getByText(/Responda à verificação/)).toBeTruthy();
    type('2');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    expect(ask).toHaveBeenCalledWith('bioquimica', 'glicolise', {
      text: '2',
      mode: 'tutor',
      solution: false,
    });
  });

  it('AC-5: a subject proved known says so and offers no new check', async () => {
    await open(thread({ mastered: true }));
    expect(screen.getByText('Dominado')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Já sei isso' })).toBeNull();
  });

  it('AC-3: an open detour is said above the conversation', async () => {
    await open(
      thread({
        detour: { node: 'enzimas', name: 'Enzimas' },
        messages: [
          message({
            strategy: 'detour',
            detour: { node: 'enzimas', name: 'Enzimas' },
          }),
        ],
      }),
    );
    expect(
      screen.getByText(/Desvio: Enzimas\. Depois voltamos a Glicólise/),
    ).toBeTruthy();
    expect(screen.getByText('Desvio')).toBeTruthy();
  });

  it('BR-5: a citation opens its own message’s source at the page', async () => {
    const { fixture } = await open(thread({ messages: [message()] }));
    const opened = vi.fn();
    fixture.componentInstance.opened.subscribe(opened);
    const link = document.querySelector('.message a');
    expect(link).toBeTruthy();
    if (link) fireEvent.click(link);
    expect(opened).toHaveBeenCalledWith({
      id: 'raw/articles/apostila.md',
      title: 'Apostila',
      pages: { kind: 'page', from: 12, to: 12 },
    });
  });

  it('review R1: a citation clicked while the tutor answers keeps the panel', async () => {
    const ask = vi.fn(() => NEVER);
    const { fixture } = await open(thread({ messages: [message()] }), { ask });
    const opened = vi.fn();
    fixture.componentInstance.opened.subscribe(opened);
    type('O saldo é 4');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await fixture.whenStable();
    const link = document.querySelector('.message a');
    expect(link).toBeTruthy();
    if (link) fireEvent.click(link);
    expect(opened).not.toHaveBeenCalled();
  });

  it('review R1: what is written comes from the page and goes back to it, so a source opened meanwhile loses nothing', async () => {
    const { fixture } = await open(thread(), {}, { draft: 'Já escrevi isto' });
    expect(
      screen.getByLabelText<HTMLTextAreaElement>('Sua tentativa ou pergunta')
        .value,
    ).toBe('Já escrevi isto');
    const changed = vi.fn();
    fixture.componentInstance.draft.subscribe(changed);
    type('Já escrevi isto e mais');
    expect(changed).toHaveBeenCalledWith('Já escrevi isto e mais');
  });

  it('review R1: on a phone the reply takes the focus, so the keyboard does not cover it', async () => {
    const ask = vi.fn(() => of(thread({ messages: [message()] })));
    const { fixture } = await open(thread(), { ask }, { sheet: true });
    type('O saldo é 4');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await fixture.whenStable();
    expect(document.activeElement?.classList.contains('message')).toBe(true);
  });

  it('review R1: a conversation moved in another tab is read again', async () => {
    const ask = vi.fn(() =>
      throwError(
        () =>
          new HttpErrorResponse({
            status: 409,
            error: { error: { code: 'STUDY_TUTOR_CHANGED', message: 'x' } },
          }),
      ),
    );
    const { fixture } = await open(thread(), { ask });
    type('2');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    TestBed.tick();
    TestBed.inject(HttpTestingController).expectOne(URL).flush(thread());
    await fixture.whenStable();
    expect(screen.getByRole('alert').textContent).toContain('outra aba');
  });

  it('a failed message says so and keeps what was written', async () => {
    const ask = vi.fn(() => throwError(() => new Error('down')));
    const { fixture } = await open(thread(), { ask });
    type('O saldo é 4');
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }));
    await fixture.whenStable();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(
      screen.getByLabelText<HTMLTextAreaElement>('Sua tentativa ou pergunta')
        .value,
    ).toBe('O saldo é 4');
  });

  it('a conversation that fails to load can be tried again', async () => {
    await open(500);
    expect(
      screen.getByText('Não consegui abrir a conversa com o tutor.'),
    ).toBeTruthy();
  });

  it('closing the side panel tells the page', async () => {
    const { fixture } = await open(thread());
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    fireEvent.click(screen.getByRole('button', { name: 'Fechar o tutor' }));
    expect(closed).toHaveBeenCalled();
  });
});
