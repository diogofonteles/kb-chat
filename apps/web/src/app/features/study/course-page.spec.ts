import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type {
  StudyCourse,
  StudyCoursePlan,
  StudyDiscipline,
} from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { of, throwError } from 'rxjs';
import { StudyCourseApi } from '@core/api/study-course-api.js';
import { CoursePage } from './course-page.js';

const TOPICS = [{ slug: 'bioquimica', title: 'Bioquímica' }];

const discipline = (over: Partial<StudyDiscipline>): StudyDiscipline => ({
  key: 'x',
  name: 'X',
  semester: 1,
  status: 'current',
  requires: [],
  topic: null,
  weight: 1,
  deadlines: [],
  topicTitle: null,
  access: null,
  goal: false,
  ...over,
});

const GRID: StudyCourse = {
  topics: TOPICS,
  course: {
    name: '',
    semester: 4,
    blocks: [],
    updatedAt: '2026-12-16T12:00:00.000Z',
    disciplines: [
      discipline({ key: 'bioquimica', name: 'Bioquímica', status: 'done' }),
      discipline({
        key: 'nutricao-clinica',
        name: 'Nutrição Clínica',
        semester: 6,
        status: 'future',
        requires: ['bioquimica'],
      }),
      discipline({
        key: 'alquimia',
        name: 'Alquimia',
        semester: 4,
        topic: 'alquimia',
        access: 'removed',
      }),
    ],
  },
};

const PLAN: StudyCoursePlan = {
  activity: null,
  available: 120,
  goals: [
    {
      key: 'anatomia',
      name: 'Anatomia',
      topic: 'anatomia',
      weight: 1,
      minutes: 30,
      access: 'ok',
      deadlines: [
        {
          kind: 'exam',
          date: '2026-12-18',
          title: 'P1',
          covered: false,
          missingMinutes: 30,
        },
      ],
    },
  ],
};

