import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import {
  studyLessonAudioSchema,
  type StudyLessonAudio,
} from '@kb-chat/contracts';
import { type Observable, map } from 'rxjs';
import { lessonUrl } from './study-api.js';

/** The state of a lesson's audio (cost, voice, ready): read by the lesson's own resource. */
export const lessonAudioUrl = (topic: string, node: string): string =>
  `${lessonUrl(topic, node)}/audio`;

/** "Ouvir esta aula" (KBC-208 FR-3): the audio made once with the person's voice. */
@Injectable({ providedIn: 'root' })
export class StudyAudioApi {
  private readonly http = inject(HttpClient);

  make(topic: string, node: string): Observable<StudyLessonAudio> {
    return this.http
      .post(lessonAudioUrl(topic, node), null)
      .pipe(map((body) => studyLessonAudioSchema.parse(body)));
  }
}
