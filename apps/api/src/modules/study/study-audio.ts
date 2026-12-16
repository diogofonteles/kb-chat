import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { StudyLessonAudio } from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { StoredLesson, StudyKey } from '../../ports/study-store.js';
import type { TtsPort } from '../../ports/tts.js';

/** The person's voice now (null: the provider has none, AC-7) and the spend it goes into. */
export interface Speaker {
  readonly tts: TtsPort | null;
  /** Refuses when the estimate does not fit in today's cap (AC-8). */
  readonly guard: (usd: number) => Promise<void>;
  readonly record: (usd: number, model: string) => Promise<void>;
  readonly signal: AbortSignal;
}

const hash = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 24);

/** What is read aloud: the lesson's text without citations, links or Markdown marks. */
export function speechOf(body: string): string {
  return body
    .replace(/\[\d+(?:@[^\]]*)?\]/gu, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d+\.)[ \t]+/gmu, '')
    .replace(/[*_`~]+/gu, '')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

/**
 * KBC-208 FR-3, D4: a lesson's audio, made once with the person's voice and kept in the state
 * directory (never in the vault) under the person, the collection and the lesson's version.
 * A lesson written again has a new version: the old audio is removed the next time it is read.
 */
export class StudyAudio {
  constructor(private readonly dir: string) {}

  async status(
    key: StudyKey,
    lesson: StoredLesson,
    tts: TtsPort | null,
  ): Promise<StudyLessonAudio> {
    const kept = await this.kept(key, lesson);
    const chars = speechOf(lesson.body).length;
    return {
      ready: kept !== null,
      url: kept ? audioUrl(key, lesson.node) : null,
      voice: tts?.voice ?? null,
      chars,
      estimateUsd: tts ? tts.priceOf(chars) : null,
    };
  }

  /** Makes the audio once (BR-4): a kept one is never paid again. */
  async make(
    key: StudyKey,
    lesson: StoredLesson,
    speaker: Speaker,
  ): Promise<StudyLessonAudio> {
    const { tts } = speaker;
    if (!tts) throw new AppError('STUDY_NO_VOICE', 'The provider has no voice');
    if (await this.kept(key, lesson)) return this.status(key, lesson, tts);
    const text = speechOf(lesson.body);
    const usd = tts.priceOf(text.length);
    await speaker.guard(usd);
    const audio = await tts.speak(text, speaker.signal);
    await speaker.record(usd, tts.model);
    const folder = this.folder(key);
    await mkdir(folder, { recursive: true });
    await writeFile(
      join(folder, `${fileStem(lesson)}.${audio.ext}`),
      audio.bytes,
    );
    return this.status(key, lesson, tts);
  }

  /** The kept file of the lesson's version, with its type; null when there is none. */
  async kept(
    key: StudyKey,
    lesson: StoredLesson,
  ): Promise<{ path: string; size: number; type: string } | null> {
    const folder = this.folder(key);
    const names = await readdir(folder).catch(() => [] as string[]);
    const node = `${hash(lesson.node)}.`;
    const stem = fileStem(lesson);
    for (const stale of names.filter(
      (name) => name.startsWith(node) && !name.startsWith(`${stem}.`),
    ))
      await rm(join(folder, stale), { force: true });
    const name = names.find((one) => one.startsWith(`${stem}.`));
    if (!name) return null;
    const path = join(folder, name);
    const type = name.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav';
    return { path, size: (await stat(path)).size, type };
  }

  private folder(key: StudyKey): string {
    return join(this.dir, hash(key.person), hash(key.topic));
  }
}

/** `<node>.<version>`: the version is the lesson's creation, so a new lesson is a new file. */
const fileStem = (lesson: StoredLesson): string =>
  `${hash(lesson.node)}.${hash(lesson.createdAt)}`;

export const audioUrl = (key: StudyKey, node: string): string =>
  `/api/v1/topics/${encodeURIComponent(key.topic)}/study/lessons/${encodeURIComponent(node)}/audio/file`;
