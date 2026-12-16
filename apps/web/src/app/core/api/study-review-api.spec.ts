import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { StudyReviewCard } from '@kb-chat/contracts';
import { StudyReviewApi, cardsUrl, reviewUrl } from './study-review-api.js';

const BASE = '/api/v1/topics/bio%2Faulas/study';
const CARD: StudyReviewCard = {
  id: 7,
  node: null,
  subject: '',
  kind: 'short',
  origin: 'own',
  front: 'F',
  back: 'B',
  source: null,
  due: '2026-12-15T12:00:00.000Z',
  suspended: false,
  reps: 0,
};

function setup() {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return {
    api: TestBed.inject(StudyReviewApi),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('StudyReviewApi (KBC-203)', () => {
  it('names the queue and the cards', () => {
    expect(reviewUrl('bio/aulas')).toBe(`${BASE}/review`);
    expect(cardsUrl('bio/aulas')).toBe(`${BASE}/cards`);
  });

  it('grades, checks, creates, patches and deletes a card', () => {
    const { api, http } = setup();
    const seen: unknown[] = [];
    api.grade('bio/aulas', 7, 'good').subscribe((one) => seen.push(one));
    const grade = http.expectOne(`${BASE}/cards/7/review`);
    expect(grade.request.body).toEqual({ grade: 'good' });
    grade.flush(CARD);

    api.check('bio/aulas', 7, 'dois').subscribe((one) => seen.push(one));
    const check = http.expectOne(`${BASE}/cards/7/check`);
    expect(check.request.body).toEqual({ answer: 'dois' });
    check.flush({ score: 1, comment: 'Isso.', suggested: 'easy' });

    api
      .create('bio/aulas', { kind: 'short', front: 'F', back: 'B' })
      .subscribe((one) => seen.push(one));
    const create = http.expectOne(`${BASE}/cards`);
    expect(create.request.method).toBe('POST');
    create.flush(CARD);

    api
      .patch('bio/aulas', 7, { suspended: true })
      .subscribe((one) => seen.push(one));
    const patch = http.expectOne(`${BASE}/cards/7`);
    expect(patch.request.method).toBe('PATCH');
    patch.flush({ ...CARD, suspended: true });

    api.remove('bio/aulas', 7).subscribe(() => seen.push('gone'));
    const remove = http.expectOne(`${BASE}/cards/7`);
    expect(remove.request.method).toBe('DELETE');
    remove.flush(null, { status: 204, statusText: 'No Content' });

    expect(seen).toHaveLength(5);
    expect(seen[1]).toEqual({ score: 1, comment: 'Isso.', suggested: 'easy' });
    expect(seen[4]).toBe('gone');
    http.verify();
  });
});
