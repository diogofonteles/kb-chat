import {
  studyAnswerRequestSchema,
  studyCorrectionSchema,
  studyMoreRequestSchema,
  type ResearchEvent,
} from '@kb-chat/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../app-error.js';
import { INTERLEAVED_NODE } from '../../ports/study-store.js';
import { levelViewOf } from '../access-levels/index.js';
import { isNodeId } from './study-map.js';
import {
  keyOf,
  openStream,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** Practice's routes (KBC-202): correct an answer, ask for more, the interleaved list. */
export function registerPractice(typed: Typed, wiring: Wiring): void {
  registerAnswer(typed, wiring);
  registerMore(typed, wiring);
  registerInterleave(typed, wiring);
  registerListAnswer(typed, wiring);
}

const lessonParams = topicParams.extend({
  node: z.string().refine(isNodeId, 'not a subject id'),
});

/** When a turn kept nothing, the page is told so; the turn's own error is told once. */
async function streamed(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (send: (event: ResearchEvent) => void) => Promise<boolean>,
): Promise<void> {
  const stream = openStream(reply);
  let failed = false;
  const send = (event: ResearchEvent) => {
    if (event.type === 'error' && failed) return;
    if (event.type === 'error') failed = true;
    stream(event);
  };
  try {
    if (!(await run(send))) send({ type: 'error', code: 'STUDY_EMPTY' });
  } catch (err) {
    request.log.warn({ err }, 'study practice failed');
    send({
      type: 'error',
      code: err instanceof AppError ? err.code : 'INTERNAL',
    });
  } finally {
    reply.raw.end();
  }
}

function registerAnswer(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/lessons/:node/answers',
    {
      config: aiConfig,
      schema: {
        params: lessonParams,
        body: studyAnswerRequestSchema,
        response: { 200: studyCorrectionSchema },
      },
    },
    (request, reply) => {
      const { topic, node } = request.params;
      const turn = turnOf(request, reply, topic);
      return service.practice.correct(
        keyOf(request, topic),
        { node, ...request.body },
        turn,
      );
    },
  );
}

function registerMore(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/lessons/:node/more',
    {
      config: aiConfig,
      schema: { params: lessonParams, body: studyMoreRequestSchema },
    },
    async (request, reply) => {
      const { topic, node } = request.params;
      const key = keyOf(request, topic);
      wiring.refuseWhenHidden(request, topic);
      if (!service.goal(key)) throw new AppError('NOT_FOUND', 'No study goal');
      // Refused before the stream opens, so the page gets the reason (a full lesson, BR-5).
      await service.practice.roomIn(key, node, levelViewOf(request, topic));
      const turn = turnOf(request, reply, topic);
      await streamed(request, reply, (send) =>
        service.practice.more(
          key,
          { node, kind: request.body.kind },
          { ...turn, onEvent: send },
        ),
      );
    },
  );
}

function registerInterleave(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/interleaved',
    { config: aiConfig, schema: { params: topicParams } },
    async (request, reply) => {
      const { topic } = request.params;
      const key = keyOf(request, topic);
      wiring.refuseWhenHidden(request, topic);
      // AC-5: refused before the AI is looked for, so the reason is the right one.
      await service.practice.requireOffered(key, levelViewOf(request, topic));
      const turn = turnOf(request, reply, topic);
      await streamed(request, reply, (send) =>
        service.practice.interleave(key, { ...turn, onEvent: send }),
      );
    },
  );
}

function registerListAnswer(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/interleaved/answers',
    {
      config: aiConfig,
      schema: {
        params: topicParams,
        body: studyAnswerRequestSchema,
        response: { 200: studyCorrectionSchema },
      },
    },
    (request, reply) => {
      const { topic } = request.params;
      const turn = turnOf(request, reply, topic);
      return service.practice.correct(
        keyOf(request, topic),
        { node: INTERLEAVED_NODE, ...request.body },
        turn,
      );
    },
  );
}
