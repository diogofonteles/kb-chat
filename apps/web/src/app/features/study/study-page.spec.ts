import {
  HttpResponse,
  provideHttpClient,
  withInterceptors,
  type HttpInterceptorFn,
} from '@angular/common/http';
import { StudyPlanApi } from '@core/api/study-plan-api.js';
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
import type { ResearchEvent, StudyState } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { BehaviorSubject, Subject, map, of, throwError } from 'rxjs';
import { StudyApi } from '@core/api/study-api.js';
import { SessionStore } from '@core/auth/session-store.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { SettingsStore } from '@features/settings/settings-store.js';
import { ChatStore } from '@features/chat/chat-store.js';
import { StudyPage } from './study-page.js';

const URL = '/api/v1/topics/bioquimica/study';

/** The progress (KBC-205) and plan (KBC-206) panels read their own endpoints: answered empty. */
const PANELS: Readonly<Record<string, unknown>> = {
  progress: { goals: [], subjects: [], diagnostic: null },
  plan: {
    activity: null,
    week: {
      available: 0,
      planned: [],
      done: [],
      postponed: [],
      cut: [],
      examCovered: null,
      examDate: null,
    },
    availability: { blocks: [], weights: {} },
    estimates: {
      cards: 0.5,
      quick: 3,
      short_lesson: 12,
      exercise: 8,
      lesson: 15,
      interleaved: 20,
      case: 15,
    },
  },
};
const progressAnswered: HttpInterceptorFn = (request, next) => {
  const panel = /\/study\/(progress|plan)(\?|$)/u.exec(request.url)?.[1];
  return panel
    ? of(new HttpResponse({ status: 200, body: PANELS[panel] }))
    : next(request);
};
const ANSWERS = {
  purpose: 'passar na prova',
  deadline: '',
  start: '',
  materials: '',
  examDate: '',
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

const NO_LIST: StudyState['interleaved'] = {
  offered: false,
  activities: [],
  sources: [],
  corrections: [],
};

const NO_REVIEW = { due: 0, minutes: 0, total: 0 };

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
  hidden: false,
  path: null,
  interleaved: NO_LIST,
  review: NO_REVIEW,
  ...over,
});

const NO_GOAL: StudyState = {
  goal: null,
  subjects: SUBJECTS,
  next: null,
  resume: null,
  mapMissing: false,
  hidden: false,
  path: null,
  interleaved: NO_LIST,
  review: NO_REVIEW,
};

