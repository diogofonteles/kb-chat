import {
  studyAvailabilitySchema,
  studyPlanQuerySchema,
  studyPlanSchema,
  studyTimingSchema,
} from '@kb-chat/contracts';
import { z } from 'zod';
import { levelViewOf } from '../access-levels/index.js';
import {
  STUDY_ACCESS,
  keyOf,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** The plan by time and device (KBC-206): the plan, the week's availability, timings. */
export function registerPlan(typed: Typed, wiring: Wiring): void {
  registerRead(typed, wiring);
  registerAvailability(typed, wiring);
  registerTiming(typed, wiring);
}

function registerRead(typed: Typed, wiring: Wiring): void {
  typed.get(
    '/api/v1/topics/:topic/study/plan',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: topicParams,
        querystring: studyPlanQuerySchema,
        response: { 200: studyPlanSchema },
      },
    },
    (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return wiring.service.plans.plan(
        keyOf(request, topic),
        request.query,
        levelViewOf(request, topic),
      );
    },
  );
}

function registerAvailability(typed: Typed, wiring: Wiring): void {
  typed.put(
    '/api/v1/topics/:topic/study/availability',
    {
      config: { access: wiring.aiConfig.access },
      schema: {
        params: topicParams,
        body: studyAvailabilitySchema,
        response: { 204: z.undefined() },
      },
    },
    (request, reply) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      wiring.service.plans.saveAvailability(
        keyOf(request, topic),
        request.body,
      );
      return reply.code(204).send();
    },
  );
}

function registerTiming(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/timings',
    {
      config: { access: wiring.aiConfig.access },
      schema: {
        params: topicParams,
        body: studyTimingSchema,
        response: { 204: z.undefined() },
      },
    },
    (request, reply) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      wiring.service.plans.addTiming(keyOf(request, topic), request.body);
      return reply.code(204).send();
    },
  );
}
