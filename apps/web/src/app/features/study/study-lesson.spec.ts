import { Component, input } from '@angular/core';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { StudyActivities } from './study-activities.js';
import { provideHttpClient } from '@angular/common/http';
import type { StudyPlanKind } from '@kb-chat/contracts';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ResearchEvent, StudyLesson as Lesson } from '@kb-chat/contracts';
import { fireEvent, render, screen, within } from '@testing-library/angular';
import { Subject, of, throwError } from 'rxjs';
import { StudyApi } from '@core/api/study-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { SettingsStore } from '@features/settings/settings-store.js';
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
  activities: [],
  corrections: [],
  ...over,
});

interface AiStatus {
  source: string;
  free?: boolean;
  remainingToday?: number | null;
}

const settingsWith = (status: AiStatus | null) => ({
  aiStatus: {
    hasValue: () => status !== null,
    value: () => status,
  },
});

async function open(
  answer: Lesson | 404,
  api: Partial<Record<keyof StudyApi, unknown>> = {},
  {
    status = { source: 'own', free: false },
    only = null,
  }: { status?: AiStatus | null; only?: StudyPlanKind | null } = {},
) {
  const rendered = await render(StudyLesson, {
    inputs: { topic: 'bioquimica', node: 'glicolise', name: 'Glicólise', only },
    // The audio has its own spec (KBC-208); here it would hold an open request.
    componentImports: [UiBanner, UiButton, UiIcon, StudyActivities, NoAudio],
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyApi, useValue: api },
      { provide: SettingsStore, useValue: settingsWith(status) },
      {
        provide: SpendStore,
        useValue: {
          configured: () => true,
          label: () => 'US$ 0,02 de 1,00',
          refresh: vi.fn(),
        },
      },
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

/** Stands in for "Ouvir esta aula" (lesson-audio.spec.ts). */
@Component({ selector: 'app-lesson-audio', template: '' })
class NoAudio {
  readonly topic = input('');
  readonly node = input('');
  readonly name = input('');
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

  it('KBC-204 FR-1: a ready lesson offers the tutor, and asking tells the page', async () => {
    const { fixture } = await open(ready());
    const tutor = vi.fn();
    fixture.componentInstance.tutor.subscribe(tutor);
    fireEvent.click(
      screen.getByRole('button', { name: 'Conversar com o tutor' }),
    );
    expect(tutor).toHaveBeenCalled();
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
    expect(
      screen.queryByRole('button', { name: 'Conversar com o tutor' }),
    ).toBeNull();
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

  it('BR-4: before generating, says which AI pays and what is left today', async () => {
    await open(404);
    expect(
      screen.getByText(
        'Usa a sua IA, como uma pesquisa rápida. Gasto com IA hoje: US$ 0,02 de 1,00 (o teto do dia).',
      ),
    ).toBeTruthy();
  });

  it('BR-4: the app’s AI says how many researches are left', async () => {
    await open(404, {}, { status: { source: 'app', remainingToday: 4 } });
    expect(
      screen.getByText(
        'Usa a IA da aplicação, gratuita: conta como 1 das 4 pesquisas que restam hoje.',
      ),
    ).toBeTruthy();
  });

  it('says the lesson is ready once, not token by token', async () => {
    const events = new Subject<ResearchEvent>();
    const { fixture, http } = await open(404, { generate: () => events });
    fireEvent.click(screen.getByRole('button', { name: 'Gerar aula' }));
    events.next({ type: 'token', text: 'A glicose', segment: 0 });
    await fixture.whenStable();
    expect(
      document.querySelector('.answer.body')?.getAttribute('aria-live'),
    ).toBeNull();
    events.complete();
    TestBed.tick();
    http.expectOne(URL).flush(ready());
    await fixture.whenStable();
    expect(screen.getByText('Aula pronta.')).toBeTruthy();
  });

  it('BR-4: the app’s AI with no daily count says it costs the person nothing', async () => {
    await open(404, {}, { status: { source: 'app', remainingToday: null } });
    expect(
      screen.getByText('Usa a IA da aplicação, sem custo para você.'),
    ).toBeTruthy();
  });

  it('KBC-202 AC-1: the activities show in the order given, with an answer box only for exercises', async () => {
    await open(
      ready({
        activities: [
          {
            id: 1,
            kind: 'worked_example',
            body: 'Saldo: 4 − 2 = 2 ATP [1@p.12].',
          },
          { id: 2, kind: 'faded_exercise', body: 'Saldo: 4 − ___ = ___ ATP.' },
        ],
      }),
    );
    const headings = screen
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent?.trim());
    expect(headings.slice(0, 2)).toEqual([
      'Exemplo resolvido',
      'Complete os passos',
    ]);
    expect(screen.getAllByLabelText('Sua resposta')).toHaveLength(1);
  });

  it('KBC-202 AC-3: a wrong answer shows the grade, the kind of error and the source with its page', async () => {
    const answer = vi.fn(() =>
      of({
        activity: 2,
        answer: '4 ATP',
        score: 0,
        comment: 'O saldo é 2 ATP [1@p.12].',
        errorKind: 'concept_gap' as const,
        sources: [SOURCE],
        at: '2026-12-15T00:00:00.000Z',
      }),
    );
    const { fixture } = await open(
      ready({
        activities: [
          { id: 2, kind: 'open_exercise', body: 'Qual o saldo de ATP?' },
        ],
      }),
      { answer },
    );
    fireEvent.input(screen.getByLabelText('Sua resposta'), {
      target: { value: '4 ATP' },
    });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir' }));
    await fixture.whenStable();
    expect(answer).toHaveBeenCalledWith('bioquimica', 'glicolise', {
      activity: 2,
      answer: '4 ATP',
    });
    expect(screen.getByText('Nota 0 de 10')).toBeTruthy();
    expect(screen.getByText('Lacuna de conceito')).toBeTruthy();
    expect(screen.getByText('Correção pronta: Nota 0 de 10.')).toBeTruthy();
    const correction = screen.getByRole('region', {
      name: 'Correção do tutor',
    });
    expect(
      within(correction).getByRole('button', { name: /Apostila\s*p\. 12/u }),
    ).toBeTruthy();
    const opened: unknown[] = [];
    fixture.componentInstance.opened.subscribe((one) => opened.push(one));
    fireEvent.click(
      within(correction).getByRole('link', { name: /Fonte 1: Apostila/ }),
    );
    expect(opened).toHaveLength(1);
  });

  it('BR-5: a lesson with all the activities it can hold offers no more', async () => {
    await open(
      ready({
        activities: Array.from({ length: 40 }, (_, id) => ({
          id,
          kind: 'explanation' as const,
          body: `Parte ${id}`,
        })),
      }),
    );
    expect(
      screen.queryByRole('button', { name: 'Mais um exemplo' }),
    ).toBeNull();
  });

  it('KBC-202 AC-4: "Explique de outro jeito" says who pays, streams and reads the lesson back', async () => {
    const events = new Subject<ResearchEvent>();
    const more = vi.fn(() => events);
    const { fixture, http } = await open(ready(), { more });
    expect(
      screen.getAllByText(/Usa a sua IA, como uma pesquisa rápida/u).length,
    ).toBeGreaterThan(0);
    fireEvent.click(
      screen.getByRole('button', { name: 'Explique de outro jeito' }),
    );
    events.next({ type: 'token', text: 'Como um orçamento', segment: 0 });
    await fixture.whenStable();
    expect(more).toHaveBeenCalledWith('bioquimica', 'glicolise', 'another_way');
    expect(screen.getByText('Como um orçamento')).toBeTruthy();
    events.complete();
    TestBed.tick();
    http.expectOne(URL).flush(ready());
    await fixture.whenStable();
    expect(
      screen.getByText(
        'Nova atividade no fim da aula, depois das que já estavam.',
      ),
    ).toBeTruthy();
  });

  describe('KBC-206 BR-4: a lesson started from the plan shows only what its kind promised', () => {
    const MIXED = ready({
      activities: [
        { id: 1, kind: 'explanation', body: 'A glicólise quebra a glicose.' },
        { id: 2, kind: 'open_exercise', body: 'Explique o saldo de ATP.' },
        { id: 3, kind: 'multiple_choice', body: 'Quantos ATP? (a) 2 (b) 4' },
        { id: 4, kind: 'case', body: 'Um atleta em jejum…' },
      ],
    });
    const kinds = () =>
      screen
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent?.trim())
        .filter((text) =>
          ['Explicação', 'Exercício', 'Múltipla escolha', 'Caso'].includes(
            text ?? '',
          ),
        );

    it('a quick question never shows an open exercise or a case; "Ver a aula inteira" shows them', async () => {
      const { fixture } = await open(MIXED, {}, { only: 'quick' });
      expect(
        screen.getByText(/Só o que cabe em: Pergunta rápida/),
      ).toBeTruthy();
      expect(kinds()).toEqual(['Múltipla escolha']);
      fireEvent.click(
        screen.getByRole('button', { name: 'Ver a aula inteira' }),
      );
      await fixture.whenStable();
      expect(kinds()).toEqual([
        'Explicação',
        'Exercício',
        'Múltipla escolha',
        'Caso',
      ]);
    });

    it('a full lesson, or one not started from the plan, shows everything', async () => {
      await open(MIXED, {}, { only: 'lesson' });
      expect(screen.queryByText(/Só o que cabe em/)).toBeNull();
      expect(kinds()).toHaveLength(4);
    });

    it('a kind the lesson does not have yet says so', async () => {
      await open(
        ready({
          activities: [{ id: 1, kind: 'case', body: 'Um atleta em jejum…' }],
        }),
        {},
        { only: 'quick' },
      );
      expect(
        screen.getByText(/ainda não tem atividades de Pergunta rápida/),
      ).toBeTruthy();
    });
  });
});
