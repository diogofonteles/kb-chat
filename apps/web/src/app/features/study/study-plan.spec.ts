import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StudyPlan } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { of } from 'rxjs';
import { StudyPlanApi } from '@core/api/study-plan-api.js';
import { StudyPlanPanel } from './study-plan.js';

const BASE = '/api/v1/topics/bioquimica/study/plan';

const PLAN: StudyPlan = {
  activity: {
    kind: 'cards',
    node: null,
    name: null,
    minutes: 6,
    reason: 'reviews_due',
    cards: 12,
  },
  week: {
    available: 270,
    planned: ['Glicólise', 'Ciclo de Krebs', 'Lipídios'],
    done: [],
    postponed: ['Glicólise'],
    cut: ['Ciclo de Krebs', 'Lipídios'],
    examCovered: false,
    examDate: '2026-12-25',
  },
  availability: {
    blocks: [{ days: [1, 2, 3, 4, 5], minutes: 30, device: 'phone' }],
    weights: {},
  },
  estimates: {
    cards: 0.5,
    quick: 3,
    short_lesson: 12,
    exercise: 8,
    lesson: 15,
    interleaved: 20,
    case: 15,
  },
};

async function open(
  api: Partial<Record<keyof StudyPlanApi, unknown>> = {},
  goals: string[] = ['Meta um', 'Meta dois'],
) {
  const rendered = await render(StudyPlanPanel, {
    inputs: { topic: 'bioquimica', goals },
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyPlanApi, useValue: api },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  return { ...rendered, http };
}

const flushPlan = async (
  http: HttpTestingController,
  fixture: { whenStable: () => Promise<unknown> },
  plan: StudyPlan,
) => {
  http.expectOne((request) => request.url.startsWith(BASE)).flush(plan);
  await fixture.whenStable();
};

describe('StudyPlanPanel (KBC-206)', () => {
  it('AC-1: asks with the time and device chosen and shows the review with its estimate', async () => {
    const { http, fixture } = await open();
    const first = http.expectOne((request) => request.url.startsWith(BASE));
    expect(first.request.url).toContain('minutes=15');
    first.flush(PLAN);
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('radio', { name: '10 min' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Celular' }));
    TestBed.tick();
    const asked = http.match((request) => request.url.startsWith(BASE));
    expect(asked.at(-1)?.request.url).toBe(`${BASE}?device=phone&minutes=10`);
    asked.at(-1)?.flush(PLAN);
    await fixture.whenStable();
    expect(screen.getByText(/Revisão de cartões/)).toBeTruthy();
    expect(screen.getByText(/12 cartões/)).toBeTruthy();
    expect(screen.getByText('Cerca de 6 min')).toBeTruthy();
    expect(screen.getByText(/Há cartões vencidos/)).toBeTruthy();
  });

  it('"Livre" asks without a time', async () => {
    const { http, fixture } = await open();
    await flushPlan(http, fixture, PLAN);
    fireEvent.click(screen.getByRole('radio', { name: 'Livre' }));
    TestBed.tick();
    const asked = http.match((request) => request.url.startsWith(BASE));
    expect(asked.at(-1)?.request.url).not.toContain('minutes=');
    asked.forEach((one) => one.flush(PLAN));
  });

  it('FR-2: "Começar" hands the activity to the page', async () => {
    const { http, fixture } = await open();
    await flushPlan(http, fixture, PLAN);
    const begun = vi.fn();
    fixture.componentInstance.begin.subscribe(begun);
    fireEvent.click(screen.getByRole('button', { name: 'Começar' }));
    expect(begun).toHaveBeenCalledWith({ activity: PLAN.activity });
  });

  it('AC-3, BR-5: the week says what was postponed, what was cut and that the exam is not covered', async () => {
    const { http, fixture } = await open();
    await flushPlan(http, fixture, PLAN);
    expect(
      screen.getByText(/Seg, Ter, Qua, Qui, Sex, 30 min no celular/),
    ).toBeTruthy();
    expect(screen.getByText('270 min disponíveis nesta semana.')).toBeTruthy();
    const week = screen.getByRole('group', { name: 'Sua semana' });
    expect(week.textContent).toContain('Adiado: Glicólise.');
    expect(week.textContent).toContain('Ciclo de Krebs, Lipídios.');
    expect(
      screen.getByText(/A prova de 25\/12\/2026 não está coberta/),
    ).toBeTruthy();
  });

  it('FR-1: the week is edited and saved with the goal lines’ weights; a block with no day cannot be saved', async () => {
    const saveAvailability = vi.fn(() => of(null));
    const { http, fixture } = await open({ saveAvailability });
    await flushPlan(http, fixture, {
      ...PLAN,
      availability: { blocks: [], weights: {} },
    });
    expect(
      screen.getByText(/Diga quanto tempo você tem na semana/),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Editar semana' }));
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar bloco' }));
    await fixture.whenStable();
    for (const day of ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'])
      fireEvent.click(screen.getByRole('checkbox', { name: day }));
    await fixture.whenStable();
    expect(
      screen.getByText(/Cada bloco precisa de pelo menos um dia/),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Salvar semana' }),
    ).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Sáb' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Meta dois' }), {
      target: { value: '3' },
    });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar semana' }));
    TestBed.tick();
    http
      .match((request) => request.url.startsWith(BASE))
      .forEach((one) => one.flush(PLAN));
    await fixture.whenStable();
    expect(saveAvailability).toHaveBeenCalledWith('bioquimica', {
      blocks: [{ days: [6], minutes: 30, device: 'phone' }],
      weights: { '2': 3 },
    });
    expect(screen.getByRole('button', { name: 'Editar semana' })).toBeTruthy();
  });

  it('nothing pending says so, with no button', async () => {
    const { http, fixture } = await open();
    await flushPlan(http, fixture, { ...PLAN, activity: null });
    expect(screen.getByText(/Nada pendente agora/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Começar' })).toBeNull();
  });

  it('R1-07, WCAG 2.4.3: a plan read again keeps the week being edited; focus goes to the editor and back', async () => {
    const { http, fixture } = await open();
    await flushPlan(http, fixture, PLAN);
    fireEvent.click(screen.getByRole('button', { name: 'Editar semana' }));
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('plan-editor-title');
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar bloco' }));
    fireEvent.click(screen.getByRole('radio', { name: '30 min' }));
    TestBed.tick();
    http
      .match((request) => request.url.startsWith(BASE))
      .forEach((one) => one.flush(PLAN));
    await fixture.whenStable();
    expect(screen.getAllByRole('group', { name: /Bloco \d/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('plan-edit-week');
  });

  it('a plan that fails to be read again keeps the last one and says so', async () => {
    const { http, fixture } = await open();
    await flushPlan(http, fixture, PLAN);
    fireEvent.click(screen.getByRole('radio', { name: '60 min' }));
    TestBed.tick();
    http
      .expectOne((request) => request.url.startsWith(BASE))
      .flush('', { status: 500, statusText: 'x' });
    await fixture.whenStable();
    expect(screen.getByText(/Não consegui atualizar o plano/)).toBeTruthy();
    expect(screen.getByText('Cerca de 6 min')).toBeTruthy();
  });
});
