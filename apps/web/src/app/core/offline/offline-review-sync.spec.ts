import { HttpErrorResponse } from '@angular/common/http';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StudyOfflineAnswer, StudyReview } from '@kb-chat/contracts';
import { StudyReviewApi } from '@core/api/study-review-api.js';
import { SessionStore } from '@core/auth/session-store.js';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  MemoryReviewStore,
  OFFLINE_REVIEW_STORE,
} from './offline-review-store.js';
import { OfflineReviewSync } from './offline-review-sync.js';

interface Batch {
  person: string;
  answers: StudyOfflineAnswer[];
}

const refusal = (status: number, code: string) =>
  new HttpErrorResponse({ status, error: { error: { code, message: code } } });

const ANA = { email: 'Ana@Example.com', actingAs: null };
const BIA = { email: 'bia@example.com', actingAs: null };

function setUp(sync: ReturnType<typeof vi.fn>) {
  const me = signal<object | null>(ANA);
  const store = new MemoryReviewStore();
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: OFFLINE_REVIEW_STORE, useValue: store },
      { provide: StudyReviewApi, useValue: { sync } },
      { provide: SessionStore, useValue: { me } },
    ],
  });
  return { offline: TestBed.inject(OfflineReviewSync), me, store };
}

describe('OfflineReviewSync (KBC-208)', () => {
  it('AC-2: answers kept offline go in the order given, then leave the device', async () => {
    const sync = vi.fn((_topic: string, batch: Batch) =>
      of({ applied: batch.answers.length, already: 0, skipped: [] }),
    );
    const { offline, store } = setUp(sync);
    for (const card of [3, 1, 2]) await offline.keep('bio', card, 'good');
    expect(offline.waiting()).toBe(3);
    await offline.flush();
    expect(sync).toHaveBeenCalledTimes(1);
    // AC-9: the batch names whose answers they are.
    expect(sync.mock.calls[0]?.[1]?.person).toBe('ana@example.com');
    const sent = sync.mock.calls[0]?.[1]?.answers ?? [];
    expect(sent.map((one) => one.card)).toEqual([3, 1, 2]);
    expect(Object.keys(sent[0] ?? {}).sort()).toEqual([
      'at',
      'card',
      'grade',
      'id',
    ]);
    expect(await store.pending('ana@example.com')).toEqual([]);
    expect(offline.waiting()).toBe(0);
  });

  it('AC-5: a card deleted meanwhile is said, the others are applied', async () => {
    const sync = vi.fn((_topic: string, { answers }: Batch) =>
      of({
        applied: answers.length - 1,
        already: 0,
        skipped: [
          {
            id: answers[0]?.id ?? '',
            card: 1,
            reason: 'card_removed' as const,
          },
        ],
      }),
    );
    const { offline } = setUp(sync);
    await offline.keep('bio', 1, 'good');
    await offline.keep('bio', 2, 'good');
    await offline.flush();
    expect(offline.notice()).toBe(
      '1 resposta não foi aplicada: o cartão foi apagado ou saiu do seu acesso.',
    );
  });

  it('with no network the answers stay for the next try', async () => {
    const sync = vi.fn(() =>
      throwError(() => new HttpErrorResponse({ status: 0 })),
    );
    const { offline } = setUp(sync);
    await offline.keep('bio', 1, 'again');
    await offline.flush();
    expect(offline.waiting()).toBe(1);
  });

  it('AC-9, BR-5: another person on the device neither sends nor sees the answers; sign-out clears them', async () => {
    const sync = vi.fn(() => of({ applied: 1, already: 0, skipped: [] }));
    const { offline, me, store } = setUp(sync);
    await offline.keep('bio', 1, 'good');
    me.set(BIA);
    await offline.flush();
    expect(sync).not.toHaveBeenCalled();
    expect(await offline.pendingCount()).toBe(0);
    me.set(ANA);
    expect(await offline.pendingCount()).toBe(1);
    await offline.forget();
    expect(await store.pending('ana@example.com')).toEqual([]);
  });

  it('acting as someone keeps nothing on the device', async () => {
    const sync = vi.fn();
    const { offline, me } = setUp(sync);
    me.set({ ...ANA, actingAs: { person: { id: 'p-2' } } });
    expect(await offline.keep('bio', 1, 'good')).toBe(false);
  });

  it('R1-02: one collection refused for good is said and dropped; the next one still goes', async () => {
    const sync = vi.fn((topic: string, batch: Batch) =>
      topic === 'bio'
        ? throwError(() => refusal(403, 'FORBIDDEN'))
        : of({ applied: batch.answers.length, already: 0, skipped: [] }),
    );
    const { offline, store } = setUp(sync);
    await offline.keep('bio', 1, 'good');
    await offline.keep('quimica', 2, 'good');
    await offline.flush();
    expect(sync.mock.calls.map(([topic]) => topic)).toEqual(['bio', 'quimica']);
    expect(await store.pending('ana@example.com')).toEqual([]);
    expect(offline.notice()).toMatch(
      /^1 respostas guardadas não puderam ser enviadas: /u,
    );
  });

  it('R1-02: a server failure keeps that collection for the next try and sends the others', async () => {
    const sync = vi.fn((topic: string, batch: Batch) =>
      topic === 'bio'
        ? throwError(() => refusal(503, 'INTERNAL'))
        : of({ applied: batch.answers.length, already: 0, skipped: [] }),
    );
    const { offline, store } = setUp(sync);
    await offline.keep('bio', 1, 'good');
    await offline.keep('quimica', 2, 'good');
    await offline.flush();
    expect(
      (await store.pending('ana@example.com')).map((one) => one.topic),
    ).toEqual(['bio']);
    expect(offline.waiting()).toBe(1);
  });

  it("AC-9: refused as another person's, every answer waits on the device", async () => {
    const sync = vi.fn(() =>
      throwError(() => refusal(409, 'STUDY_SYNC_OTHER_PERSON')),
    );
    const { offline } = setUp(sync);
    await offline.keep('bio', 1, 'good');
    await offline.keep('quimica', 2, 'good');
    await offline.flush();
    expect(sync).toHaveBeenCalledTimes(1);
    expect(offline.waiting()).toBe(2);
  });

  it('R1-03, BR-2: a card answered never comes back in the kept queue', async () => {
    const { offline, store } = setUp(vi.fn());
    const card = (id: number) => ({ id }) as StudyReview['cards'][number];
    await store.saveQueue('ana@example.com', 'bio', {
      cards: [card(1), card(2), card(3)],
      minutes: 3,
      examDate: null,
    });
    await offline.keep('bio', 1, 'good');
    await offline.answered('bio', 2);
    expect(
      (await offline.keptQueue('bio'))?.cards.map((one) => one.id),
    ).toEqual([3]);
  });

  it("R2-01: another view in this browser ('Ver como') or an unknown refusal keeps every answer", async () => {
    for (const code of ['VIEW_CHANGED', 'CSRF_REJECTED', 'CONFLICT']) {
      TestBed.resetTestingModule();
      const sync = vi.fn(() =>
        throwError(() => refusal(code === 'CSRF_REJECTED' ? 403 : 409, code)),
      );
      const { offline } = setUp(sync);
      await offline.keep('bio', 1, 'good');
      await offline.flush();
      expect(offline.waiting()).toBe(1);
    }
  });

  it('R2-03: refused after a first part went, only what was left is counted and dropped', async () => {
    let parts = 0;
    const sync = vi.fn((_topic: string, batch: Batch) =>
      parts++ === 0
        ? of({ applied: batch.answers.length, already: 0, skipped: [] })
        : throwError(() => refusal(403, 'FORBIDDEN')),
    );
    const { offline, store } = setUp(sync);
    for (let card = 1; card <= 250; card += 1)
      await offline.keep('bio', card, 'good');
    await offline.flush();
    expect(await store.pending('ana@example.com')).toEqual([]);
    expect(offline.notice()).toMatch(/^50 respostas guardadas/u);
  });
});
