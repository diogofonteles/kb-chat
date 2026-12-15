import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  researchEventSchema,
  studyCloseSchema,
  studyDraftSchema,
  studyStateSchema,
  type ResearchEvent,
  type StudyAnswers,
  type StudyClose,
  type StudyGoalInput,
  type StudyState,
} from '@kb-chat/contracts';
import { map, type Observable } from 'rxjs';
import { parseEvents } from './research-api.js';

/** Study mode's address for a collection (KBC-200). */
export const studyUrl = (topic: string): string =>
  `/api/v1/topics/${encodeURIComponent(topic)}/study`;

export const lessonUrl = (topic: string, node: string): string =>
  `${studyUrl(topic)}/lessons/${encodeURIComponent(node)}`;

/** The page of study mode for a collection. */
export const studyPagePath = (topic: string): string =>
  `/acervos/${encodeURIComponent(topic)}/estudar`;

/** Study mode's writes and the lesson's stream (KBC-200, ADR 0043). */
@Injectable({ providedIn: 'root' })
export class StudyApi {
  private readonly http = inject(HttpClient);

  /** A goal card drafted by the person's AI from the purpose answers (FR-2). */
  draft(topic: string, answers: StudyAnswers): Observable<string[]> {
    return this.http
      .post(`${studyUrl(topic)}/goal/draft`, { answers })
      .pipe(map((body) => studyDraftSchema.parse(body).card));
  }

  saveGoal(topic: string, goal: StudyGoalInput): Observable<StudyState> {
    return this.http
      .put(`${studyUrl(topic)}/goal`, goal)
      .pipe(map((body) => studyStateSchema.parse(body)));
  }

  /** A master hides study mode from the collection, or shows it again (D2). */
  setHidden(topic: string, hidden: boolean): Observable<void> {
    return this.http
      .put(`${studyUrl(topic)}/hidden`, { hidden })
      .pipe(map(() => undefined));
  }

  /** The lesson as the person's AI writes it, event by event (NFR-1). */
  generate(topic: string, node: string): Observable<ResearchEvent> {
    const events = this.http.post(
      lessonUrl(topic, node),
      {},
      { observe: 'events', reportProgress: true, responseType: 'text' },
    );
    return parseEvents(events, researchEventSchema);
  }

  close(topic: string, node: string, summary: string): Observable<StudyClose> {
    return this.http
      .post(`${lessonUrl(topic, node)}/close`, { summary })
      .pipe(map((body) => studyCloseSchema.parse(body)));
  }
}
