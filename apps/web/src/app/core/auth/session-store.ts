import { HttpErrorResponse } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import {
  Injectable,
  InjectionToken,
  computed,
  inject,
  signal,
} from '@angular/core';
import {
  apiErrorSchema,
  meSchema,
  notInvitedDetailsSchema,
  type Feature,
  type Me,
  type NotInvitedDetails,
} from '@kb-chat/contracts';
import { toUiErrorCode, type UiErrorCode } from '@core/api/api-error.js';
import { catchError, map, of, tap, type Observable } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CurrentView, VIEW, announceViewChange } from './current-view.js';
import { AuthApi } from './auth-api.js';
import { SessionEvents } from './session-events.js';

/** Where the app is: deciding, the login screen (with why), or signed in. */
export type SessionState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signed-out' }
  | {
      readonly kind: 'not-invited';
      /** The ticket for "Solicitar acesso" and where the request stands (KBC-014). */
      readonly details: NotInvitedDetails | null;
    }
  | { readonly kind: 'failed'; readonly code: UiErrorCode }
  | { readonly kind: 'signed-in'; readonly me: Me };

/**
 * Starts the page over. After a session ends every per-person store (settings, history,
 * spend) must go with it, so nothing of one person shows to the next (BR-6).
 */
export const RELOAD_PAGE = new InjectionToken<() => void>('RELOAD_PAGE', {
  providedIn: 'root',
  factory: () => {
    const view = inject(DOCUMENT).defaultView;
    return () => view?.location.reload();
  },
});

/**
 * KBC-208 AC-1: who was signed in on this device, so the installed app opens with no network
 * (the review kept for that person). Removed when the session ends (BR-5).
 */
export const LAST_ME_KEY = 'kb-chat.last-me';

const isUnauthenticated = (err: unknown): boolean =>
  err instanceof HttpErrorResponse && err.status === 401;

/** The ticket and request state that come with a not-invited answer, if any. */
function notInvitedDetailsOf(err: unknown): NotInvitedDetails | null {
  if (!(err instanceof HttpErrorResponse)) return null;
  const envelope = apiErrorSchema.safeParse(err.error);
  const details = notInvitedDetailsSchema.safeParse(
    envelope.success ? envelope.data.error.details : undefined,
  );
  return details.success ? details.data : null;
}

/**
 * Who is signed in (KBC-010 FR-2): the shell shows the login screen until /me answers, and
 * builds the navigation from it. Before /me loads (only in unit tests of single components)
 * every check allows, since the API enforces the permissions anyway.
 */
@Injectable({ providedIn: 'root' })
export class SessionStore {
  private readonly api = inject(AuthApi);
  private readonly reloadPage = inject(RELOAD_PAGE);
  private readonly view = inject(CurrentView);
  private readonly current = signal<SessionState>({ kind: 'loading' });
  private readonly storage = inject(DOCUMENT).defaultView?.localStorage;

  readonly state = this.current.asReadonly();
  readonly me = computed(() => {
    const state = this.current();
    return state.kind === 'signed-in' ? state.me : null;
  });
  readonly isMaster = computed(() => this.me()?.role === 'master');

  constructor() {
    inject(SessionEvents)
      .expired$.pipe(takeUntilDestroyed())
      .subscribe(() => this.expired());
  }

  /** Asks the API who is signed in (the session cookie is httpOnly). */
  start(): void {
    this.api
      .me()
      .pipe(catchError((err: unknown) => of(this.startFailure(err))))
      .subscribe((result) => this.settle(result));
  }

  can(feature: Feature): boolean {
    const me = this.me();
    return me === null || me.features.includes(feature);
  }

  /** Google handed over an ID token: trade it for a session. */
  signIn(credential: string): Observable<Me | SessionState> {
    return this.api.signIn(credential).pipe(
      catchError((err: unknown) => of(this.failure(err))),
      tap((result) => this.settle(result)),
    );
  }

  /** A one-time code (KBC-014): signed in, or the reason it was refused, for the form. */
  verifyCode(identifier: string, code: string): Observable<UiErrorCode | null> {
    return this.api.verifyCode(identifier, code).pipe(
      map((me) => {
        this.settle(me);
        return null;
      }),
      catchError((err: unknown) => of(toUiErrorCode(err))),
    );
  }

  signOut(): Observable<void> {
    return this.api.signOut().pipe(
      catchError(() => of(undefined)),
      // While acting, "Sair" brings the master back: the other tabs change view too.
      tap(() => announceViewChange()),
      tap(() => this.end()),
    );
  }

  /** Any call answered 401: the session ended (revoked, expired), back to the login screen. */
  expired(): void {
    if (this.current().kind === 'signed-in') this.end();
  }

  private end(): void {
    this.remember(null);
    this.current.set({ kind: 'signed-out' });
    this.reloadPage();
  }

  /** "Sair" on the not-invited screen: try another account. */
  reset(): void {
    this.current.set({ kind: 'signed-out' });
  }

  private settle(result: Me | SessionState): void {
    const state: SessionState =
      'kind' in result ? result : { kind: 'signed-in', me: result };
    if (state.kind === 'signed-in' && !state.me.actingAs)
      this.remember(state.me);
    if (state.kind === 'signed-out') this.remember(null);
    this.current.set(state);
    // Whose view this tab writes as (KBC-060 BR-3).
    this.view.set(
      state.kind === 'signed-in'
        ? (state.me.actingAs?.person.id ?? VIEW.own)
        : null,
    );
  }

  /** Opening the app with no network: the person last signed in here (AC-1). */
  private startFailure(err: unknown): Me | SessionState {
    const last = toUiErrorCode(err) === 'OFFLINE' ? this.lastMe() : null;
    return last ?? this.failure(err);
  }

  private failure(err: unknown): SessionState {
    if (isUnauthenticated(err)) return { kind: 'signed-out' };
    const code = toUiErrorCode(err);
    return code === 'NOT_INVITED'
      ? { kind: 'not-invited', details: notInvitedDetailsOf(err) }
      : { kind: 'failed', code };
  }

  /** The person last signed in here, only while there is no network to ask (AC-1). */
  private lastMe(): Me | null {
    try {
      const parsed = meSchema.safeParse(
        JSON.parse(this.storage?.getItem(LAST_ME_KEY) ?? 'null'),
      );
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private remember(me: Me | null): void {
    try {
      if (me) this.storage?.setItem(LAST_ME_KEY, JSON.stringify(me));
      else this.storage?.removeItem(LAST_ME_KEY);
    } catch {
      // Storage refused (private mode): the app simply needs the network to open.
    }
  }
}
