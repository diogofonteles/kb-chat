import {
  studyCardCheckRequestSchema,
  studyCardCheckSchema,
  studyCardInputSchema,
  studyCardPatchSchema,
  studyCardsSchema,
  studyGradeRequestSchema,
  studyReviewCardSchema,
  studyReviewSchema,
  studySyncRequestSchema,
  studySyncSchema,
} from '@kb-chat/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../app-error.js';
import { viewerOf } from '../auth/index.js';
import { levelViewOf } from '../access-levels/index.js';
import {
  STUDY_ACCESS,
  keyOf,
  topicParams,
  type Typed,
  type Wiring,
} from './study-http.js';

/** Spaced review's routes (KBC-203): the queue, the cards, a grade, the tutor's reading. */
export function registerReview(typed: Typed, wiring: Wiring): void {
  registerQueue(typed, wiring);
  registerList(typed, wiring);
  registerCreate(typed, wiring);
  registerPatch(typed, wiring);
  registerDelete(typed, wiring);
  registerGrade(typed, wiring);
  registerSync(typed, wiring);
  registerCheck(typed, wiring);
}

/** KBC-208 D2: the answers a device kept while offline, applied once each, in order. */
function registerSync(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/reviews/sync',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: topicParams,
        body: studySyncRequestSchema,
        response: { 200: studySyncSchema },
      },
    },
    (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      refuseOtherPerson(request, request.body.person);
      return wiring.service.reviews.sync(
        keyOf(request, topic),
        levelViewOf(request, topic),
        request.body.answers,
      );
    },
  );
}

/**
 * AC-9: a device keeps answers for the person who gave them; sent under anyone else's session
 * (another account, a master acting as someone) they are refused and stay on the device.
 */
function refuseOtherPerson(request: FastifyRequest, person: string): void {
  const viewer = viewerOf(request);
  if (viewer.actor || viewer.person.email.toLowerCase() !== person)
    throw new AppError(
      'STUDY_SYNC_OTHER_PERSON',
      'These answers belong to another person',
    );
}

const cardParams = topicParams.extend({
  id: z.coerce.number().int().positive(),
});

function registerQueue(typed: Typed, wiring: Wiring): void {
  typed.get(
    '/api/v1/topics/:topic/study/review',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: topicParams, response: { 200: studyReviewSchema } },
    },
    (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return wiring.service.reviews.queue(
        keyOf(request, topic),
        levelViewOf(request, topic),
      );
    },
  );
}

function registerList(typed: Typed, wiring: Wiring): void {
  const { service } = wiring;
  typed.get(
    '/api/v1/topics/:topic/study/cards',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: topicParams, response: { 200: studyCardsSchema } },
    },
    async (request) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return {
        cards: await service.reviews.all(
          keyOf(request, topic),
          levelViewOf(request, topic),
        ),
      };
    },
  );
}

function registerCreate(typed: Typed, wiring: Wiring): void {
  const { service } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/cards',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: topicParams,
        body: studyCardInputSchema,
        response: { 201: studyReviewCardSchema },
      },
    },
    async (request, reply) => {
      const { topic } = request.params;
      wiring.refuseWhenHidden(request, topic);
      const card = service.reviews.create(keyOf(request, topic), request.body);
      return reply.code(201).send(card);
    },
  );
}

function registerPatch(typed: Typed, wiring: Wiring): void {
  const { service } = wiring;
  typed.patch(
    '/api/v1/topics/:topic/study/cards/:id',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: cardParams,
        body: studyCardPatchSchema,
        response: { 200: studyReviewCardSchema },
      },
    },
    (request) => {
      const { topic, id } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return service.reviews.patch(
        keyOf(request, topic),
        { id, view: levelViewOf(request, topic) },
        request.body,
      );
    },
  );
}

function registerDelete(typed: Typed, wiring: Wiring): void {
  const { service } = wiring;
  typed.delete(
    '/api/v1/topics/:topic/study/cards/:id',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: cardParams, response: { 204: z.undefined() } },
    },
    async (request, reply) => {
      const { topic, id } = request.params;
      wiring.refuseWhenHidden(request, topic);
      await service.reviews.remove(keyOf(request, topic), {
        id,
        view: levelViewOf(request, topic),
      });
      return reply.code(204).send();
    },
  );
}

function registerGrade(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/cards/:id/review',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: cardParams,
        body: studyGradeRequestSchema,
        response: { 200: studyReviewCardSchema },
      },
    },
    (request) => {
      const { topic, id } = request.params;
      wiring.refuseWhenHidden(request, topic);
      return wiring.service.reviews.grade(
        keyOf(request, topic),
        { id, view: levelViewOf(request, topic) },
        request.body.grade,
      );
    },
  );
}

function registerCheck(typed: Typed, wiring: Wiring): void {
  typed.post(
    '/api/v1/topics/:topic/study/cards/:id/check',
    {
      config: wiring.aiConfig,
      schema: {
        params: cardParams,
        body: studyCardCheckRequestSchema,
        response: { 200: studyCardCheckSchema },
      },
    },
    (request, reply) => {
      const { topic, id } = request.params;
      const turn = wiring.turnOf(request, reply, topic);
      return wiring.service.reviews.check(
        keyOf(request, topic),
        { id, answer: request.body.answer },
        turn,
      );
    },
  );
}
