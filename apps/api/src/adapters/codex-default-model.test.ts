import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FAKES_DIR } from '../../test/fixture-paths.js';
import {
  DEFAULT_MODEL_TTL_MS,
  cachedDefaultModel,
  defaultModelOf,
  readCodexDefaultModel,
} from './codex-default-model.js';

const model = (slug: string, visibility: string, priority?: number) => ({
  slug,
  visibility,
  ...(priority !== undefined && { priority }),
});

describe("Codex's default model (KBC-196)", () => {
  it.each([
    [
      'the listed model with the lowest priority',
      { models: [model('b', 'list', 2), model('a', 'list', 1)] },
      'a',
    ],
    [
      'never a hidden one',
      { models: [model('hidden', 'hide', 0), model('a', 'list', 3)] },
      'a',
    ],
    [
      'one with no priority last',
      { models: [model('none', 'list'), model('a', 'list', 9)] },
      'a',
    ],
    ['nothing listed', { models: [model('hidden', 'hide', 0)] }, null],
    ['not a catalog', { other: true }, null],
    [
      'a slug that is no model id',
      { models: [model('--danger flag', 'list', 1)] },
      null,
    ],
  ])('reads %s', (_, catalog, expected) => {
    expect(defaultModelOf(catalog)).toBe(expected);
  });

  it('reads the default from `codex debug models`, and null when it fails (AC-3)', async () => {
    const home = await mkdtemp(join(tmpdir(), 'kbchat-catalog-'));
    const call = {
      bin: join(FAKES_DIR, 'fake-codex.mjs'),
      cwd: home,
      env: { PATH: process.env['PATH'] ?? '', HOME: home },
    };
    expect(await readCodexDefaultModel(call)).toBe('fake-default');
    for (const catalog of ['broken', 'fail']) {
      await writeFile(join(home, 'fake-cli.json'), JSON.stringify({ catalog }));
      expect(await readCodexDefaultModel(call)).toBeNull();
    }
    expect(
      await readCodexDefaultModel({ ...call, bin: join(home, 'missing') }),
    ).toBeNull();
  });

  it('asks once an hour, one question for turns at the same time (AC-4)', async () => {
    let now = 0;
    const read = vi.fn(async () => 'gpt-x');
    const cached = cachedDefaultModel(read, () => now);
    expect(cached.known()).toBeNull();
    expect(await Promise.all([cached.get(), cached.get()])).toEqual([
      'gpt-x',
      'gpt-x',
    ]);
    now = DEFAULT_MODEL_TTL_MS - 1;
    expect(await cached.get()).toBe('gpt-x');
    expect(read).toHaveBeenCalledTimes(1);
    expect(cached.known()).toBe('gpt-x');
    now = DEFAULT_MODEL_TTL_MS;
    await cached.get();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks again a minute after a failure, and names no default meanwhile (AC-3)', async () => {
    let now = 0;
    const read = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('gpt-x')
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce('gpt-y');
    const cached = cachedDefaultModel(read, () => now);
    await cached.get();
    now = DEFAULT_MODEL_TTL_MS;
    expect(await cached.get()).toBeNull();
    // The turn runs without `--model` now: it is not named after the old default.
    expect(cached.known()).toBeNull();
    now += 59_000;
    expect(await cached.get()).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
    now += 1_000;
    expect(await cached.get()).toBe('gpt-y');
    expect(cached.known()).toBe('gpt-y');
  });
});
