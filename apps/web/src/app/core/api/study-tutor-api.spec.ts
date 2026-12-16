import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import type { StudyTutorThread } from '@kb-chat/contracts';
import { StudyTutorApi, tutorUrl } from './study-tutor-api.js';

const URL = '/api/v1/topics/bio%2Faulas/study/tutor/glicolise';
const THREAD: StudyTutorThread = {
  node: 'glicolise',
  name: 'Glicólise',
  messages: [],
  hints: 0,
  detour: null,
  check: null,
  mastered: false,
};

function setup() {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return {
    api: TestBed.inject(StudyTutorApi),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('StudyTutorApi (KBC-204)', () => {
  it('names a subject’s conversation', () => {
    expect(tutorUrl('bio/aulas', 'glicolise')).toBe(URL);
  });

  it('sends a message in the mode chosen and reads the conversation back', () => {
    const { api, http } = setup();
    let got: StudyTutorThread | undefined;
    api
      .ask('bio/aulas', 'glicolise', {
        text: 'oi',
        mode: 'research',
        solution: false,
      })
      .subscribe((thread) => (got = thread));
    const req = http.expectOne(URL);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      text: 'oi',
      mode: 'research',
      solution: false,
    });
    req.flush(THREAD);
    expect(got).toEqual(THREAD);
  });

  it('"Já sei isso" opens the check', () => {
    const { api, http } = setup();
    let got: StudyTutorThread | undefined;
    api.know('bio/aulas', 'glicolise').subscribe((thread) => (got = thread));
    const req = http.expectOne(`${URL}/know`);
    expect(req.request.method).toBe('POST');
    req.flush({ ...THREAD, check: { total: 3, current: 1 } });
    expect(got?.check).toEqual({ total: 3, current: 1 });
  });
});
