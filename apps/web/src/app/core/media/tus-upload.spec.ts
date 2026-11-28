import type { DetailedError } from 'tus-js-client';
import { FakeTus } from '../../testing/fake-tus.js';
import {
  UPLOAD_STALL_CHECK_MS,
  UPLOAD_STALL_MS,
  watchedTus,
} from './tus-upload.js';

const FILE = new Blob(['abcdef']);

function started(options: Parameters<typeof watchedTus>[2] = {}) {
  const tus = new FakeTus();
  const session = watchedTus(tus.factory, FILE, options);
  session.start();
  return { tus, session };
}

/** An error as tus gives it to `onShouldRetry`: a request that got this answer. */
const failure = (status: number) =>
  Object.assign(new Error('tus failed'), {
    originalRequest: {},
    originalResponse: { getStatus: () => status },
    causingError: null,
  }) as unknown as DetailedError;

/** The fake client resolves its abort at once; the restart runs on that promise. */
async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('watchedTus (KBC-193)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits 90 s, looking every 5 s', () => {
    expect(UPLOAD_STALL_MS).toBe(90_000);
    expect(UPLOAD_STALL_CHECK_MS).toBe(5_000);
  });

  it('starts again from where the server stopped when nothing moved for 90 s', async () => {
    const { tus } = started();
    tus.last.progress(3);
    await elapse(UPLOAD_STALL_MS - UPLOAD_STALL_CHECK_MS);
    expect(tus.last.starts).toBe(1);
    await elapse(UPLOAD_STALL_CHECK_MS);
    // One client, aborted and started again: tus asks the server's offset (HEAD) and goes on.
    expect(tus.sessions).toHaveLength(1);
    expect(tus.last.aborted).toBe(true);
    expect(tus.last.starts).toBe(2);
    // And again, if the new start moves nothing either.
    await elapse(UPLOAD_STALL_MS);
    expect(tus.last.starts).toBe(3);
  });

  it('never starts again while bytes keep moving (AC-3)', async () => {
    const { tus } = started();
    for (let sent = 1; sent <= 10; sent += 1) {
      await elapse(30_000);
      tus.last.progress(sent);
    }
    expect(tus.last.starts).toBe(1);
    expect(tus.last.aborted).toBe(false);
  });

  it('counts a part the server accepted as movement', async () => {
    const { tus } = started();
    await elapse(60_000);
    tus.last.options.onChunkComplete?.(3, 3, 6);
    await elapse(60_000);
    expect(tus.last.starts).toBe(1);
  });

  it('still tells the caller of every progress, part, end and failure', () => {
    const seen: unknown[] = [];
    const { tus } = started({
      onProgress: (loaded, total) => seen.push(['progress', loaded, total]),
      onChunkComplete: (size, accepted) => seen.push(['part', size, accepted]),
      onSuccess: () => seen.push('success'),
      onError: () => seen.push('error'),
    });
    tus.last.progress(2, 6);
    tus.last.options.onChunkComplete?.(2, 2, 6);
    tus.last.fail(500);
    tus.last.succeed();
    expect(seen).toEqual([
      ['progress', 2, 6],
      ['part', 2, 2],
      'error',
      'success',
    ]);
  });

  it('does nothing after it ended, failed or was stopped (AC-5)', async () => {
    const ended = started();
    ended.tus.last.succeed();
    const failed = started();
    failed.tus.last.fail(0);
    const stopped = started();
    await stopped.session.abort();
    await elapse(UPLOAD_STALL_MS * 3);
    for (const { tus } of [ended, failed, stopped]) {
      expect(tus.last.starts).toBe(1);
    }
    expect(ended.tus.last.aborted).toBe(false);
    expect(failed.tus.last.aborted).toBe(false);
  });

  it('watches again when the caller starts it again after a failure', async () => {
    const { tus, session } = started();
    tus.last.fail(0);
    await elapse(UPLOAD_STALL_MS * 2);
    session.start();
    // Its 90 s count from this start, not from the first one.
    await elapse(UPLOAD_STALL_MS - UPLOAD_STALL_CHECK_MS);
    expect(tus.last.starts).toBe(2);
    await elapse(UPLOAD_STALL_CHECK_MS);
    expect(tus.last.starts).toBe(3);
  });

  it("never cuts tus's own wait before its next try short (BR-4)", async () => {
    const { tus } = started({ retryDelays: [0, 1_000, 60_000] });
    const settings = tus.last.options;
    // A server error after the bytes stopped: tus decides to try again in 60 s.
    expect(settings.onShouldRetry?.(failure(500), 2, settings)).toBe(true);
    await elapse(60_000 + UPLOAD_STALL_MS - UPLOAD_STALL_CHECK_MS);
    expect(tus.last.starts).toBe(1);
    // Silence counts from when that try starts.
    await elapse(UPLOAD_STALL_CHECK_MS);
    expect(tus.last.starts).toBe(2);
  });

  it("keeps tus's own decision, and the caller's when it has one", () => {
    const plain = started({ retryDelays: [0] });
    const settings = plain.tus.last.options;
    expect(settings.onShouldRetry?.(failure(500), 0, settings)).toBe(true);
    expect(settings.onShouldRetry?.(failure(403), 0, settings)).toBe(false);
    const never = started({ retryDelays: [0], onShouldRetry: () => false });
    const own = never.tus.last.options;
    expect(own.onShouldRetry?.(failure(500), 0, own)).toBe(false);
  });

  it('a failure after it started again reaches the caller, and the watch ends', async () => {
    const failed = vi.fn();
    const { tus } = started({ onError: failed });
    await elapse(UPLOAD_STALL_MS);
    expect(tus.last.starts).toBe(2);
    tus.last.fail(403);
    expect(failed).toHaveBeenCalledTimes(1);
    await elapse(UPLOAD_STALL_MS * 3);
    expect(tus.last.starts).toBe(2);
  });

  it('never starts again an upload stopped while its restart was on its way', async () => {
    const tus = new FakeTus();
    const session = watchedTus(tus.factory, FILE, {});
    session.start();
    const pending: (() => void)[] = [];
    tus.last.abort = () => {
      tus.last.aborted = true;
      return new Promise<void>((resolve) => pending.push(resolve));
    };
    await elapse(UPLOAD_STALL_MS);
    // The restart's abort is on its way when the person takes the file off the list.
    expect(pending).toHaveLength(1);
    void session.abort();
    for (const resolve of pending) resolve();
    await elapse(0);
    expect(tus.last.starts).toBe(1);
  });
});
