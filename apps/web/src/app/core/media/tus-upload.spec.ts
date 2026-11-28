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

/** The fake client resolves its abort at once; the restart runs on that promise. */
async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

describe('watchedTus (KBC-193)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits longer than tus waits between its own tries', () => {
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