async function open(
  answer: StudyState | 'fails',
  api: Partial<Record<keyof StudyApi, unknown>> = {},
  {
    role = 'member',
    slugs,
    planApi = {},
  }: {
    role?: string;
    slugs?: BehaviorSubject<string>;
    planApi?: Partial<Record<keyof StudyPlanApi, unknown>>;
  } = {},
) {
  const slug = slugs ?? new BehaviorSubject('bioquimica');
  const rendered = await render(StudyPage, {
    providers: [
      { provide: SessionStore, useValue: { me: signal({ role }) } },
      {
        provide: SettingsStore,
        useValue: { aiStatus: { hasValue: () => false, value: () => null } },
      },
      {
        provide: SpendStore,
        useValue: {
          configured: () => true,
          label: () => '',
          refresh: () => undefined,
        },
      },
      provideZonelessChangeDetection(),
      provideHttpClient(withInterceptors([progressAnswered])),
      provideHttpClientTesting(),
      provideRouter([]),
      { provide: StudyApi, useValue: api },
      { provide: StudyPlanApi, useValue: planApi },
      {
        provide: ActivatedRoute,
        useValue: {
          paramMap: slug.pipe(map((one) => convertToParamMap({ slug: one }))),
        },
      },
      {
        provide: ChatStore,
        useValue: {
          topicList: signal([{ slug: 'bioquimica', title: 'Bioquímica' }]),
          topics: { reload: vi.fn() },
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
    // WCAG 2.4.3: focus goes to the lesson, and back to the subjects.
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Metabolismo' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '← Assuntos' }));
    await fixture.whenStable();
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Percurso' }),
    );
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

  it('another collection starts over: no goal, answers nor lesson of the first one', async () => {
    const slugs = new BehaviorSubject('bioquimica');
    const { fixture, http } = await open(NO_GOAL, {}, { slugs });
    fireEvent.input(purpose(), { target: { value: 'passar na prova' } });
    await fixture.whenStable();
    slugs.next('fisiologia');
    TestBed.tick();
    http.expectOne('/api/v1/topics/fisiologia/study').flush(NO_GOAL);
    await fixture.whenStable();
    expect((purpose() as HTMLTextAreaElement).value).toBe('');
  });

  it('D2: a member sees that study mode is off here, and nothing else', async () => {
    await open(withGoal({ hidden: true }));
    expect(
      screen.getByText('O modo de estudo está desligado neste acervo'),
    ).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'Próxima atividade' }),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /Mostrar o modo/ })).toBeNull();
  });

  it('D2: a master hides it, and can show it again', async () => {
    const setHidden = vi.fn(() => of(undefined));
    const { fixture, http } = await open(
      withGoal(),
      { setHidden },
      { role: 'master' },
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Esconder o modo de estudo deste acervo',
      }),
    );
    expect(setHidden).toHaveBeenCalledWith('bioquimica', true);
    TestBed.tick();
    http.expectOne(URL).flush(withGoal({ hidden: true }));
    await fixture.whenStable();
    expect(
      screen.getByRole('heading', { name: 'Próxima atividade' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Mostrar o modo de estudo' }),
    );
    expect(setHidden).toHaveBeenCalledWith('bioquimica', false);
  });

  it('KBC-201: with a path, the path takes the subjects’ place and the next is the first unlocked', async () => {
    await open(
      withGoal({
        next: { node: 'glicolise', name: 'Glicólise', reason: 'unlocked' },
        path: {
          origin: 'syllabus',
          generatedAt: '2026-12-15T00:00:00.000Z',
          changes: null,
          items: [
            {
              node: 'glicolise',
              name: 'Glicólise',
              depth: 'essential',
              requires: [],
              goals: [1],
              known: false,
              studied: false,
              unlocked: true,
            },
          ],
        },
      }),
    );
    expect(screen.getByRole('heading', { name: 'Percurso' })).toBeTruthy();
    expect(screen.getByText('Baseado na ementa enviada')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Assuntos' })).toBeNull();
    // KBC-205 FR-3: progress sits below the goals, with the diagnostic open to a path.
    expect(screen.getByRole('heading', { name: 'Progresso' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Fazer o diagnóstico' }),
    ).toHaveProperty('disabled', false);
    expect(
      screen.getByText('Você já estudou ou já sabe o que ele pede antes.'),
    ).toBeTruthy();
  });

  it('KBC-202 AC-5: with one subject studied, no interleaved list is offered', async () => {
    await open(withGoal());
    expect(
      screen.queryByRole('heading', { name: 'Lista intercalada' }),
    ).toBeNull();
  });

  it('KBC-202 FR-4: once offered, the list is made, then its exercises are answered unlabelled', async () => {
    const events = new Subject<ResearchEvent>();
    const interleave = vi.fn(() => events);
    const { fixture, http } = await open(
      withGoal({ interleaved: { ...NO_LIST, offered: true } }),
      { interleave },
    );
    expect(
      screen.getByRole('heading', { name: 'Lista intercalada' }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Montar lista intercalada' }),
    );
    expect(interleave).toHaveBeenCalledWith('bioquimica');
    events.complete();
    TestBed.tick();
    http.expectOne(URL).flush(
      withGoal({
        interleaved: {
          ...NO_LIST,
          offered: true,
          activities: [
            { id: 0, kind: 'open_exercise', body: 'Quantos ATP de saldo?' },
          ],
        },
      }),
    );
    await fixture.whenStable();
    expect(screen.getByText('Quantos ATP de saldo?')).toBeTruthy();
    expect(screen.getByLabelText('Sua resposta')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Montar outra lista' }),
    ).toBeTruthy();
  });

  it('KBC-203 FR-2: today’s cards and their time; "Revisar agora" opens the review, back reads the count again', async () => {
    const { fixture, http } = await open(
      withGoal({ review: { due: 12, minutes: 5, total: 20 } }),
    );
    expect(screen.getByText(/12 cartões, cerca de 5 min/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Revisar agora' }));
    TestBed.tick();
    http.expectOne(`${URL}/review`).flush({
      cards: [],
      minutes: 0,
      examDate: null,
    });
    await fixture.whenStable();
    expect(screen.getByRole('heading', { name: 'Revisão' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Parar por hoje/ }));
    TestBed.tick();
    http.expectOne(URL).flush(withGoal());
    await fixture.whenStable();
    expect(screen.getByText(/conclui uma aula/)).toBeTruthy();
  });

  it('KBC-203 BR-6: the exam date goes with the goal', async () => {
    const draft = vi.fn(() => of(CARD));
    const saveGoal = vi.fn(() => of(withGoal()));
    const { fixture } = await open(NO_GOAL, { draft, saveGoal });
    fireEvent.input(purpose(), { target: { value: 'passar na prova' } });
    fireEvent.input(screen.getByLabelText('Data da prova (opcional)'), {
      target: { value: '2026-12-25' },
    });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Propor metas' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar metas' }));
    expect(saveGoal).toHaveBeenCalledWith('bioquimica', {
      answers: { ...ANSWERS, examDate: '2026-12-25' },
      card: CARD,
    });
  });

  describe('KBC-206 BR-6: the planned activity is measured until that very activity ends', () => {
    type Page = Record<string, (...args: unknown[]) => void>;
    const planned = (kind: string, node: string | null = 'glicolise') => ({
      kind,
      node,
      name: node ? 'Glicólise' : null,
      minutes: 12,
      reason: 'next_on_path',
      cards: kind === 'cards' ? 4 : null,
    });

    async function measuring() {
      const timing = vi.fn(() => of(null));
      const rendered = await open(withGoal(), {}, { planApi: { timing } });
      const page = rendered.fixture.componentInstance as unknown as Page;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      const after = (minutes: number) =>
        clock.mockReturnValue(1_000_000 + minutes * 60_000);
      return { page, timing, after };
    }

    afterEach(() => vi.restoreAllMocks());

    it('a planned lesson closed sends its kind and minutes', async () => {
      const { page, timing, after } = await measuring();
      page['startPlanned']?.(planned('short_lesson'));
      after(20);
      page['lessonClosed']?.();
      expect(timing).toHaveBeenCalledWith('bioquimica', {
        kind: 'short_lesson',
        minutes: 20,
      });
    });

    it('a planned lesson left without closing sends nothing, even when another closes later', async () => {
      const { page, timing, after } = await measuring();
      page['startPlanned']?.(planned('lesson'));
      page['backToSubjects']?.();
      page['study']?.('glicolise', 'Glicólise');
      after(30);
      page['lessonClosed']?.();
      expect(timing).not.toHaveBeenCalled();
    });

    it('cards are measured per card graded; a review not started from the plan sends nothing', async () => {
      const { page, timing, after } = await measuring();
      page['startPlanned']?.(planned('cards', null));
      after(2);
      page['closeView']?.(4);
      expect(timing).toHaveBeenCalledWith('bioquimica', {
        kind: 'cards',
        minutes: 0.5,
      });
      timing.mockClear();
      page['openView']?.('review');
      after(10);
      page['closeView']?.(3);
      expect(timing).not.toHaveBeenCalled();
    });

    it('R2-02, R2-04: "Ver a aula inteira" measures a full lesson; a closed lesson keeps its cut', async () => {
      const { page, timing, after } = await measuring();
      const kind = () =>
        (page as unknown as { planKind: () => unknown }).planKind();
      page['startPlanned']?.(planned('quick'));
      after(2);
      page['lessonClosed']?.();
      expect(timing).toHaveBeenCalledWith('bioquimica', {
        kind: 'quick',
        minutes: 2,
      });
      expect(kind()).toBe('quick');
      timing.mockClear();
      page['backToSubjects']?.();
      expect(kind()).toBeNull();
      page['startPlanned']?.(planned('quick'));
      page['widened']?.();
      expect(kind()).toBeNull();
      // Started at minute 2, closed at minute 20.
      after(20);
      page['lessonClosed']?.();
      expect(timing).toHaveBeenCalledWith('bioquimica', {
        kind: 'lesson',
        minutes: 18,
      });
    });

    it('R2-03: a lesson under 15 s is not sent', async () => {
      const { page, timing, after } = await measuring();
      page['startPlanned']?.(planned('quick'));
      after(0.1);
      page['lessonClosed']?.();
      expect(timing).not.toHaveBeenCalled();
    });

    it('a planned review closed with no card graded sends nothing', async () => {
      const { page, timing, after } = await measuring();
      page['startPlanned']?.(planned('cards', null));
      after(1);
      page['closeView']?.(0);
      expect(timing).not.toHaveBeenCalled();
    });
  });
});
