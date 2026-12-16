import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  StudyDiagnostic,
  StudyProgress,
  StudyProgressSubject,
} from '@kb-chat/contracts';
import { fireEvent, render, screen, within } from '@testing-library/angular';
import { of } from 'rxjs';
import { StudyProgressApi } from '@core/api/study-progress-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { SettingsStore } from '@features/settings/settings-store.js';
import { StudyProgressPanel } from './study-progress.js';

const URL = '/api/v1/topics/bioquimica/study/progress';
const subject = (
  node: string,
  name: string,
  over: Partial<StudyProgressSubject> = {},
): StudyProgressSubject => ({
  node,
  name,
  mastery: 'new',
  adjusted: false,
  knownFrom: null,
  fragile: false,
  last: null,
  ...over,
});

const SUBJECTS = [
  subject('glicolise', 'Glicólise', {
    mastery: 'autonomous',
    last: {
      kind: 'activity',
      right: true,
      support: 'alone',
      at: '2026-12-15T12:00:00.000Z',
      note: null,
    },
  }),
  subject('bioenergetica', 'Bioenergética', {
    mastery: 'autonomous',
    knownFrom: 'diagnostic',
  }),
  subject('krebs', 'Ciclo de Krebs', { mastery: 'building', fragile: true }),
  subject('enzimas', 'Enzimas', { mastery: 'autonomous', adjusted: true }),
  subject('lipidios', 'Lipídios'),
];

const PROGRESS: StudyProgress = {
  goals: [
    {
      line: 1,
      text: 'Vou conseguir explicar o metabolismo',
      reached: 3,
      total: 5,
      subjects: SUBJECTS.map((one) => one.node),
      external: false,
      records: [],
    },
    {
      line: 2,
      text: 'Vou conseguir executar dosagem de glicose no laboratório',
      reached: 0,
      total: 0,
      subjects: [],
      external: true,
      records: [],
    },
  ],
  subjects: SUBJECTS,
  diagnostic: null,
};

const QUESTION: StudyDiagnostic = {
  total: 10,
  current: 1,
  question: 'Quantos ATP de saldo uma glicose dá?',
  subject: 'Bioenergética',
  known: [],
  fragile: [],
};

