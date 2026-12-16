import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { STUDY_SYNC_MAX } from '@kb-chat/contracts';
import type { StudyReview } from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyReviewApi } from '@core/api/study-review-api.js';
import { SessionStore } from '@core/auth/session-store.js';
import { firstValueFrom } from 'rxjs';
import { forgetPositions } from './lesson-audio-positions.js';
import {
  OFFLINE_REVIEW_STORE,
  newAnswer,
  type PendingAnswer,
} from './offline-review-store.js';

/** A failure that means "no network now", as opposed to the server refusing. */
export const isOffline = (err: unknown): boolean =>
  err instanceof HttpErrorResponse && err.status === 0;

/**
 * KBC-208 FR-2: review with no network. Today's queue is kept per person and collection; a
 * grade given offline waits on the device and goes when the network comes back, only with
 * the session of the person who gave it (AC-9). Acting as someone keeps nothing (KBC-060).
 */
@Injectable({ providedIn: 'root' })
export class OfflineReviewSync {
  private readonly store = inject(OFFLINE_REVIEW_STORE);
  private readonly api = inject(StudyReviewApi);
  private readonly session = inject(SessionStore);
  private readonly window = inject(DOCUMENT).defaultView;
  private sending: Promise<void> | null = null;

  /** The signed-in person's key on this device, or null (not signed in, acting as someone). */
  readonly person = computed(() => {
    const me = this.session.me();
    return me?.email && !me.actingAs ? me.email.toLowerCase() : null;
  });
  /** "N respostas esperando a rede". */
  readonly waiting = signal(0);
  /** What the last sending could not apply (AC-5). */
  readonly notice = signal('');

  constructor() {
    this.window?.addEventListener('online', () => void this.flush());
    effect(() => {
      if (this.person()) void this.flush();
    });
  }

  async keepQueue(topic: string, review: StudyReview): Promise<void> {
    const person = this.person();
    if (person) await this.store.saveQueue(person, topic, review);
  }

  /**
   * Today's queue kept on the device, without the cards already answered (BR-2): those with
   * an answer waiting here, and those graded since it was kept.
   */
  async keptQueue(topic: string): Promise<StudyReview | null> {
    const person = this.person();
    if (!person) return null;
    const queue = await this.store.queue(person, topic);
    if (!queue) return null;
    const waiting = new Set(
      (await this.store.pending(person, topic)).map((one) => one.card),
    );
    return { ...queue, cards: queue.cards.filter((c) => !waiting.has(c.id)) };
  }

  /** A card graded (with or without network) leaves the kept queue: never answered twice. */
  async answered(topic: string, card: number): Promise<void> {
    const person = this.person();
    if (!person) return;
    try {
      const queue = await this.store.queue(person, topic);
      if (!queue) return;
      await this.store.saveQueue(person, topic, {
        ...queue,
        cards: queue.cards.filter((one) => one.id !== card),
      });
    } catch {
      // The device's storage refused: the next queue read with the network replaces it.
    }
  }

  /** A grade given with no network: kept, counted, sent when the network is back. */
  async keep(
    topic: string,
    card: number,
    grade: PendingAnswer['grade'],
  ): Promise<boolean> {
    const person = this.person();
    if (!person) return false;
    await this.store.add(newAnswer({ person, topic }, card, grade));
    await this.answered(topic, card);
    await this.count();
    return true;
  }

  async pendingCount(): Promise<number> {
    const person = this.person();
    return person ? (await this.store.pending(person)).length : 0;
  }

  /** Sign-out (BR-5): nothing of the person stays on the device. */
  async forget(): Promise<void> {
    const person = this.person();
    if (person) {
      forgetPositions(person);
      await this.store.clear(person);
    }
    this.waiting.set(0);
  }

  /** Sends what waits, a collection at a time, in the order given; one sending at a time. */
  flush(): Promise<void> {
    this.sending ??= this.send().finally(() => (this.sending = null));
    return this.sending;
  }

