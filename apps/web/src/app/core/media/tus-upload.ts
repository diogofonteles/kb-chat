import { HttpErrorResponse } from '@angular/common/http';
import { InjectionToken } from '@angular/core';
import { Upload, type DetailedError, type UploadOptions } from 'tus-js-client';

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
 * How long an upload may move no byte before it starts again (KBC-193 BR-1). Longer than the
 * longest wait tus makes between its own tries (60 s), so the two never fight over a part.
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
export function watchedTus(
  tus: TusFactory,
  file: Blob,
  options: UploadOptions,
): TusSession {
  let moved = Date.now();
  let watch: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (watch !== null) clearInterval(watch);
    watch = null;
  };
  const session = tus(file, {
    ...options,
    onProgress: (sent, total) => {
      moved = Date.now();
      options.onProgress?.(sent, total);
    },
    onChunkComplete: (size, accepted, total) => {
      moved = Date.now();
      options.onChunkComplete?.(size, accepted, total);
    },
    onSuccess: (payload) => {
      stop();
      options.onSuccess?.(payload);
    },
    onError: (err) => {
      stop();
      options.onError?.(err);
    },
  });
  const restart = () => {
    moved = Date.now();
    void session.abort().then(() => {
      // Stopped, ended or failed while the abort was on its way: nothing starts again.
      if (watch !== null) session.start();
    });
  };
  return {
    start: () => {
      moved = Date.now();
      watch ??= setInterval(() => {
        if (Date.now() - moved >= UPLOAD_STALL_MS) restart();
      }, UPLOAD_STALL_CHECK_MS);
      session.start();
    },
    abort: () => {
      stop();
      return session.abort();
    },
  };
}

/** A failure of tus as the HTTP error the rest of the app reads; status 0 for no answer. */
export function toHttpError(err: Error | DetailedError): HttpErrorResponse {
  const response = 'originalResponse' in err ? err.originalResponse : null;
  return new HttpErrorResponse({
    status: response?.getStatus() ?? 0,
    error: response?.getBody() ?? null,
  });
}
