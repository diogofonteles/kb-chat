import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { StudyDiagnostic, StudyProgress } from '@kb-chat/contracts';
import { StudyProgressApi, progressUrl } from './study-progress-api.js';

const BASE = '/api/v1/topics/bio%2Faulas/study';
const PROGRESS: StudyProgress = { goals: [], subjects: [], diagnostic: null };
const DIAGNOSTIC: StudyDiagnostic = {
  total: 10,
  current: 1,
  question: 'O que é ATP?',
  subject: 'Bioenergética',
  known: [],
  fragile: [],
};

function setup() {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return {
    api: TestBed.inject(StudyProgressApi),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('StudyProgressApi (KBC-205)', () => {
  it('names the panel', () => {
    expect(progressUrl('bio/aulas')).toBe(`${BASE}/progress`);
  });

  it('sends a state set by hand and reads the panel back', () => {
    const { api, http } = setup();
    let got: StudyProgress | undefined;
    api
      .adjust('bio/aulas', {
        kind: 'mastery',
        node: 'glicolise',
        mastery: 'autonomous',
      })
      .subscribe((one) => (got = one));
    const request = http.expectOne(`${BASE}/progress`);
    expect(request.request.method).toBe('POST');
    request.flush(PROGRESS);
    expect(got).toEqual(PROGRESS);
  });

  it('opens the diagnostic and sends an answer', () => {
    const { api, http } = setup();
    const got: StudyDiagnostic[] = [];
    api.diagnose('bio/aulas').subscribe((one) => got.push(one));
    http.expectOne(`${BASE}/diagnostic`).flush(DIAGNOSTIC);
    api
      .answer('bio/aulas', { question: 1, answer: '2 ATP' })
      .subscribe((one) => got.push(one));
    const answered = http.expectOne(`${BASE}/diagnostic/answers`);
    expect(answered.request.body).toEqual({ question: 1, answer: '2 ATP' });
    answered.flush({ ...DIAGNOSTIC, current: 2 });
    expect(got.map((one) => one.current)).toEqual([1, 2]);
  });
});
