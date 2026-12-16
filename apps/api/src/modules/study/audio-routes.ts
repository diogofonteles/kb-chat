import { createReadStream } from 'node:fs';
import { studyLessonAudioSchema } from '@kb-chat/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../app-error.js';
import type { StoredLesson, StudyKey } from '../../ports/study-store.js';
import { levelViewOf } from '../access-levels/index.js';
import { parseRange } from '../media/index.js';
import { isNodeId } from './study-map.js';
import type { Speaker, StudyAudio } from './study-audio.js';
import {
  STUDY_ACCESS,
  keyOf,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** KBC-208 FR-3: where audio is kept and the person's voice and spend. */
export interface AudioWiring {
  readonly audio: StudyAudio;
  readonly speakerOf: (principal: string, signal: AbortSignal) => Speaker;
}

export const LESSON_AUDIO = '/api/v1/topics/:topic/study/lessons/:node/audio';

const params = topicParams.extend({
  node: z.string().refine(isNodeId, 'not a subject id'),
});
type Params = z.infer<typeof params>;

/** The lesson the person may read, as kept (refuses a hidden collection or no lesson). */
type LessonOf = (
  request: FastifyRequest,
  at: Params,
) => Promise<{ key: StudyKey; lesson: StoredLesson }>;

/** "Ouvir esta aula": its state and cost, making it, and the file the player plays. */
export function registerAudio(
  typed: Typed,
  wiring: Wiring,
  options: AudioWiring,
): void {
  const lessonOf: LessonOf = (request, { topic, node }) => {
    wiring.refuseWhenHidden(request, topic);
    const key = keyOf(request, topic);
    return wiring.service
      .keptLesson(key, node, levelViewOf(request, topic))
      .then((lesson) => ({ key, lesson }));
  };
  const speaker = (request: FastifyRequest, reply?: FastifyReply) =>
    options.speakerOf(request.viewer?.principal ?? '', abortOf(reply));
  registerState(typed, {
    lessonOf,
    speaker,
    audio: options.audio,
    aiConfig: wiring.aiConfig,
  });
  registerFile(typed, { lessonOf, audio: options.audio });
}

interface StateWiring {
  readonly lessonOf: LessonOf;
  readonly speaker: (request: FastifyRequest, reply?: FastifyReply) => Speaker;
  readonly audio: StudyAudio;
  readonly aiConfig: Wiring['aiConfig'];
}

const audioSchema = { params, response: { 200: studyLessonAudioSchema } };

function registerState(typed: Typed, at: StateWiring): void {
  const { lessonOf, speaker, audio } = at;
  typed.get(
    LESSON_AUDIO,
    { config: { access: STUDY_ACCESS }, schema: audioSchema },
    async (request) => {
      const { key, lesson } = await lessonOf(request, request.params);
      return audio.status(key, lesson, speaker(request).tts);
    },
  );
  typed.post(
    LESSON_AUDIO,
    { config: at.aiConfig, schema: audioSchema },
    async (request, reply) => {
      const { key, lesson } = await lessonOf(request, request.params);
      return audio.make(key, lesson, speaker(request, reply));
    },
  );
}

function registerFile(
  typed: Typed,
  at: {
    readonly lessonOf: LessonOf;
    readonly audio: StudyAudio;
  },
): void {
  typed.get(
    `${LESSON_AUDIO}/file`,
    { config: { access: STUDY_ACCESS }, schema: { params } },
    async (request, reply) => {
      const { key, lesson } = await at.lessonOf(request, request.params);
      const file = await at.audio.kept(key, lesson);
      if (!file) throw new AppError('NOT_FOUND', 'No audio for this lesson');
      return sendFile(request, reply, file);
    },
  );
}

/** The file with HTTP Range: the player seeks, and Safari asks for ranges (ADR 0022 §5). */
function sendFile(
  request: FastifyRequest,
  reply: FastifyReply,
  file: { path: string; size: number; type: string },
) {
  const range = parseRange(request.headers.range, file.size);
  reply
    .header('content-type', file.type)
    .header('accept-ranges', 'bytes')
    .header('cache-control', 'private, no-store');
  if (range.kind === 'unsatisfiable')
    return reply
      .code(416)
      .header('content-range', `bytes */${file.size}`)
      .send();
  if (range.kind === 'full')
    return reply
      .header('content-length', file.size)
      .send(createReadStream(file.path));
  return reply
    .code(206)
    .header('content-range', `bytes ${range.start}-${range.end}/${file.size}`)
    .header('content-length', range.end - range.start + 1)
    .send(createReadStream(file.path, { start: range.start, end: range.end }));
}

/** Stops the provider's call when the person leaves before the answer. */
function abortOf(reply: FastifyReply | undefined): AbortSignal {
  const controller = new AbortController();
  reply?.raw.once('close', () => {
    if (!reply.raw.writableFinished) controller.abort();
  });
  return controller.signal;
}
