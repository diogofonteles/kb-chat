import {
  studyTutorAskSchema,
  studyTutorThreadSchema,
} from '@kb-chat/contracts';
import { z } from 'zod';
import { levelViewOf } from '../access-levels/index.js';
import { isNodeId } from './study-map.js';
import {
  STUDY_ACCESS,
  keyOf,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** The tutor beside a lesson (KBC-204): its conversation, a message, "Já sei isso". */
export function registerTutor(typed: Typed, wiring: Wiring): void {
  registerThread(typed, wiring);
  registerAsk(typed, wiring);
  registerKnow(typed, wiring);
}

const tutorParams = topicParams.extend({
  node: z.string().refine(isNodeId, 'not a subject id'),
});

function registerThread(typed: Typed, wiring: Wiring): void {
  typed.get(
    '/api/v1/topics/:topic/study/tutor/:node',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: tutorParams,
        response: { 200: studyTutorThreadSchema },
      },
    },
    (request) => {
      const { topic, node } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return wiring.service.tutor.thread(
        keyOf(request, topic),
        node,
        levelViewOf(request, topic),
      );
    },
  );
}

function registerAsk(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/tutor/:node',
    {
      config: aiConfig,
      schema: {
        params: tutorParams,
        body: studyTutorAskSchema,
        response: { 200: studyTutorThreadSchema },
      },
    },
    (request, reply) => {
      const { topic, node } = request.params;
      const turn = turnOf(request, reply, topic);
      return service.tutor.ask(
        keyOf(request, topic),
        { node, ask: request.body },
        turn,
      );
    },
  );
}

function registerKnow(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/tutor/:node/know',
    {
      config: aiConfig,
      schema: {
        params: tutorParams,
        response: { 200: studyTutorThreadSchema },
      },
    },
    (request, reply) => {
      const { topic, node } = request.params;
      const turn = turnOf(request, reply, topic);
      return service.tutor.know(keyOf(request, topic), node, turn);
    },
  );
}