async function open(
  course: StudyCourse,
  api: Partial<Record<keyof StudyCourseApi, unknown>> = {},
) {
  const rendered = await render(CoursePage, {
    providers: [
      provideZonelessChangeDetection(),
      provideRouter([]),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyCourseApi, useValue: api },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  http.expectOne('/api/v1/study/course').flush(course);
  await new Promise((resolve) => setTimeout(resolve));
  TestBed.tick();
  if (course.course)
    http
      .expectOne((request) =>
        request.url.startsWith('/api/v1/study/course/plan'),
      )
      .flush(PLAN);
  await rendered.fixture.whenStable();
  return { ...rendered, http };
}

const pdf = () => new File(['%PDF'], 'matriz.pdf', { type: 'application/pdf' });

const choose = (file: File) => {
  const input = screen.getByLabelText(/PDF da matriz/);
  Object.defineProperty(input, 'files', { value: [file] });
  fireEvent.change(input);
};

const apiError = (code: string, status: number) =>
  throwError(
    () =>
      new HttpErrorResponse({
        status,
        error: { error: { code, message: 'x' } },
      }),
  );

describe('CoursePage (KBC-207)', () => {
  it('AC-1: shows what reading costs before the AI, then the disciplines to confirm with their status', async () => {
    const read = vi.fn(() => of({ id: 'r-1', pages: 3, estimateUsd: 0.012 }));
    const propose = vi.fn(() =>
      of({
        disciplines: [
          {
            key: 'bioquimica',
            name: 'Bioquímica',
            semester: 1,
            status: 'done',
            requires: [],
            topic: null,
            weight: 1,
            deadlines: [],
          },
        ],
      }),
    );
    const { fixture } = await open(
      { course: null, topics: TOPICS },
      {
        read,
        propose,
      },
    );
    const semester = screen.getByLabelText('Em que semestre você está?');
    fireEvent.change(semester, { target: { value: '4' } });
    choose(pdf());
    await fixture.whenStable();
    expect(screen.getByText(/3 páginas/)).toBeTruthy();
    expect(screen.getByText(/custa até US\$ 0,012/)).toBeTruthy();
    expect(propose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ler as disciplinas' }));
    await fixture.whenStable();
    expect(propose).toHaveBeenCalledWith('r-1', 4);
    expect(
      screen.getByRole('heading', { name: 'Confira a sua grade' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('option', { name: 'Concluída', selected: true }),
    ).toBeTruthy();
  });

  it('AC-5: a scanned PDF says it could not read disciplines and typing stays', async () => {
    const read = vi.fn(() => apiError('STUDY_COURSE_UNREADABLE', 422));
    const { fixture } = await open({ course: null, topics: TOPICS }, { read });
    choose(pdf());
    await fixture.whenStable();
    expect(screen.getByRole('alert').textContent).toContain(
      'Não consegui ler disciplinas neste arquivo',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Digitar a grade' }));
    await fixture.whenStable();
    expect(
      screen.getByRole('heading', { name: 'Confira a sua grade' }),
    ).toBeTruthy();
  });

  it('AC-8: without an AI the upload says it needs one, and typing stays', async () => {
    const read = vi.fn(() => apiError('LLM_NOT_CONFIGURED', 409));
    const { fixture } = await open({ course: null, topics: TOPICS }, { read });
    choose(pdf());
    await fixture.whenStable();
    expect(screen.getByRole('alert').textContent).toContain(
      'precisa de uma IA configurada',
    );
    expect(
      screen.getByRole('button', { name: 'Digitar a grade' }),
    ).toBeTruthy();
  });

  it('AC-2, BR-5: the grid shows a future discipline’s base, offers review of a done one, and a removed collection', async () => {
    const { fixture } = await open(GRID);
    expect(screen.getByText(/Base:/).parentElement?.textContent).toContain(
      'Bioquímica',
    );
    expect(screen.getByText('Acesso removido')).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: /Revisar esta disciplina/u }),
    );
    await fixture.whenStable();
    // The editor opens on that discipline, to link it to a collection.
    const opened = screen
      .getByText('Bioquímica', { selector: 'summary .name' })
      .closest('details');
    expect(opened?.open).toBe(true);
    expect(
      screen
        .getByText('Nutrição Clínica', { selector: 'summary .name' })
        .closest('details')?.open,
    ).toBe(false);
  });

  it('AC-4: the plan says which exam is not covered and how much is missing', async () => {
    await open(GRID);
    // R2-03: with a collection linked, an empty "Estudar agora" is about the time chosen.
    expect(screen.getByText(/Nada cabe neste tempo e aparelho/u)).toBeTruthy();
    expect(screen.getByText(/não coberta, faltam 30 min/)).toBeTruthy();
    expect(screen.getByText(/120 min disponíveis/)).toBeTruthy();
  });

  it('AC-6: a past date refused by the API shows the field message', async () => {
    const save = vi.fn(() => apiError('STUDY_DEADLINE_PAST', 400));
    const { fixture } = await open(GRID, { save });
    fireEvent.click(screen.getByRole('button', { name: 'Editar a grade' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar grade' }));
    await fixture.whenStable();
    expect(screen.getByRole('alert').textContent).toContain('já passou');
  });

  it('R1-02: an exam saved before and now past does not block saving the grid', async () => {
    const save = vi.fn(() => of(GRID));
    const past: StudyCourse = {
      ...GRID,
      course: GRID.course && {
        ...GRID.course,
        disciplines: [
          discipline({
            key: 'bioquimica',
            name: 'Bioquímica',
            deadlines: [{ kind: 'exam', date: '2020-01-10', title: 'P1' }],
          }),
        ],
      },
    };
    const { fixture } = await open(past, { save });
    fireEvent.click(screen.getByRole('button', { name: 'Editar a grade' }));
    await fixture.whenStable();
    expect(
      screen.getByLabelText('Data do prazo de Bioquímica').getAttribute('min'),
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar grade' }));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('R2-02: a collection linked to one discipline cannot be chosen for another', async () => {
    const linked: StudyCourse = {
      ...GRID,
      course: GRID.course && {
        ...GRID.course,
        disciplines: [
          discipline({
            key: 'bioquimica',
            name: 'Bioquímica',
            topic: 'bioquimica',
            topicTitle: 'Bioquímica',
            access: 'ok',
          }),
          discipline({ key: 'anatomia', name: 'Anatomia' }),
        ],
      },
    };
    const { fixture } = await open(linked);
    fireEvent.click(screen.getByRole('button', { name: 'Editar a grade' }));
    await fixture.whenStable();
    const taken = screen.getByRole('option', {
      name: 'Bioquímica (já ligado a Bioquímica)',
    }) as HTMLOptionElement;
    expect(taken.disabled).toBe(true);
    const own = screen
      .getAllByRole('option', { name: 'Bioquímica' })
      .map((one) => (one as HTMLOptionElement).disabled);
    expect(own).toContain(false);
  });
});
