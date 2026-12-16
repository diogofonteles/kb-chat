import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { StudyCourseApi, coursePlanUrl } from './study-course-api.js';

const BASE = '/api/v1/study/course';

function setup() {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  return {
    api: TestBed.inject(StudyCourseApi),
    http: TestBed.inject(HttpTestingController),
  };
}

describe('StudyCourseApi (KBC-207)', () => {
  it('asks for the plan across goals with the time and device', () => {
    expect(coursePlanUrl(30, 'phone')).toBe(
      `${BASE}/plan?device=phone&minutes=30`,
    );
    expect(coursePlanUrl(null, 'desktop')).toBe(`${BASE}/plan?device=desktop`);
  });

  it('sends the PDF as a PDF, then the semester for the AI step, then the grid', () => {
    const { api, http } = setup();
    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    let pages = 0;
    api.read(pdf).subscribe((reading) => (pages = reading.pages));
    const read = http.expectOne(`${BASE}/readings`);
    expect(read.request.headers.get('content-type')).toBe('application/pdf');
    expect(read.request.body).toBe(pdf);
    read.flush({ id: 'r-1', pages: 2, estimateUsd: 0 });
    expect(pages).toBe(2);
    api.propose('r-1', 4).subscribe();
    const proposed = http.expectOne(`${BASE}/readings/r-1/disciplines`);
    expect(proposed.request.body).toEqual({ semester: 4 });
    proposed.flush({ disciplines: [] });
    const course = { name: '', semester: 1, disciplines: [], blocks: [] };
    api.save(course).subscribe();
    const saved = http.expectOne(BASE);
    expect(saved.request.method).toBe('PUT');
    expect(saved.request.body).toEqual(course);
    saved.flush({ course: null, topics: [] });
  });
});
