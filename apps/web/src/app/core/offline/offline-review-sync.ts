import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { STUDY_SYNC_MAX } from '@kb-chat/contracts';
import { StudyReviewApi } from '@core/api/study-review-api.js';
import { SessionStore } from '@core/auth/session-store.js';
import { firstValueFrom } from 'rxjs';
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

  async keepQueue(
    topic: string,
    review: Parameters<typeof this.store.saveQueue>[2],
  ) {
    const person = this.person();
    if (person) await this.store.saveQueue(person, topic, review);
  }

  async keptQueue(topic: string) {
    const person = this.person();
    return person ? this.store.queue(person, topic) : null;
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
    if (person) await this.store.clear(person);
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
    let skipped = 0;
    try {
      for (const topic of topics)
        skipped += await this.sendTopic(
          topic,
          waiting.filter((one) => one.topic === topic),
        );
    } catch {
      // No network, or the session ended: the answers wait for the next try (AC-9).
    }
    if (skipped > 0)
      this.notice.set(
        skipped === 1
          ? $localize`:@@review.offline.skippedOne:1 resposta não foi aplicada: o cartão foi apagado.`
          : $localize`:@@review.offline.skippedMany:${skipped}:count: respostas não foram aplicadas: os cartões foram apagados.`,
      );
    await this.count();
  }

  private async sendTopic(
    topic: string,
    answers: PendingAnswer[],
  ): Promise<number> {
    let skipped = 0;
    for (let at = 0; at < answers.length; at += STUDY_SYNC_MAX) {
      const part = answers.slice(at, at + STUDY_SYNC_MAX);
      const result = await firstValueFrom(
        this.api.sync(
          topic,
          part.map(({ id, card, grade, at: when }) => ({
            id,
            card,
            grade,
            at: when,
          })),
        ),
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
