import { DOCUMENT } from '@angular/common';
import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { GoogleIdentity } from '@core/auth/google-identity.js';
import { SessionStore } from '@core/auth/session-store.js';
import { OfflineReviewSync } from '@core/offline/offline-review-sync.js';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SignOut } from './sign-out.js';

function setUp(waiting: number, answer: boolean) {
  const signOut = vi.fn(() => of(undefined));
  const forget = vi.fn(async () => undefined);
  const confirm = vi.fn(() => answer);
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: GoogleIdentity, useValue: { disableAutoSelect: vi.fn() } },
      { provide: SessionStore, useValue: { signOut } },
      {
        provide: OfflineReviewSync,
        useValue: { pendingCount: async () => waiting, forget },
      },
      { provide: DOCUMENT, useValue: { defaultView: { confirm } } },
    ],
  });
  return { action: TestBed.inject(SignOut), signOut, forget, confirm };
}

describe('SignOut (KBC-208 BR-5)', () => {
  it('AC-6: with answers waiting, it says how many are lost; staying keeps everything', async () => {
    const { action, signOut, forget, confirm } = setUp(3, false);
    await action.run();
    expect(confirm).toHaveBeenCalledWith(
      '3 respostas de revisão ainda não foram enviadas e serão perdidas se você sair agora. Sair mesmo assim?',
    );
    expect(forget).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('AC-6: leaving anyway clears the device, then ends the session', async () => {
    const { action, signOut, forget } = setUp(1, true);
    await action.run();
    expect(forget).toHaveBeenCalled();
    expect(signOut).toHaveBeenCalled();
  });

  it('with nothing waiting it asks nothing', async () => {
    const { action, signOut, confirm } = setUp(0, false);
    await action.run();
    expect(confirm).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalled();
  });
});
