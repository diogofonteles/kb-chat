import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from '@angular/router';
import type { StudyState } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { of, throwError } from 'rxjs';
import { StudyApi } from '@core/api/study-api.js';
import { ChatStore } from '@features/chat/chat-store.js';
import { StudyPage } from './study-page.js';

const URL = '/api/v1/topics/bioquimica/study';
const ANSWERS = {
  purpose: 'passar na prova',
  deadline: '',
  start: '',
  materials: '',
};
const CARD = [
  'Vou conseguir explicar a glicólise',
  'Vou conseguir explicar os lipídios',
  'Vou conseguir calcular o ATP',
];
const SUBJECTS = [
  {
    node: 'metabolismo',
    name: 'Metabolismo',
    description: '',
    depth: 0,
    studied: false,
  },
  {
    node: 'glicolise',
    name: 'Glicólise',
    description: '',
    depth: 1,
    studied: true,
  },
];

const withGoal = (over: Partial<StudyState> = {}): StudyState => ({
  goal: {
    answers: ANSWERS,
    card: CARD,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  },
  subjects: SUBJECTS,
  next: { node: 'metabolismo', name: 'Metabolismo', reason: 'first' },
  resume: null,
  mapMissing: false,
  ...over,
});

const NO_GOAL: StudyState = {
  goal: null,
  subjects: SUBJECTS,
  next: null,
  resume: null,
  mapMissing: false,
};

async function open(
  answer: StudyState | 'fails',
  api: Partial<Record<keyof StudyApi, unknown>> = {},
) {
  const rendered = await render(StudyPage, {
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      { provide: StudyApi, useValue: api },
      {
        provide: ActivatedRoute,
        useValue: { paramMap: of(convertToParamMap({ slug: 'bioquimica' })) },
      },
      {
        provide: ChatStore,
        useValue: {
          topicList: signal([{ slug: 'bioquimica', title: 'Bioquímica' }]),
        },
      },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  const request = http.expectOne(URL);
  if (answer === 'fails') request.flush('', { status: 500, statusText: 'x' });
  else request.flush(answer);
  await rendered.fixture.whenStable();
  return { ...rendered, http };
}

const purpose = () =>
  screen.getByLabelText('Para que você quer estudar este acervo?');

describe('StudyPage (KBC-200)', () => {
  it('AC-1: with no goal, the purpose drafts an editable card that is confirmed', async () => {
    const draft = vi.fn(() => of(CARD));
    const saveGoal = vi.fn(() => of(withGoal()));
    const { fixture } = await open(NO_GOAL, { draft, saveGoal });
    expect(screen.getByText('Bioquímica')).toBeTruthy();
    const propose = screen.getByRole('button', { name: 'Propor metas' });
    expect((propose as HTMLButtonElement).disabled).toBe(true);
    fireEvent.input(purpose(), { target: { value: 'passar na prova' } });
    await fixture.whenStable();
    fireEvent.click(propose);
    await fixture.whenStable();
    expect(draft).toHaveBeenCalledWith('bioquimica', ANSWERS);
    fireEvent.input(screen.getByRole('textbox', { name: 'Meta 3' }), {
      target: { value: 'Vou conseguir montar o ciclo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar meta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remover meta 4' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar metas' }));
    await fixture.whenStable();
    expect(saveGoal).toHaveBeenCalledWith('bioquimica', {
      answers: ANSWERS,
      card: [CARD[0], CARD[1], 'Vou conseguir montar o ciclo'],
    });
    expect(
      screen.getByRole('heading', { name: 'Próxima atividade' }),
    ).toBeTruthy();
  });

  it('a card below three lines cannot be confirmed', async () => {
    const { fixture } = await open(NO_GOAL, { draft: () => of(CARD) });
    fireEvent.input(purpose(), { target: { value: 'x' } });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Propor metas' }));
    await fixture.whenStable();
    fireEvent.input(screen.getByRole('textbox', { name: 'Meta 3' }), {
      target: { value: '   ' },
    });
    await fixture.whenStable();
    expect(
      (
        screen.getByRole('button', {
          name: 'Confirmar metas',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('says why a draft failed', async () => {
    const { fixture } = await open(NO_GOAL, {
      draft: () => throwError(() => new Error('offline')),
    });
    fireEvent.input(purpose(), { target: { value: 'x' } });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Propor metas' }));
    await fixture.whenStable();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('AC-2, AC-5: the resume, one next activity with its reason, and the subjects by depth', async () => {
    await open(
      withGoal({
        resume: {
          node: 'glicolise',
          name: 'Glicólise',
          nextStep: 'Rever Metabolismo',
          at: '2026-12-15T00:00:00.000Z',
        },
        next: { node: 'metabolismo', name: 'Metabolismo', reason: 'done' },
      }),
    );
    expect(screen.getByText('Você parou em Glicólise')).toBeTruthy();
    expect(screen.getByText('Rever Metabolismo')).toBeTruthy();
    expect(
      screen.getByText(
        'Você já passou por todos os assuntos; reveja o último.',
      ),
    ).toBeTruthy();
    const nested = screen.getByRole('button', { name: /Glicólise/ });
    expect(nested.textContent).toContain('estudado');
    expect(nested.closest('li')?.style.paddingInlineStart).toBe('1.25rem');
  });

  it('opens the next activity as a lesson and goes back to the subjects', async () => {
    const { fixture, http } = await open(withGoal());
    fireEvent.click(screen.getByRole('button', { name: 'Estudar agora' }));
    TestBed.tick();
    http
      .expectOne(`${URL}/lessons/metabolismo`)
      .flush('', { status: 404, statusText: 'Not Found' });
    await fixture.whenStable();
    expect(screen.getByRole('heading', { name: 'Metabolismo' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '← Assuntos' }));
    await fixture.whenStable();
    expect(screen.getByRole('heading', { name: 'Assuntos' })).toBeTruthy();
  });

  it('"Editar metas" brings the kept goal back to the form', async () => {
    const { fixture } = await open(withGoal());
    fireEvent.click(screen.getByRole('button', { name: 'Editar metas' }));
    await fixture.whenStable();
    expect((purpose() as HTMLTextAreaElement).value).toBe('passar na prova');
    expect(
      (screen.getByRole('textbox', { name: 'Meta 1' }) as HTMLInputElement)
        .value,
    ).toBe(CARD[0]);
  });

  it('a collection with no map says so', async () => {
    await open({ ...NO_GOAL, subjects: [], mapMissing: true });
    expect(
      screen.getByText('Este acervo ainda não tem mapa de assuntos'),
    ).toBeTruthy();
  });

  it('offers to try again when the state does not load', async () => {
    const { fixture, http } = await open('fails');
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    TestBed.tick();
    http.expectOne(URL).flush(NO_GOAL);
    await fixture.whenStable();
    expect(purpose()).toBeTruthy();
  });
});
