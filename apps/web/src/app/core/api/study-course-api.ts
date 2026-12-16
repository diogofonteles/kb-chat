import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  studyCourseProposalSchema,
  studyCourseReadingSchema,
  studyCourseSchema,
  type StudyCourse,
  type StudyCourseInput,
  type StudyCourseProposal,
  type StudyCourseReading,
  type StudyDevice,
} from '@kb-chat/contracts';
import { map, type Observable } from 'rxjs';

/** The person's course grid (KBC-207), outside every collection. */
export const COURSE_URL = '/api/v1/study/course';

/** The plan across goals for the time chosen now; `minutes` null is "livre". */
export const coursePlanUrl = (
  minutes: number | null,
  device: StudyDevice,
): string => {
  const query = new URLSearchParams({ device });
  if (minutes !== null) query.set('minutes', String(minutes));
  return `${COURSE_URL}/plan?${query.toString()}`;
};

/** KBC-207's writes: the grid, and reading a curriculum PDF in two steps (cost first). */
@Injectable({ providedIn: 'root' })
export class StudyCourseApi {
  private readonly http = inject(HttpClient);

  save(course: StudyCourseInput): Observable<StudyCourse> {
    return this.http
      .put(COURSE_URL, course)
      .pipe(map((body) => studyCourseSchema.parse(body)));
  }

  /** The PDF's text stays on the server; the answer says what reading it costs. */
  read(pdf: Blob): Observable<StudyCourseReading> {
    return this.http
      .post(`${COURSE_URL}/readings`, pdf, {
        headers: { 'content-type': 'application/pdf' },
      })
      .pipe(map((body) => studyCourseReadingSchema.parse(body)));
  }

  propose(id: string, semester: number): Observable<StudyCourseProposal> {
    return this.http
      .post(`${COURSE_URL}/readings/${encodeURIComponent(id)}/disciplines`, {
        semester,
      })
      .pipe(map((body) => studyCourseProposalSchema.parse(body)));
  }
}
