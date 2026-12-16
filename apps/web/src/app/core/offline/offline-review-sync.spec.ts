import { HttpErrorResponse } from '@angular/common/http';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StudyOfflineAnswer } from '@kb-chat/contracts';
import { StudyReviewApi } from '@core/api/study-review-api.js';
import { SessionStore } from '@core/auth/session-store.js';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  MemoryReviewStore,
  OFFLINE_REVIEW_STORE,
} from './offline-review-store.js';
import { OfflineReviewSync } from './offline-review-sync.js';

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
    const sync = vi.fn((_topic: string, answers: StudyOfflineAnswer[]) =>
      of({ applied: answers.length, already: 0, skipped: [] }),
    );
    const { offline, store } = setUp(sync);
    for (const card of [3, 1, 2]) await offline.keep('bio', card, 'good');
    expect(offline.waiting()).toBe(3);
    await offline.flush();
    expect(sync).toHaveBeenCalledTimes(1);
    const sent = sync.mock.calls[0]?.[1] ?? [];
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
    const sync = vi.fn((_topic: string, answers: StudyOfflineAnswer[]) =>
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
      '1 resposta não foi aplicada: o cartão foi apagado.',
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
});
