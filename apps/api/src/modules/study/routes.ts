import {
  studyCloseRequestSchema,
  studyCloseSchema,
  studyDraftRequestSchema,
  studyDraftSchema,
  studyGoalInputSchema,
  studyLessonSchema,
  studyStateSchema,
  topicSlugSchema,
  type ResearchEvent,
} from '@kb-chat/contracts';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyPluginAsync,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../app-error.js';
import type { ResearchRunnerPort } from '../../ports/research-runner.js';
import { levelViewOf } from '../access-levels/index.js';
import { principalOf, type RouteAccess } from '../auth/index.js';
import { isNodeId } from './study-map.js';
import type { StudyService, StudyTurn } from './study-service.js';

export interface StudyRouteOptions {
  readonly service: StudyService;
  /** The person's research runner (fast profile): their AI, cap, quota and ledger. */
  readonly runner: (principal: string) => ResearchRunnerPort;
  /** AI calls per minute per client (RESEARCH_RATE_LIMIT). */
  readonly ratePerMinute: number;
}

/** Study mode lives in "Pesquisa com IA" (KBC-200 D2: no permission of its own). */
const STUDY_ACCESS: RouteAccess = { topicParam: 'topic', feature: 'research' };

const topicParams = z.object({ topic: topicSlugSchema });
const lessonParams = topicParams.extend({
  node: z.string().refine(isNodeId, 'not a subject id'),
});

/** The study routes that run the person's AI (a master acting as them may not, KBC-060). */
export const STUDY_AI_ROUTES = [
  '/api/v1/topics/:topic/study/goal/draft',
  '/api/v1/topics/:topic/study/lessons/:node',
  '/api/v1/topics/:topic/study/lessons/:node/close',
] as const;

const keyOf = (request: FastifyRequest, topic: string) => ({
  person: principalOf(request),
  topic,
});

/** Aborts the AI call when the client goes away. */
function abortOnDisconnect(reply: FastifyReply): AbortSignal {
  const abort = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) abort.abort();
  });
  return abort.signal;
}

type Typed = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** What each group of routes needs: the service, the AI routes' config and the person's turn. */
interface Wiring {
  readonly service: StudyService;
  readonly aiConfig: {
    readonly access: RouteAccess;
    readonly rateLimit: object;
  };
  readonly turnOf: (
    request: FastifyRequest,
    reply: FastifyReply,
    topic: string,
  ) => StudyTurn;
}

/** Study mode (KBC-200, ADR 0043): a goal, the map's subjects, lessons and where one stopped. */
export const studyRoutes =
  (options: StudyRouteOptions): FastifyPluginAsync =>
  async (app) => {
    const typed = app.withTypeProvider<ZodTypeProvider>();
    const wiring: Wiring = {
      service: options.service,
      aiConfig: {
        access: STUDY_ACCESS,
        rateLimit: { max: options.ratePerMinute, timeWindow: '1 minute' },
      },
      turnOf: (request, reply, topic) => ({
        runner: options.runner(principalOf(request)),
        view: levelViewOf(request, topic),
        signal: abortOnDisconnect(reply),
      }),
    };
    registerState(typed, wiring);
    registerGoal(typed, wiring);
    registerGoalSave(typed, wiring);
    registerLessons(typed, wiring);
    registerLessonRun(typed, wiring);
    registerClose(typed, wiring);
    await Promise.resolve();
  };

function registerState(typed: Typed, { service }: Wiring): void {
  typed.get(
    '/api/v1/topics/:topic/study',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: topicParams, response: { 200: studyStateSchema } },
    },
    (request) => service.state(keyOf(request, request.params.topic)),
  );
  typed.delete(
    '/api/v1/topics/:topic/study/goal',
    { config: { access: STUDY_ACCESS }, schema: { params: topicParams } },
    async (request, reply) => {
      service.deleteGoal(keyOf(request, request.params.topic));
      return reply.status(204).send();
    },
  );
}

function registerGoal(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/goal/draft',
    {
      config: aiConfig,
      schema: {
        params: topicParams,
        body: studyDraftRequestSchema,
        response: { 200: studyDraftSchema },
      },
    },
    async (request, reply) => {
      const { topic } = request.params;
      const key = keyOf(request, topic);
      const turn = turnOf(request, reply, topic);
      return { card: await service.draft(key, request.body.answers, turn) };
    },
  );
}

function registerGoalSave(typed: Typed, { service }: Wiring): void {
  typed.put(
    '/api/v1/topics/:topic/study/goal',
    {
      config: { access: STUDY_ACCESS },
      schema: {
        params: topicParams,
        body: studyGoalInputSchema,
        response: { 200: studyStateSchema },
      },
    },
    (request) =>
      service.saveGoal(keyOf(request, request.params.topic), request.body),
  );
}

function registerLessons(typed: Typed, { service }: Wiring): void {
  typed.get(
    '/api/v1/topics/:topic/study/lessons/:node',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: lessonParams, response: { 200: studyLessonSchema } },
    },
    async (request) => {
      const { topic, node } = request.params;
      const view = levelViewOf(request, topic);
      const plan = await service.plan(keyOf(request, topic), node, view);
      if (plan.kind === 'generate')
        throw new AppError('NOT_FOUND', 'The lesson was not generated yet');
      return plan.lesson;
    },
  );
}

function registerLessonRun(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/lessons/:node',
    { config: aiConfig, schema: { params: lessonParams } },
    async (request, reply) => {
      const { topic, node } = request.params;
      const key = keyOf(request, topic);
      const plan = await service.plan(key, node, levelViewOf(request, topic));
      const send = openStream(reply);
      if (plan.kind !== 'generate') send(noCall());
      else
        await service.generate(key, plan, {
          ...turnOf(request, reply, topic),
          onEvent: send,
        });
      reply.raw.end();
    },
  );
}

function registerClose(typed: Typed, wiring: Wiring): void {
  const { service, aiConfig, turnOf } = wiring;
  typed.post(
    '/api/v1/topics/:topic/study/lessons/:node/close',
    {
      config: aiConfig,
      schema: {
        params: lessonParams,
        body: studyCloseRequestSchema,
        response: { 200: studyCloseSchema },
      },
    },
    (request, reply) => {
      const { topic, node } = request.params;
      const closing = { node, summary: request.body.summary };
      const turn = turnOf(request, reply, topic);
      return service.close(keyOf(request, topic), closing, turn);
    },
  );
}

/** A lesson already kept, or one with no material: done with nothing spent (BR-6, AC-4). */
const noCall = (): ResearchEvent => ({
  type: 'done',
  usd: 0,
  billing: 'free',
  model: '',
  interrupted: false,
  steps: 0,
});

function openStream(reply: FastifyReply): (event: ResearchEvent) => void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  return (event) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
}