async function open(
  api: Partial<Record<keyof StudyProgressApi, unknown>> = {},
  answer: StudyProgress = PROGRESS,
  hasPath = true,
) {
  const rendered = await render(StudyProgressPanel, {
    inputs: { topic: 'bioquimica', hasPath },
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyProgressApi, useValue: api },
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
  http.expectOne(URL).flush(answer);
  await rendered.fixture.whenStable();
  return rendered;
}

/** A paragraph by its whole text, label span included. */
const paragraph = (text: RegExp) =>
  screen.getByText(
    (_, element) =>
      element?.tagName === 'P' && text.test(element.textContent ?? ''),
  );

describe('StudyProgressPanel (KBC-205)', () => {
  it('AC-3, BR-4: a goal line says how many subjects are done alone and names the missing ones', async () => {
    await open();
    expect(
      screen.getByText(/3 de 5 assuntos você já faz\s+sozinho/),
    ).toBeTruthy();
    expect(screen.getByText(/Ciclo de Krebs, Lipídios\./)).toBeTruthy();
  });

  it('AC-4, BR-3: a subject shows its state, "ajustado por você", the "já sei" source and "frágil"', async () => {
    await open();
    const items = screen.getAllByRole('listitem');
    const enzimas = items.find((one) => one.textContent?.includes('Enzimas'));
    expect(enzimas?.textContent).toContain('ajustado por você');
    expect(screen.getByText('já sei, pelo diagnóstico')).toBeTruthy();
    expect(screen.getByText('frágil')).toBeTruthy();
    expect(
      screen.getByText(/exercício certo, sozinho, em 15\/12/),
    ).toBeTruthy();
  });

  it('BR-5: choosing a state by hand sends it and shows the panel the server answered', async () => {
    const adjusted = {
      ...PROGRESS,
      subjects: PROGRESS.subjects.map((one) =>
        one.node === 'lipidios'
          ? { ...one, mastery: 'autonomous' as const, adjusted: true }
          : one,
      ),
    };
    const adjust = vi.fn(() => of(adjusted));
    const { fixture } = await open({ adjust });
    const lipidios = screen
      .getAllByRole('listitem')
      .find(
        (one) =>
          one.textContent?.includes('Lipídios') && one.querySelector('select'),
      );
    if (!lipidios) throw new Error('no Lipídios row');
    const picker = within(lipidios).getByRole('combobox', {
      name: 'Ajustar o estado de Lipídios',
    });
    fireEvent.change(picker, { target: { value: 'autonomous' } });
    await fixture.whenStable();
    // Picking does not save: arrow keys on a select fire "change" at each step.
    expect(adjust).not.toHaveBeenCalled();
    fireEvent.click(
      within(lipidios).getByRole('button', {
        name: 'Salvar estado de Lipídios',
      }),
    );
    await fixture.whenStable();
    expect(adjust).toHaveBeenCalledWith('bioquimica', {
      kind: 'mastery',
      node: 'lipidios',
      mastery: 'autonomous',
    });
    expect(within(lipidios).getByText('ajustado por você')).toBeTruthy();
  });

  it('AC-5, BR-6: a practice outside says the AI does not watch it and takes a record', async () => {
    const recorded = {
      ...PROGRESS,
      goals: PROGRESS.goals.map((one) =>
        one.line === 2
          ? {
              ...one,
              records: [
                {
                  kind: 'external' as const,
                  right: true,
                  support: 'alone' as const,
                  at: '2026-12-10T12:00:00.000Z',
                  note: 'Fiz a dosagem na aula prática.',
                },
              ],
            }
          : one,
      ),
    };
    const adjust = vi.fn(() => of(recorded));
    const { fixture } = await open({ adjust });
    expect(screen.getByText(/A IA não observa essa prática/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Registrar evidência' }),
    );
    await fixture.whenStable();
    fireEvent.input(
      screen.getByLabelText('O que você fez, quando e como foi'),
      { target: { value: 'Fiz a dosagem na aula prática.' } },
    );
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar registro' }));
    await fixture.whenStable();
    expect(adjust).toHaveBeenCalledWith('bioquimica', {
      kind: 'external',
      line: 2,
      note: 'Fiz a dosagem na aula prática.',
    });
    expect(screen.getByText(/Fiz a dosagem na aula prática\./)).toBeTruthy();
    expect(
      screen.queryByLabelText('O que você fez, quando e como foi'),
    ).toBeNull();
  });

  it('AC-2, FR-2: the diagnostic asks question by question, then says what is known and fragile', async () => {
    const diagnose = vi.fn(() => of(QUESTION));
    const answer = vi.fn(() =>
      of({
        ...QUESTION,
        current: null,
        question: null,
        subject: null,
        known: ['Bioenergética'],
        fragile: ['Ciclo de Krebs'],
      }),
    );
    const { fixture } = await open({ diagnose, answer });
    fireEvent.click(
      screen.getByRole('button', { name: 'Fazer o diagnóstico' }),
    );
    await fixture.whenStable();
    expect(screen.getByText(/Pergunta 1 de 10 · Bioenergética/)).toBeTruthy();
    fireEvent.input(screen.getByLabelText('Sua resposta, sem consultar'), {
      target: { value: '2 ATP' },
    });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Responder' }));
    await fixture.whenStable();
    expect(answer).toHaveBeenCalledWith('bioquimica', {
      question: 1,
      answer: '2 ATP',
    });
    expect(screen.getByText('Diagnóstico concluído.')).toBeTruthy();
    expect(paragraph(/Já sei:\s+Bioenergética\./)).toBeTruthy();
    expect(paragraph(/Frágil:\s+Ciclo de Krebs\./)).toBeTruthy();
  });

  it("the panel stays on screen while the page's change reads it again", async () => {
    const { fixture } = await open();
    fixture.componentRef.setInput('revision', { changed: 1 });
    TestBed.tick();
    expect(screen.getByText(/3 de 5 assuntos você já faz/)).toBeTruthy();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(URL).flush({ ...PROGRESS, goals: [] });
    await fixture.whenStable();
    expect(screen.queryByText(/3 de 5 assuntos você já faz/)).toBeNull();
  });

  it('FR-2: without a path the diagnostic says why it cannot start', async () => {
    await open({}, PROGRESS, false);
    expect(
      screen.getByRole('button', { name: 'Fazer o diagnóstico' }),
    ).toHaveProperty('disabled', true);
    expect(screen.getByText(/Monte o percurso antes/)).toBeTruthy();
  });
});
