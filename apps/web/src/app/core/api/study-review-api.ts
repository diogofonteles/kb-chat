import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  studyCardCheckSchema,
  studyReviewCardSchema,
  studySyncSchema,
  type StudyCardCheck,
  type StudyCardInput,
  type StudyCardPatch,
  type StudyGrade,
  type StudyOfflineAnswer,
  type StudyReviewCard,
  type StudySync,
} from '@kb-chat/contracts';
import { map, type Observable } from 'rxjs';
import { studyUrl } from './study-api.js';

/** Today's queue of a collection (KBC-203 FR-2). */
export const reviewUrl = (topic: string): string => `${studyUrl(topic)}/review`;

/** Every review card of a collection (FR-3). */
export const cardsUrl = (topic: string): string => `${studyUrl(topic)}/cards`;

const cardUrl = (topic: string, id: number): string =>
  `${cardsUrl(topic)}/${id}`;

/** Spaced review's writes (KBC-203): grades, the tutor's reading and the cards. */
@Injectable({ providedIn: 'root' })
export class StudyReviewApi {
  private readonly http = inject(HttpClient);

  /** A grade: FSRS sets the next day; no AI (NFR-1). */
  grade(
    topic: string,
    id: number,
    grade: StudyGrade,
  ): Observable<StudyReviewCard> {
    return this.http
      .post(`${cardUrl(topic, id)}/review`, { grade })
      .pipe(map((body) => studyReviewCardSchema.parse(body)));
  }

  /** KBC-208: answers given with no network, applied once each in the order given. */
  /** Answers kept offline by `person` (their e-mail): refused under anyone else's session. */
  sync(
    topic: string,
    batch: {
      readonly person: string;
      readonly answers: readonly StudyOfflineAnswer[];
    },
  ): Observable<StudySync> {
    return this.http
      .post(`${studyUrl(topic)}/reviews/sync`, batch)
      .pipe(map((body) => studySyncSchema.parse(body)));
  }

  /** An open answer read by the person's AI, with the grade it suggests (BR-3). */
  check(topic: string, id: number, answer: string): Observable<StudyCardCheck> {
    return this.http
      .post(`${cardUrl(topic, id)}/check`, { answer })
      .pipe(map((body) => studyCardCheckSchema.parse(body)));
  }

  create(topic: string, input: StudyCardInput): Observable<StudyReviewCard> {
    return this.http
      .post(cardsUrl(topic), input)
      .pipe(map((body) => studyReviewCardSchema.parse(body)));
  }

  patch(
    topic: string,
    id: number,
    patch: StudyCardPatch,
  ): Observable<StudyReviewCard> {
    return this.http
      .patch(cardUrl(topic, id), patch)
      .pipe(map((body) => studyReviewCardSchema.parse(body)));
  }

  remove(topic: string, id: number): Observable<void> {
    return this.http.delete(cardUrl(topic, id)).pipe(map(() => undefined));
  }
}
