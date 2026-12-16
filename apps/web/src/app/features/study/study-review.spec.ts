import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type {
  StudyReview as Review,
  StudyReviewCard,
} from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { of, throwError } from 'rxjs';
import { StudyReviewApi } from '@core/api/study-review-api.js';
import { StudyReview } from './study-review.js';

const URL = '/api/v1/topics/bioquimica/study/review';

const card = (over: Partial<StudyReviewCard> = {}): StudyReviewCard => ({
  id: 1,
  node: 'glicolise',
  subject: 'Glicólise',
  kind: 'short',
  origin: 'lesson',
  front: 'Qual o saldo da glicólise? [1@p.12]',
  back: '2 ATP [1@p.12]',
  source: {
    id: 'raw/articles/apostila.md',
    title: 'Apostila',
    pages: { kind: 'page', from: 12, to: 12 },
  },
  due: '2026-12-15T12:00:00.000Z',
  suspended: false,
  reps: 0,
  ...over,
});

async function open(
  answer: Review | 500,
  api: Partial<Record<keyof StudyReviewApi, unknown>> = {},
) {
  const rendered = await render(StudyReview, {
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
  const request = http.expectOne(URL);
  if (answer === 500)
    request.flush('', { status: 500, statusText: 'Server Error' });
  else request.flush(answer);
  await rendered.fixture.whenStable();
  return rendered;
}

describe('StudyReview (KBC-203)', () => {
  it('FR-2, BR-3: shows the front, the answer on asking, then grades it with no AI', async () => {
    const grade = vi.fn(() => of(card({ reps: 1 })));
    const check = vi.fn();
    const { fixture } = await open(
      {
        cards: [card(), card({ id: 2, front: 'Outra?' })],
        minutes: 1,
        examDate: null,
      },
      { grade, check },
    );
    expect(screen.getByText('Faltam 2 cartões')).toBeTruthy();
    expect(screen.getByText('Qual o saldo da glicólise?')).toBeTruthy();
    expect(screen.queryByText('[1@p.12]', { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar resposta' }));
    await fixture.whenStable();
    expect(screen.getByText('2 ATP')).toBeTruthy();
    expect(document.activeElement?.id).toBe('review-back');
    fireEvent.click(screen.getByRole('button', { name: 'Bom' }));
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('review-front');
    expect(grade).toHaveBeenCalledWith('bioquimica', 1, 'good');
    expect(check).not.toHaveBeenCalled();
    expect(screen.getByText('Outra?')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('Faltam 1');
  });

  it('BR-4: "Ver fonte" opens the source at its page', async () => {
    const { fixture } = await open({
      cards: [card()],
      minutes: 1,
      examDate: null,
    });
    const opened = vi.fn();
    fixture.componentInstance.opened.subscribe(opened);
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar resposta' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: /Ver fonte/ }));
    expect(opened).toHaveBeenCalledWith(card().source);
    expect(screen.getByText('Apostila, p. 12')).toBeTruthy();
  });

  it('BR-3: an open card is read by the tutor, who suggests the grade', async () => {
    const check = vi.fn(() =>
      of({ score: 0.8, comment: 'Quase lá.', suggested: 'good' }),
    );
    const { fixture } = await open(
      { cards: [card({ kind: 'open' })], minutes: 1, examDate: null },
      { check },
    );
    const box = screen.getByLabelText('Sua resposta');
    fireEvent.input(box, { target: { value: 'dois' } });
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Corrigir' }));
    await fixture.whenStable();
    expect(check).toHaveBeenCalledWith('bioquimica', 1, 'dois');
    expect(screen.getByText('Quase lá.')).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: /Bom/ })
        .classList.contains('suggested'),
    ).toBe(true);
    expect(screen.getByRole('status').textContent).toContain('sugestão Bom');
  });

  it('a failed grade says so and keeps the card', async () => {
    const grade = vi.fn(() => throwError(() => new Error('offline')));
    const { fixture } = await open(
      { cards: [card()], minutes: 1, examDate: null },
      { grade },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar resposta' }));
    await fixture.whenStable();
    fireEvent.click(screen.getByRole('button', { name: 'Fácil' }));
    await fixture.whenStable();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Qual o saldo da glicólise?')).toBeTruthy();
  });

  it('an empty queue says nothing is due; a failed load offers to retry', async () => {
    await open({ cards: [], minutes: 0, examDate: null });
    expect(screen.getByText('Nada para revisar agora')).toBeTruthy();
  });

  it('a failed load offers to retry', async () => {
    await open(500);
    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
  });
});
