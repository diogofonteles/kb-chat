import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  studyTutorThreadSchema,
  type StudyTutorAsk,
  type StudyTutorThread,
} from '@kb-chat/contracts';
import { map, type Observable } from 'rxjs';
import { studyUrl } from './study-api.js';

/** A subject's tutor conversation (KBC-204 FR-1). */
export const tutorUrl = (topic: string, node: string): string =>
  `${studyUrl(topic)}/tutor/${encodeURIComponent(node)}`;

/** The tutor's writes (KBC-204): a message in the mode chosen, "Já sei isso". */
@Injectable({ providedIn: 'root' })
export class StudyTutorApi {
  private readonly http = inject(HttpClient);

  ask(
    topic: string,
    node: string,
    ask: StudyTutorAsk,
  ): Observable<StudyTutorThread> {
    return this.http
      .post(tutorUrl(topic, node), ask)
      .pipe(map((body) => studyTutorThreadSchema.parse(body)));
  }

  /** BR-4: one to three questions that prove the subject known. */
  know(topic: string, node: string): Observable<StudyTutorThread> {
    return this.http
      .post(`${tutorUrl(topic, node)}/know`, {})
      .pipe(map((body) => studyTutorThreadSchema.parse(body)));
  }
}
