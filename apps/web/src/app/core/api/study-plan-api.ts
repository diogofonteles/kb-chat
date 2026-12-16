import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type {
  StudyAvailability,
  StudyDevice,
  StudyTiming,
} from '@kb-chat/contracts';
import type { Observable } from 'rxjs';
import { studyUrl } from './study-api.js';

/** The plan for the time chosen now (KBC-206 FR-2); `minutes` null is "livre". */
export const planUrl = (
  topic: string,
  minutes: number | null,
  device: StudyDevice,
): string => {
  const query = new URLSearchParams({ device });
  if (minutes !== null) query.set('minutes', String(minutes));
  return `${studyUrl(topic)}/plan?${query.toString()}`;
};

/** KBC-206's writes: the week's availability (FR-1) and a measured activity (FR-4). */
@Injectable({ providedIn: 'root' })
export class StudyPlanApi {
  private readonly http = inject(HttpClient);

  saveAvailability(
    topic: string,
    availability: StudyAvailability,
  ): Observable<unknown> {
    return this.http.put(`${studyUrl(topic)}/availability`, availability);
  }

  timing(topic: string, timing: StudyTiming): Observable<unknown> {
    return this.http.post(`${studyUrl(topic)}/timings`, timing);
  }
}
