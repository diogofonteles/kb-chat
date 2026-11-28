import { HttpErrorResponse } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import {
  Upload,
  defaultOptions,
  type DetailedError,
  type UploadOptions,
} from 'tus-js-client';

/** What the app uses of an upload over tus. */
export interface TusSession {
  start(): void;
  abort(): Promise<void>;
}

/** Starts a tus client on a file; tests swap it for a fake one. */
export type TusFactory = (file: Blob, options: UploadOptions) => TusSession;

export const TUS_UPLOAD = new InjectionToken<TusFactory>('TUS_UPLOAD', {
  providedIn: 'root',
  factory: () => (file, options) => new Upload(file, options),
});

/**
 * How long an upload may move no byte before it starts again (KBC-193 BR-1). A wait tus
 * schedules before its own next try is not counted (BR-4): the two never fight over a part.
 */
export const UPLOAD_STALL_MS = 90_000;
/** How often the upload looks whether it moved. */
export const UPLOAD_STALL_CHECK_MS = 5_000;

/**
 * A tus upload that starts again from where the server stopped when nothing moved for
 * `UPLOAD_STALL_MS` (KBC-193). The server ends a part silent for 30 s and keeps what came; a
 * browser that could not send in that time (a frozen tab, a slow disk) may never hear that
 * answer, and tus has no deadline of its own: the upload, and the folder behind it, would wait
 * for ever. Starting again asks the server its offset (HEAD), so nothing is sent twice.
 *
 * The watch runs from `start` to the end, a failure or `abort`: an upload that failed (and
 * maybe waits for the network) is quiet until its caller starts it again.
 */
export const watchedTus = (
  tus: TusFactory,
  file: Blob,
  options: UploadOptions,
): TusSession => new WatchedUpload(tus, file, options);

class WatchedUpload implements TusSession {
  private moved = Date.now();
  private watch: ReturnType<typeof setInterval> | null = null;
  private readonly session: TusSession;

  constructor(tus: TusFactory, file: Blob, options: UploadOptions) {
    this.session = tus(file, this.watched(options));
  }

  start(): void {
    this.moved = Date.now();
    this.watch ??= setInterval(() => this.check(), UPLOAD_STALL_CHECK_MS);
    this.session.start();
  }

  abort(): Promise<void> {
    this.stop();
    return this.session.abort();
  }

  /** The caller's own callbacks, each one also telling the watch. */
  private watched(options: UploadOptions): UploadOptions {
    return {
      ...options,
      onProgress: (sent, total) => {
        this.moved = Date.now();
        options.onProgress?.(sent, total);
      },
      onChunkComplete: (size, accepted, total) => {
        this.moved = Date.now();
        options.onChunkComplete?.(size, accepted, total);
      },
      onSuccess: (payload) => {
        this.stop();
        options.onSuccess?.(payload);
      },
      onError: (err) => {
        this.stop();
        options.onError?.(err);
      },
      onShouldRetry: this.retrying(options),
    };
  }

  /**
   * tus's own decision, unchanged. A try it schedules is not silence: the watch counts from
   * when that try starts (BR-4), so it never cuts tus's own wait short.
   */
  private retrying(options: UploadOptions): UploadOptions['onShouldRetry'] {
    const decide = options.onShouldRetry ?? defaultOptions.onShouldRetry;
    return (err, attempt, settings) => {
      const again = decide?.(err, attempt, settings) ?? false;
      if (again)
        this.moved = Date.now() + (settings.retryDelays?.[attempt] ?? 0);
      return again;
    };
  }

  private check(): void {
    if (Date.now() - this.moved < UPLOAD_STALL_MS) return;
    this.moved = Date.now();
    void this.session
      .abort()
      .catch(() => undefined)
      .then(() => {
        // Stopped, ended or failed while the abort was on its way: nothing starts again.
        if (this.watch !== null) this.session.start();
      });
  }

  private stop(): void {
    if (this.watch !== null) clearInterval(this.watch);
    this.watch = null;
  }
}

/** A failure of tus as the HTTP error the rest of the app reads; status 0 for no answer. */
export function toHttpError(err: Error | DetailedError): HttpErrorResponse {
  const response = 'originalResponse' in err ? err.originalResponse : null;
  return new HttpErrorResponse({
    status: response?.getStatus() ?? 0,
    error: response?.getBody() ?? null,
  });
}