  private async send(): Promise<void> {
    const person = this.person();
    if (!person) return;
    const waiting = await this.store.pending(person);
    const topics = [...new Set(waiting.map((one) => one.topic))];
    const notices: string[] = [];
    for (const topic of topics) {
      const answers = waiting.filter((one) => one.topic === topic);
      const step = await this.sendOne(person, topic, answers);
      if (step.notice) notices.push(step.notice);
      if (step.stop) break;
    }
    if (notices.length) this.notice.set(notices.join(' '));
    await this.count();
  }

  /** One collection's answers: what to say, and whether nothing more goes now. */
  private async sendOne(
    person: string,
    topic: string,
    answers: PendingAnswer[],
  ): Promise<{ readonly notice: string; readonly stop: boolean }> {
    try {
      const skipped = await this.sendTopic(person, topic, answers);
      return { notice: skipped ? skippedText(skipped) : '', stop: false };
    } catch (err) {
      // No network, the session ended or is someone else's: everything waits (AC-9).
      if (waitsForAll(err)) return { notice: '', stop: true };
      // A server failure: this collection waits for the next try, the others go on.
      if (!refused(err)) return { notice: '', stop: false };
      // Refused for good (study hidden, access taken away): said, and not sent again (R1-02).
      // Parts sent before the refusal already left the device: only the rest is counted.
      const sent = new Set(answers.map((one) => one.id));
      const left = (await this.store.pending(person, topic)).filter((one) =>
        sent.has(one.id),
      );
      await this.store.remove(left.map((one) => one.id));
      return { notice: refusedText(left.length, err), stop: false };
    }
  }

  private async sendTopic(
    person: string,
    topic: string,
    answers: PendingAnswer[],
  ): Promise<number> {
    let skipped = 0;
    for (let at = 0; at < answers.length; at += STUDY_SYNC_MAX) {
      const part = answers.slice(at, at + STUDY_SYNC_MAX);
      // Decision KBC-208 R1-09: the sending interleaves IndexedDB (promises) with HTTP, one
      // part after another; this is the one place an HTTP answer is awaited as a promise.
      const result = await firstValueFrom(
        this.api.sync(topic, {
          person,
          answers: part.map(({ id, card, grade, at: when }) => ({
            id,
            card,
            grade,
            at: when,
          })),
        }),
      );
      skipped += result.skipped.length;
      await this.store.remove(part.map((one) => one.id));
    }
    return skipped;
  }

  private async count(): Promise<void> {
    this.waiting.set(await this.pendingCount());
  }
}

/**
 * Failures after which nothing more is sent now: no network, no session, another person or
 * another view in this browser ("Ver como"), a refused CSRF token. The answers wait (AC-9).
 */
function waitsForAll(err: unknown): boolean {
  if (!(err instanceof HttpErrorResponse)) return true;
  return (
    err.status === 0 || err.status === 401 || WAIT_CODES.has(toUiErrorCode(err))
  );
}

const WAIT_CODES: ReadonlySet<string> = new Set([
  'STUDY_SYNC_OTHER_PERSON',
  'VIEW_CHANGED',
  'CSRF_REJECTED',
]);

/**
 * Only these refusals are for good (R2-01): the study hidden or the feature taken away
 * (`FORBIDDEN`), the collection out of reach (`TOPIC_NOT_FOUND`), a body the server will never
 * take (`VALIDATION_FAILED`). Anything else waits for the next try.
 */
const FOR_GOOD: ReadonlySet<string> = new Set([
  'FORBIDDEN',
  'TOPIC_NOT_FOUND',
  'VALIDATION_FAILED',
]);

const refused = (err: unknown): boolean =>
  err instanceof HttpErrorResponse && FOR_GOOD.has(toUiErrorCode(err));

const skippedText = (count: number): string =>
  count === 1
    ? $localize`:@@review.offline.skippedOne:1 resposta não foi aplicada: o cartão foi apagado ou saiu do seu acesso.`
    : $localize`:@@review.offline.skippedMany:${count}:count: respostas não foram aplicadas: os cartões foram apagados ou saíram do seu acesso.`;

const refusedText = (count: number, err: unknown): string =>
  $localize`:@@review.offline.refused:${count}:count: respostas guardadas não puderam ser enviadas: ${errorMessage(toUiErrorCode(err))}:reason:`;
