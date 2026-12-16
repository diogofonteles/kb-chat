import { HttpErrorResponse } from '@angular/common/http';
import { provideZonelessChangeDetection } from '@angular/core';
import type { ResearchEvent, StudyPath } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { Subject, of, throwError } from 'rxjs';
import { StudyApi } from '@core/api/study-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { SettingsStore } from '@features/settings/settings-store.js';
import { StudyPathPanel } from './study-path.js';

const PATH: StudyPath = {
  origin: 'map',
  generatedAt: '2026-12-15T00:00:00.000Z',
  changes: null,
  items: [
    {
      node: 'enzimas',
      name: 'Enzimas',
      depth: 'essential',
      requires: [],
      goals: [1],
      known: false,
      studied: true,
      unlocked: true,
    },
    {
      node: 'glicolise',
      name: 'Glicólise',
      depth: 'deep',
      requires: ['enzimas', 'bioenergetica'],
      goals: [2],
      known: false,
      studied: false,
      unlocked: false,
    },
    {
      node: 'bioenergetica',
      name: 'Bioenergética',
      depth: 'optional',
      requires: [],
      goals: [],
      known: false,
      studied: false,
      unlocked: true,
    },
  ],
};

async function open(
  path: StudyPath | null,
  api: Partial<Record<keyof StudyApi, unknown>> = {},
) {
  const changed = vi.fn();
  const rendered = await render(StudyPathPanel, {
    inputs: { topic: 'bioquimica', path },
    on: { changed },
    providers: [
      provideZonelessChangeDetection(),
      { provide: StudyApi, useValue: api },
      {
        provide: SettingsStore,
        useValue: {
          aiStatus: {
            hasValue: () => true,
            value: () => ({ source: 'own', free: true }),
          },
        },
      },
      {
        provide: SpendStore,
        useValue: { configured: () => true, label: () => '', refresh: vi.fn() },
      },
    ],
  });
  await rendered.fixture.whenStable();
  return { ...rendered, changed };
}

describe('StudyPathPanel (KBC-201)', () => {
  it('with no path, says who pays and builds one with the person’s AI', async () => {
    const events = new Subject<ResearchEvent>();
    const buildPath = vi.fn(() => events);
    const { fixture, changed } = await open(null, { buildPath });
    expect(screen.getByText('Usa a sua IA, num modelo gratuito.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Montar percurso' }));
    expect(buildPath).toHaveBeenCalledWith('bioquimica');
    await fixture.whenStable();
    expect(screen.getByText('Montando o percurso com a sua IA…')).toBeTruthy();
    events.complete();
    expect(changed).toHaveBeenCalled();
  });

  it('I5: "Gerar de novo" says who pays before spending the AI again', async () => {
    await open(PATH);
    expect(screen.getByText('Usa a sua IA, num modelo gratuito.')).toBeTruthy();
    expect(
      screen.getByRole('button', {
        name: 'Gerar de novo (suas mudanças ficam)',
      }),
    ).toBeTruthy();
  });

  it('M3: after removing a subject, focus goes back to the heading', async () => {
    const editPath = vi.fn(() => of(PATH));
    const { fixture } = await open(PATH, { editPath });
    fireEvent.click(screen.getByRole('button', { name: 'Mudar Enzimas' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Remover' }));
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('path-title');
  });

  it('an answer with no subject says so, and nothing changes', async () => {
    const buildPath = () =>
      of<ResearchEvent>({ type: 'error', code: 'STUDY_PATH_EMPTY' });
    const { fixture } = await open(null, { buildPath });
    fireEvent.click(screen.getByRole('button', { name: 'Montar percurso' }));
    await fixture.whenStable();
    expect(
      screen.getByText('A IA não devolveu nenhum assunto. Tente de novo.'),
    ).toBeTruthy();
  });

  it('AC-2, AC-3, AC-4: shows the origin, each depth, the needs and what is locked', async () => {
    await open(PATH);
    expect(screen.getByText('Baseado no mapa do acervo')).toBeTruthy();
    expect(screen.getByText('aprofundamento')).toBeTruthy();
    expect(screen.getByText('opcional')).toBeTruthy();
    expect(screen.getByText('Enzimas, Bioenergética')).toBeTruthy();
    expect(screen.getByText('bloqueado')).toBeTruthy();
    expect(screen.getByText('estudado')).toBeTruthy();
  });

  it('FR-3: "Já sei", a depth and a merge are edits of the person', async () => {
    const editPath = vi.fn(() => of(PATH));
    const { fixture, changed } = await open(PATH, { editPath });
    fireEvent.click(screen.getByRole('button', { name: 'Mudar Glicólise' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Já sei' }));
    expect(editPath).toHaveBeenLastCalledWith('bioquimica', {
      kind: 'known',
      node: 'glicolise',
      value: true,
    });
    fireEvent.change(screen.getByLabelText('Profundidade'), {
      target: { value: 'essential' },
    });
    expect(editPath).toHaveBeenLastCalledWith('bioquimica', {
      kind: 'depth',
      node: 'glicolise',
      depth: 'essential',
    });
    // It needs Enzimas, just above it: it may not go up past it (B3).
    expect(
      (screen.getByRole('button', { name: 'Subir' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Descer' }));
    expect(editPath).toHaveBeenLastCalledWith('bioquimica', {
      kind: 'move',
      node: 'glicolise',
      to: 2,
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enzimas' }));
    expect(editPath).toHaveBeenLastCalledWith('bioquimica', {
      kind: 'requires',
      node: 'glicolise',
      requires: ['bioenergetica'],
    });
    expect(changed).toHaveBeenCalled();
  });

  it('AC-5: a cycle is refused with its explanation', async () => {
    const explanation =
      'Glicólise já precisa de Enzimas: Enzimas não pode precisar de Glicólise.';
    const editPath = () =>
      throwError(
        () =>
          new HttpErrorResponse({
            status: 422,
            error: {
              error: {
                code: 'STUDY_PATH_CYCLE',
                message: explanation,
                details: { explanation },
              },
            },
          }),
      );
    const { fixture } = await open(PATH, { editPath });
    fireEvent.click(screen.getByRole('button', { name: 'Mudar Enzimas' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Glicólise' }));
    await fixture.whenStable();
    expect(screen.getByRole('alert').textContent).toContain(explanation);
    // The refused need is not left ticked.
    expect(
      (screen.getByRole('checkbox', { name: 'Glicólise' }) as HTMLInputElement)
        .checked,
    ).toBe(false);
  });

  it('AC-7: the collection’s changes wait for the person: accept or ignore', async () => {
    const settlePath = vi.fn(() => of(PATH));
    await open(
      {
        ...PATH,
        changes: {
          newDocs: 2,
          suggestions: [{ node: 'lipidios', name: 'Lipídios' }],
        },
      },
      { settlePath },
    );
    expect(
      screen.getByText('O acervo mudou desde que o percurso foi montado'),
    ).toBeTruthy();
    expect(screen.getByText(/Lipídios/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aceitar' }));
    expect(settlePath).toHaveBeenCalledWith('bioquimica', 'accept');
  });
});
