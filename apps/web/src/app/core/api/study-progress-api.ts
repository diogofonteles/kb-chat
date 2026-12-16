import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  studyDiagnosticSchema,
  studyProgressSchema,
  type StudyDiagnostic,
  type StudyDiagnosticAnswer,
  type StudyProgress,
  type StudyProgressAdjust,
} from '@kb-chat/contracts';
import { map, type Observable } from 'rxjs';
import { studyUrl } from './study-api.js';

/** The progress panel of a collection (KBC-205 FR-3). */
export const progressUrl = (topic: string): string =>
  `${studyUrl(topic)}/progress`;

/** KBC-205's writes: a state by hand, an external record, the diagnostic. */
@Injectable({ providedIn: 'root' })
export class StudyProgressApi {
  private readonly http = inject(HttpClient);

  adjust(
    topic: string,
    change: StudyProgressAdjust,
  ): Observable<StudyProgress> {
    return this.http
      .post(progressUrl(topic), change)
      .pipe(map((body) => studyProgressSchema.parse(body)));
  }

  /** FR-2: the open diagnostic, or a new one. */
  diagnose(topic: string): Observable<StudyDiagnostic> {
    return this.http
      .post(`${studyUrl(topic)}/diagnostic`, {})
      .pipe(map((body) => studyDiagnosticSchema.parse(body)));
  }

  /** The answer to the question the page shows (`question`, 1-based). */
  answer(
    topic: string,
    sent: StudyDiagnosticAnswer,
  ): Observable<StudyDiagnostic> {
    return this.http
      .post(`${studyUrl(topic)}/diagnostic/answers`, sent)
      .pipe(map((body) => studyDiagnosticSchema.parse(body)));
  }
}
