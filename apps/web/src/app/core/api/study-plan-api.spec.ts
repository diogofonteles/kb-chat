import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { StudyPlanApi, planUrl } from './study-plan-api.js';

const BASE = '/api/v1/topics/bio%2Faulas/study';

function setup() {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return {
    api: TestBed.inject(StudyPlanApi),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('StudyPlanApi (KBC-206)', () => {
  it('asks for the plan with the time and device; "livre" sends no time', () => {
    expect(planUrl('bio/aulas', 10, 'phone')).toBe(
      `${BASE}/plan?device=phone&minutes=10`,
    );
    expect(planUrl('bio/aulas', null, 'desktop')).toBe(
      `${BASE}/plan?device=desktop`,
    );
  });

  it('saves the week and sends a timing', () => {
    const { api, http } = setup();
    const week = {
      blocks: [{ days: [1], minutes: 30, device: 'phone' as const }],
      weights: {},
    };
    api.saveAvailability('bio/aulas', week).subscribe();
    const saved = http.expectOne(`${BASE}/availability`);
    expect(saved.request.method).toBe('PUT');
    expect(saved.request.body).toEqual(week);
    saved.flush(null, { status: 204, statusText: 'No Content' });
    api.timing('bio/aulas', { kind: 'lesson', minutes: 12.5 }).subscribe();
    const timed = http.expectOne(`${BASE}/timings`);
    expect(timed.request.body).toEqual({ kind: 'lesson', minutes: 12.5 });
    timed.flush(null, { status: 204, statusText: 'No Content' });
  });
});
