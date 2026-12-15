import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ResearchEvent, StudyLesson as Lesson } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { Subject, of, throwError } from 'rxjs';
import { StudyApi } from '@core/api/study-api.js';
import { StudyLesson } from './study-lesson.js';

const URL = '/api/v1/topics/bioquimica/study/lessons/glicolise';
const SOURCE = {
  n: 1,
  id: 'raw/articles/apostila.md',
  title: 'Apostila',
  pages: [{ kind: 'page' as const, from: 12, to: 12, at: 'p.12' }],
};

const ready = (over: Partial<Lesson> = {}): Lesson => ({
  node: 'glicolise',
  name: 'Glicólise',
  status: 'ready',
  body: 'A glicose vira piruvato [1@p.12].\n\n> **Explicação do tutor:** uma linha de produção.',
  sources: [SOURCE],
  costUsd: 0,
  createdAt: '2026-12-15T00:00:00.000Z',
  ...over,
});

async function open(
  answer: Lesson | 404,
  api: Partial<Record<keyof StudyApi, unknown>> = {},
) {
  const rendered = await render(StudyLesson, {
    inputs: { topic: 'bioquimica', node: 'glicolise', name: 'Glicólise' },
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyApi, useValue: api },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  const request = http.expectOne(URL);
  if (answer === 404)
    request.flush('', { status: 404, statusText: 'Not Found' });
  else request.flush(answer);
  await rendered.fixture.whenStable();
  return { ...rendered, http };
}

describe('StudyLesson (KBC-200)', () => {
  it('AC-7: a kept lesson shows its citations, its sources and opens one at its page', async () => {
    const { fixture } = await open(ready());
    expect(screen.queryByRole('button', { name: 'Gerar aula' })).toBeNull();
    expect(screen.getByText('Explicação do tutor:')).toBeTruthy();
    const opened: unknown[] = [];
    fixture.componentInstance.opened.subscribe((one) => opened.push(one));
    fireEvent.click(screen.getByRole('link', { name: /Fonte 1: Apostila/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apostila/ }));
    expect(opened).toEqual([
      {
        id: SOURCE.id,
        title: 'Apostila',
        pages: { kind: 'page', from: 12, to: 12 },
      },
      {
        id: SOURCE.id,
        title: 'Apostila',
        pages: { kind: 'page', from: 12, to: 12 },
      },
    ]);
  });

  it('AC-3: with nothing kept, "Gerar aula" streams the text, drops a retracted part and reads it back', async () => {
    const events = new Subject<ResearchEvent>();
    const { fixture, http } = await open(404, { generate: () => events });
    fireEvent.click(screen.getByRole('button', { name: 'Gerar aula' }));
    await fixture.whenStable();
    events.next({ type: 'token', text: 'rascunho', segment: 0 });
    events.next({ type: 'retract', segment: 0 });
    events.next({ type: 'token', text: 'A glicose ', segment: 1 });
    events.next({ type: 'token', text: 'vira piruvato', segment: 1 });
    await fixture.whenStable();
    expect(screen.getByText('Preparando a aula com a sua IA…')).toBeTruthy();
    expect(screen.getByText('A glicose vira piruvato')).toBeTruthy();
    expect(screen.queryByText(/rascunho/)).toBeNull();
    events.complete();
    TestBed.tick();
    http.expectOne(URL).flush(ready());
    await fixture.whenStable();
    expect(screen.getByRole('heading', { name: 'Fechar aula' })).toBeTruthy();
  });

  it('says why the AI failed, from the stream', async () => {
    const events = new Subject<ResearchEvent>();
    const { fixture } = await open(404, { generate: () => events });
    fireEvent.click(screen.getByRole('button', { name: 'Gerar aula' }));
    events.next({ type: 'error', code: 'DAILY_CAP_REACHED' });
    await fixture.whenStable();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('AC-4: a lesson with no material says so and cannot be closed', async () => {
    await open(
      ready({
        status: 'insufficient',
        body: 'Para estudar este assunto, falta consultar:\n\n- o material de lipídios',
        sources: [],
      }),
    );
    expect(
      screen.getByText('Ainda não há material para esta aula'),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Fechar aula' })).toBeNull();
  });

  it('AC-5: closing asks for a summary, then shows the comment and the next step', async () => {
    const close = vi.fn(() =>
      of({ comment: 'Boa síntese.', nextStep: 'Estudar Lipídios' }),
    );
    const { fixture } = await open(ready(), { close });
    const finish = screen.getByRole('button', { name: 'Concluir aula' });
    expect((finish as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(
      screen.getByLabelText('Em poucas linhas, o que você aprendeu?'),
      { target: { value: '  Glicose vira piruvato.  ' } },
    );
    await fixture.whenStable();
    fireEvent.click(finish);
    await fixture.whenStable();
    expect(close).toHaveBeenCalledWith(
      'bioquimica',
      'glicolise',
      'Glicose vira piruvato.',
    );
    expect(screen.getByText('Boa síntese.')).toBeTruthy();
    expect(screen.getByText('Estudar Lipídios')).toBeTruthy();
  });

  it('keeps the summary when closing fails', async () => {
    const { fixture } = await open(ready(), {
      close: () => throwError(() => new Error('offline')),
    });
    fireEvent.input(
      screen.getByLabelText('Em poucas linhas, o que você aprendeu?'),
      { target: { value: 'Glicose.' } },
    );
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Concluir aula' }));
    await fixture.whenStable();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(
      (
        screen.getByLabelText(
          'Em poucas linhas, o que você aprendeu?',
        ) as HTMLTextAreaElement
      ).value,
    ).toBe('Glicose.');
  });
});
