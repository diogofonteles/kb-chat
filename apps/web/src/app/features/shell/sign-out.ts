import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { GoogleIdentity } from '@core/auth/google-identity.js';
import { SessionStore } from '@core/auth/session-store.js';
import { OfflineReviewSync } from '@core/offline/offline-review-sync.js';

/**
 * "Sair" (the avatar menu, the phone's Menu, Configurações): ends the session without Google's
 * auto sign-in. Answers still waiting for the network are lost: it says how many first, and
 * nothing of the person stays on the device (KBC-208 BR-5).
 */
@Injectable({ providedIn: 'root' })
export class SignOut {
  private readonly google = inject(GoogleIdentity);
  private readonly session = inject(SessionStore);
  private readonly offline = inject(OfflineReviewSync);
  private readonly window = inject(DOCUMENT).defaultView;

  async run(): Promise<void> {
    const waiting = await this.offline.pendingCount();
    if (waiting > 0 && !this.window?.confirm(lostWarning(waiting))) return;
    await this.offline.forget();
    this.google.disableAutoSelect();
    // The page starts over at the login screen once the session is gone (SessionStore).
    this.session.signOut().subscribe();
  }
}

const lostWarning = (count: number): string =>
  count === 1
    ? $localize`:@@signOut.lostOne:1 resposta de revisão ainda não foi enviada e será perdida se você sair agora. Sair mesmo assim?`
    : $localize`:@@signOut.lostMany:${count}:count: respostas de revisão ainda não foram enviadas e serão perdidas se você sair agora. Sair mesmo assim?`;
