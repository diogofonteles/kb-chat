import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FakeTts,
  GeminiTts,
  OpenAiTts,
  chunksOf,
  voiceFor,
} from '../../adapters/tts-adapters.js';
import { AppError } from '../../app-error.js';
import type { StoredLesson } from '../../ports/study-store.js';
import { StudyAudio, speechOf, type Speaker } from './study-audio.js';

const KEY = { person: 'p-1', topic: 'bio' };
const lesson = (createdAt = '2026-12-16T10:00:00.000Z'): StoredLesson => ({
  node: 'glicolise',
  name: 'Glicólise',
  body: '## Glicólise\n\nA glicose vira **piruvato** [1@p.12].\n\n- Saldo de 2 ATP [2].',
  sources: [],
  engine: 'stub',
  costUsd: 0,
  createdAt,
  activities: [],
});

let dir = '';
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function setUp(over: Partial<Speaker> = {}, tts = new FakeTts()) {
  dir = await mkdtemp(join(tmpdir(), 'study-audio-'));
  const speaker = {
    tts,
    guard: vi.fn(async () => undefined),
    record: vi.fn<Speaker['record']>(async () => undefined),
    signal: new AbortController().signal,
    ...over,
  };
  return { audio: new StudyAudio(dir), tts, speaker };
}

describe('a lesson read aloud (KBC-208 FR-3)', () => {
  it('reads the text without citations or Markdown marks', () => {
    expect(speechOf(lesson().body)).toBe(
      'Glicólise\n\nA glicose vira piruvato .\n\nSaldo de 2 ATP .',
    );
  });

  it('long text goes in pieces of at most 3,800 characters, cut between sentences', () => {
    const text = Array.from(
      { length: 600 },
      (_, n) => `Frase número ${n}.`,
    ).join(' ');
    const pieces = chunksOf(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((one) => one.length <= 3_800)).toBe(true);
    expect(pieces.join(' ')).toBe(text);
  });

  it('AC-3, BR-4: the cost first, then made once; opened again it plays with no new call or cost', async () => {
    const { audio, tts, speaker } = await setUp();
    const before = await audio.status(KEY, lesson(), tts);
    expect(before).toMatchObject({ ready: false, url: null, voice: 'fake' });
    expect(before.estimateUsd).toBeGreaterThan(0);
    const made = await audio.make(KEY, lesson(), speaker);
    expect(made.ready).toBe(true);
    expect(made.url).toBe(
      '/api/v1/topics/bio/study/lessons/glicolise/audio/file',
    );
    await audio.make(KEY, lesson(), speaker);
    expect(tts.calls).toBe(1);
    expect(speaker.record).toHaveBeenCalledTimes(1);
    // Charged by the pieces spoken: never above the estimate shown.
    const [usd, model] = vi.mocked(speaker.record).mock.calls[0] ?? [];
    expect(model).toBe('fake-tts');
    expect(usd).toBeGreaterThan(0);
    expect(usd).toBeLessThanOrEqual(before.estimateUsd ?? 0);
  });

  it('D4: a lesson written again leaves its old audio behind, removed when read', async () => {
    const { audio, speaker } = await setUp();
    await audio.make(KEY, lesson(), speaker);
    const again = lesson('2026-12-17T10:00:00.000Z');
    expect((await audio.status(KEY, again, speaker.tts)).ready).toBe(false);
    const files = await readdir(
      join(dir, ...(await readdir(dir)).slice(0, 1)),
      {
        recursive: true,
      },
    );
    expect(files.filter((one) => String(one).endsWith('.wav'))).toEqual([]);
  });

  it('AC-7: a provider with no voice explains it and nothing is charged', async () => {
    const { audio, speaker } = await setUp({ tts: null });
    expect((await audio.status(KEY, lesson(), null)).voice).toBeNull();
    await expect(audio.make(KEY, lesson(), speaker)).rejects.toMatchObject({
      code: 'STUDY_NO_VOICE',
    });
    expect(speaker.guard).not.toHaveBeenCalled();
    expect(speaker.record).not.toHaveBeenCalled();
  });

  it("AC-8: today's cap reached: no audio, no call, no charge", async () => {
    const { audio, tts, speaker } = await setUp({
      guard: vi.fn(async () => {
        throw new AppError('DAILY_CAP_REACHED', 'Daily AI spend cap reached');
      }),
    });
    await expect(audio.make(KEY, lesson(), speaker)).rejects.toMatchObject({
      code: 'DAILY_CAP_REACHED',
    });
    expect(tts.calls).toBe(0);
    expect(speaker.record).not.toHaveBeenCalled();
    expect((await audio.status(KEY, lesson(), tts)).ready).toBe(false);
  });

  it('PD-10: two makings at once call the voice once and charge once', async () => {
    const { audio, tts, speaker } = await setUp();
    const [one, two] = await Promise.all([
      audio.make(KEY, lesson(), speaker),
      audio.make(KEY, lesson(), speaker),
    ]);
    expect(one.ready && two.ready).toBe(true);
    expect(tts.calls).toBe(1);
    expect(speaker.record).toHaveBeenCalledTimes(1);
  });

  it('PD-09: a piece that fails after others were charged records what was charged, and nothing is kept', async () => {
    const long = {
      ...lesson(),
      body: Array.from({ length: 600 }, (_, n) => `Frase número ${n}.`).join(
        ' ',
      ),
    };
    const first = chunksOf(speechOf(long.body))[0] ?? '';
    const { audio, speaker } = await setUp({}, new FakeTts({ failAt: 1 }));
    await expect(audio.make(KEY, long, speaker)).rejects.toThrow(
      'fake speech failed',
    );
    expect(speaker.record).toHaveBeenCalledWith(
      first.length * 1e-5,
      'fake-tts',
    );
    expect((await audio.status(KEY, long, null)).ready).toBe(false);
  });
});

describe('the voice of the AI a person uses (KBC-208 D3)', () => {
  it('OpenAI and Gemini with their key, the fake under the stub; none otherwise', () => {
    const no = { key: null, geminiPaid: false };
    expect(
      voiceFor({ active: 'openai', key: 'k', geminiPaid: false }),
    ).toBeInstanceOf(OpenAiTts);
    const free = voiceFor({ active: 'gemini', key: 'k', geminiPaid: false });
    expect(free).toBeInstanceOf(GeminiTts);
    expect(free?.priceOf(1000)).toBe(0);
    expect(
      voiceFor({ active: 'gemini', key: 'k', geminiPaid: true })?.priceOf(1000),
    ).toBeGreaterThan(0);
    expect(voiceFor({ active: 'stub', ...no })?.voice).toBe('fake');
    for (const active of [
      'openai',
      'gemini',
      'app',
      'openrouter',
      'claude-subscription',
      'none',
    ])
      expect(voiceFor({ active, ...no })).toBeNull();
  });
});
