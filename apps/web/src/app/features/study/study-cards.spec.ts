import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StudyReviewCard } from '@kb-chat/contracts';
import { fireEvent, render, screen, within } from '@testing-library/angular';
import { of } from 'rxjs';
import { StudyReviewApi } from '@core/api/study-review-api.js';
import { StudyCards } from './study-cards.js';

const URL = '/api/v1/topics/bioquimica/study/cards';

const card = (over: Partial<StudyReviewCard> = {}): StudyReviewCard => ({
  id: 1,
  node: 'glicolise',
  subject: 'Glicólise',
  kind: 'short',
  origin: 'lesson',
  front: 'Qual o saldo?',
  back: '2 ATP',
  source: null,
  due: '2026-12-15T12:00:00.000Z',
  suspended: false,
  reps: 0,
  ...over,
});

async function open(
  cards: StudyReviewCard[],
  api: Partial<Record<keyof StudyReviewApi, unknown>> = {},
) {
  const rendered = await render(StudyCards, {
    inputs: { topic: 'bioquimica' },
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: StudyReviewApi, useValue: api },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  http.expectOne(URL).flush({ cards });
  await rendered.fixture.whenStable();
  /** A write reads the list again: answer it with what the list holds now. */
  const settle = async (now: StudyReviewCard[] = cards) => {
    TestBed.tick();
    for (const request of http.match(URL)) request.flush({ cards: now });
    await rendered.fixture.whenStable();
  };
  return { ...rendered, http, settle };
}

describe('StudyCards (KBC-203 FR-3)', () => {
  it('AC-5: "Apagar" asks once, then deletes for good and reads the list again', async () => {
    const remove = vi.fn(() => of(undefined));
    const { fixture, settle } = await open([card()], { remove });
    const changed = vi.fn();
    fixture.componentInstance.changed.subscribe(changed);
    fireEvent.click(screen.getByRole('button', { name: 'Apagar' }));
    await fixture.whenStable();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apagar de vez' }));
    expect(remove).toHaveBeenCalledWith('bioquimica', 1);
    expect(changed).toHaveBeenCalled();
    await settle([]);
    expect(screen.getByText(/Ainda não há cartões/)).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Cartão apagado.');
  });

  it('edits a card and suspends another', async () => {
    const patch = vi.fn(() => of(card()));
    const { fixture, settle } = await open(
      [card(), card({ id: 2, front: 'Outra?', suspended: true })],
      { patch },
    );
    const first = screen.getAllByRole('listitem')[0];
    if (!first) throw new Error('expected a card');
    fireEvent.click(within(first).getByRole('button', { name: 'Editar' }));
    await fixture.whenStable();
    fireEvent.input(screen.getByLabelText('Resposta'), {
      target: { value: 'Dois ATP' },
    });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(patch).toHaveBeenCalledWith('bioquimica', 1, {
      front: 'Qual o saldo?',
      back: 'Dois ATP',
    });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Voltar à revisão' }));
    expect(patch).toHaveBeenLastCalledWith('bioquimica', 2, {
      suspended: false,
    });
  });

  it('creates a card of the person’s own', async () => {
    const create = vi.fn(() => of(card({ origin: 'own' })));
    const { fixture } = await open([], { create });
    fireEvent.click(screen.getByRole('button', { name: 'Novo cartão' }));
    await fixture.whenStable();
    const submit = screen.getByRole('button', { name: 'Criar cartão' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Tipo'), {
      target: { value: 'cloze' },
    });
    fireEvent.input(screen.getByLabelText('Pergunta'), {
      target: { value: 'A glicose vira ___' },
    });
    fireEvent.input(screen.getByLabelText('Resposta'), {
      target: { value: 'piruvato' },
    });
    await fixture.whenStable();
    fireEvent.click(submit);
    expect(create).toHaveBeenCalledWith('bioquimica', {
      kind: 'cloze',
      front: 'A glicose vira ___',
      back: 'piruvato',
    });
  });
});
