import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  researchEventSchema,
  studyCloseSchema,
  studyDraftSchema,
  studyPathSchema,
  studyStateSchema,
  type ResearchEvent,
  type StudyAnswers,
  type StudyClose,
  type StudyGoalInput,
  type StudyPath,
  type StudyPathEdit,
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

  /** "Montar percurso" (KBC-201 FR-1): the person's AI makes the path, streamed. */
  buildPath(topic: string): Observable<ResearchEvent> {
    const events = this.http.post(
      `${studyUrl(topic)}/path`,
      {},
      { observe: 'events', reportProgress: true, responseType: 'text' },
    );
    return parseEvents(events, researchEventSchema);
  }

  /** An edit of the path (FR-3); a cycle is refused with its explanation (BR-4). */
  editPath(topic: string, edit: StudyPathEdit): Observable<StudyPath> {
    return this.http
      .post(`${studyUrl(topic)}/path/edits`, { edit })
      .pipe(map((body) => studyPathSchema.parse(body)));
  }

  /** The collection's changes taken into the path, or set aside (FR-5). */
  settlePath(
    topic: string,
    action: 'accept' | 'ignore',
  ): Observable<StudyPath> {
    return this.http
      .post(`${studyUrl(topic)}/path/changes`, { action })
      .pipe(map((body) => studyPathSchema.parse(body)));
  }

  close(topic: string, node: string, summary: string): Observable<StudyClose> {
    return this.http
      .post(`${lessonUrl(topic, node)}/close`, { summary })
      .pipe(map((body) => studyCloseSchema.parse(body)));
  }
}
