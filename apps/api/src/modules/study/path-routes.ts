import {
  studyPathChangesRequestSchema,
  studyPathEditRequestSchema,
  studyPathSchema,
  type ResearchEvent,
  type StudyPath,
} from '@kb-chat/contracts';
import type { FastifyRequest } from 'fastify';
import { AppError } from '../../app-error.js';
import { levelViewOf } from '../access-levels/index.js';
import {
  keyOf,
  openStream,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** The study path's routes (KBC-201): make it, edit it, take in the collection's changes. */
export function registerPath(typed: Typed, wiring: Wiring): void {
  registerPathRun(typed, wiring);
  registerPathEdit(typed, wiring);
  registerPathChanges(typed, wiring);
}

/** An error as the stream says it: the AppError's code, or INTERNAL. */
const errorEvent = (err: unknown): ResearchEvent => ({
  type: 'error',
  code: err instanceof AppError ? err.code : 'INTERNAL',
});

/** The turn's own error event is the only one the page gets (M5). */
function oneError(
  send: (event: ResearchEvent) => void,
): (event: ResearchEvent) => void {
  let failed = false;
  return (event) => {
    if (event.type === 'error' && failed) return;
    if (event.type === 'error') failed = true;
    send(event);
  };
}

function registerPathRun(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/path',
    { config: aiConfig, schema: { params: topicParams } },
    async (request, reply) => {
      const { topic } = request.params;
      const key = keyOf(request, topic);
      const goal = service.goal(key);
      if (!goal) throw new AppError('NOT_FOUND', 'No study goal');
      const turn = turnOf(request, reply, topic);
      const plan = await service.paths.plan(key, goal, turn.view);
      const send = oneError(openStream(reply));
      try {
        const kept = await service.paths.generate(key, plan, {
          ...turn,
          onEvent: send,
        });
        if (!kept) send({ type: 'error', code: 'STUDY_PATH_EMPTY' });
      } catch (err) {
        request.log.warn({ err }, 'study path failed');
        send(errorEvent(err));
      } finally {
        reply.raw.end();
      }
    },
  );
}

/** The path as the person sees it after a write. */
async function pathAfter(
  wiring: Wiring,
  request: FastifyRequest,
  topic: string,
): Promise<StudyPath> {
  const key = keyOf(request, topic);
  const path = await wiring.service.paths.view(
    key,
    levelViewOf(request, topic),
    wiring.service.studied(key),
  );
  if (!path) throw new AppError('NOT_FOUND', 'No study path');
  return path;
}

function registerPathEdit(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/path/edits',
    {
      config: { access: wiring.aiConfig.access },
      schema: {
        params: topicParams,
        body: studyPathEditRequestSchema,
        response: { 200: studyPathSchema },
      },
    },
    (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      wiring.service.paths.edit(keyOf(request, topic), request.body.edit);
      return pathAfter(wiring, request, topic);
    },
  );
}

function registerPathChanges(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/path/changes',
    {
      config: { access: wiring.aiConfig.access },
      schema: {
        params: topicParams,
        body: studyPathChangesRequestSchema,
        response: { 200: studyPathSchema },
      },
    },
    async (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      await wiring.service.paths.settle(
        keyOf(request, topic),
        request.body.action,
        levelViewOf(request, topic),
      );
      return pathAfter(wiring, request, topic);
    },
  );
}
