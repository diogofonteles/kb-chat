import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { ResearchEvent } from '@kb-chat/contracts';
import { ApplicationRef, signal } from '@angular/core';
import { SessionStore } from '@core/auth/session-store.js';
import {
  StudyApi,
  StudyHidden,
  lessonUrl,
  studyPagePath,
  studyUrl,
} from './study-api.js';

const BASE = '/api/v1/topics/bio%2Faulas/study';
const ANSWERS = { purpose: 'prova', deadline: '', start: '', materials: '' };
const CARD = ['Vou conseguir a', 'Vou conseguir b', 'Vou conseguir c'];

function setup() {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return {
    api: TestBed.inject(StudyApi),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('StudyApi (KBC-200)', () => {
  it('encodes the collection and the subject in its addresses', () => {
    expect(studyUrl('bio/aulas')).toBe(BASE);
    expect(lessonUrl('bio/aulas', 'ciclo de krebs')).toBe(
      `${BASE}/lessons/ciclo%20de%20krebs`,
    );
    expect(studyPagePath('bio/aulas')).toBe('/acervos/bio%2Faulas/estudar');
  });

  it('drafts a card and saves a goal', () => {
    const { api, http } = setup();
    let card: string[] = [];
    api.draft('bio/aulas', ANSWERS).subscribe((one) => (card = one));
    const draft = http.expectOne(`${BASE}/goal/draft`);
    expect(draft.request.body).toEqual({ answers: ANSWERS });
    draft.flush({ card: CARD });
    expect(card).toEqual(CARD);

    let subjects = -1;
    api
      .saveGoal('bio/aulas', { answers: ANSWERS, card: CARD })
      .subscribe((state) => (subjects = state.subjects.length));
    const save = http.expectOne(`${BASE}/goal`);
    expect(save.request.method).toBe('PUT');
    save.flush({
      goal: { answers: ANSWERS, card: CARD, createdAt: 'a', updatedAt: 'b' },
      subjects: [],
      next: null,
      resume: null,
      mapMissing: true,
    });
    expect(subjects).toBe(0);
    http.verify();
  });

  it('streams a lesson and closes it with the summary', () => {
    const { api, http } = setup();
    const events: ResearchEvent[] = [];
    api.generate('bio/aulas', 'glicolise').subscribe((e) => events.push(e));
    http
      .expectOne(`${BASE}/lessons/glicolise`)
      .flush(
        `data: ${JSON.stringify({ type: 'token', text: 'Oi', segment: 0 })}\n\n`,
      );
    expect(events).toEqual([{ type: 'token', text: 'Oi', segment: 0 }]);

    let next = '';
    api
      .close('bio/aulas', 'glicolise', 'Resumo.')
      .subscribe((done) => (next = done.nextStep));
    const close = http.expectOne(`${BASE}/lessons/glicolise/close`);
    expect(close.request.body).toEqual({ summary: 'Resumo.' });
    close.flush({ comment: 'Bom.', nextStep: 'Estudar Lipídios' });
    expect(next).toBe('Estudar Lipídios');

    let hidden = false;
    api.setHidden('bio/aulas', true).subscribe(() => (hidden = true));
    const hide = http.expectOne(`${BASE}/hidden`);
    expect(hide.request.body).toEqual({ hidden: true });
    hide.flush(null, { status: 204, statusText: 'No Content' });
    expect(hidden).toBe(true);
    http.verify();
  });
});

describe('StudyHidden (KBC-200 D2)', () => {
  const hiddenFor = async (role: string) => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: SessionStore,
          useValue: { me: signal({ role }), can: () => true },
        },
      ],
    });
    const hidden = TestBed.inject(StudyHidden);
    TestBed.tick();
    TestBed.inject(HttpTestingController)
      .expectOne('/api/v1/study/hidden')
      .flush({ topics: ['bio'] });
    await TestBed.inject(ApplicationRef).whenStable();
    return hidden;
  };

  it('a member is not offered study mode where a master hid it', async () => {
    const hidden = await hiddenFor('member');
    expect(hidden.offered('bio')).toBe(false);
    expect(hidden.offered('outro')).toBe(true);
  });

  it('a master still is, to show it again', async () => {
    expect((await hiddenFor('master')).offered('bio')).toBe(true);
  });
});
