import {
  studyCloseRequestSchema,
  studyCloseSchema,
  studyDraftRequestSchema,
  studyDraftSchema,
  studyGoalInputSchema,
  studyLessonSchema,
  studyHiddenRequestSchema,
  studyStateSchema,
  type ResearchEvent,
} from '@kb-chat/contracts';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../app-error.js';
import type { ResearchRunnerPort } from '../../ports/research-runner.js';
import { levelViewOf } from '../access-levels/index.js';
import { principalOf, viewerOf, type RouteAccess } from '../auth/index.js';
import { registerPath } from './path-routes.js';
import { registerPractice } from './practice-routes.js';
import { registerReview } from './review-routes.js';
import { registerPlan } from './plan-routes.js';
import {
  COURSE_PROPOSAL,
  COURSE_READINGS,
  registerCourse,
  type CourseWiring,
} from './course-routes.js';
import { registerProgress } from './progress-routes.js';
import {
  LESSON_AUDIO,
  registerAudio,
  type AudioWiring,
} from './audio-routes.js';
import { registerTutor } from './tutor-routes.js';
import {
  abortOnDisconnect,
  keyOf,
  openStream,
  topicParams,
  type Typed,
  type Wiring,
  STUDY_ACCESS,
} from './study-http.js';
import { isNodeId } from './study-map.js';
import type { StudyService } from './study-service.js';

export interface StudyRouteOptions {
  readonly service: StudyService;
  /** The person's research runner (fast profile): their AI, cap, quota and ledger. */
  readonly runner: (principal: string) => ResearchRunnerPort;
  /** AI calls per minute per client (RESEARCH_RATE_LIMIT). */
  readonly ratePerMinute: number;
  /** The course grid's AI and collections (KBC-207). */
  readonly course: CourseWiring;
  /** A lesson read aloud with the person's voice (KBC-208). */
  readonly audio: AudioWiring;
}

/** A master hides study mode from a collection (D2). */
const MASTER_ACCESS: RouteAccess = { ...STUDY_ACCESS, master: true };

const lessonParams = topicParams.extend({
  node: z.string().refine(isNodeId, 'not a subject id'),
});

/** The study routes that run the person's AI (a master acting as them may not, KBC-060). */
export const STUDY_AI_ROUTES = [
  '/api/v1/topics/:topic/study/goal/draft',
  '/api/v1/topics/:topic/study/lessons/:node',
  '/api/v1/topics/:topic/study/lessons/:node/close',
  '/api/v1/topics/:topic/study/path',
  '/api/v1/topics/:topic/study/lessons/:node/answers',
  '/api/v1/topics/:topic/study/lessons/:node/more',
  '/api/v1/topics/:topic/study/interleaved',
  '/api/v1/topics/:topic/study/interleaved/answers',
  '/api/v1/topics/:topic/study/cards/:id/check',
  LESSON_AUDIO,
  '/api/v1/topics/:topic/study/tutor/:node',
  '/api/v1/topics/:topic/study/tutor/:node/know',
  '/api/v1/topics/:topic/study/diagnostic',
  '/api/v1/topics/:topic/study/diagnostic/answers',
  COURSE_READINGS,
  COURSE_PROPOSAL,
] as const;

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
      turnOf: turnFor(options),
      refuseWhenHidden: (request, topic) =>
        refuseWhenHidden(options.service, request, topic),
    };
    registerState(typed, wiring);
    registerGoal(typed, wiring);
    registerGoalSave(typed, wiring);
    registerLessons(typed, wiring);
    registerLessonRun(typed, wiring);
    registerClose(typed, wiring);
    registerHidden(typed, wiring);
    registerPath(typed, wiring);
    registerPractice(typed, wiring);
    registerReview(typed, wiring);
    registerTutor(typed, wiring);
    registerProgress(typed, wiring);
    registerPlan(typed, wiring);
    registerCourse(typed, wiring, options.course);
    registerAudio(typed, wiring, options.audio);
    await Promise.resolve();
  };

/** The person's turn: refused when study mode is hidden or no AI is set up. */
function turnFor(options: StudyRouteOptions): Wiring['turnOf'] {
  return (request, reply, topic) => {
    refuseWhenHidden(options.service, request, topic);
    const runner = options.runner(principalOf(request));
    if (!runner.configured())
      throw new AppError('LLM_NOT_CONFIGURED', 'No AI provider configured');
    return {
      runner,
      view: levelViewOf(request, topic),
      signal: abortOnDisconnect(reply),
      log: request.log,
    };
  };
}

function registerState(typed: Typed, wiring: Wiring): void {
  const { service } = wiring;
  typed.get(
    '/api/v1/topics/:topic/study',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: topicParams, response: { 200: studyStateSchema } },
    },
    (request) => {
      const { topic } = request.params;
      // Hidden from members (D2): they learn only that it is off.
      if (hiddenFor(service, request, topic)) return HIDDEN_STATE;
      return service.state(keyOf(request, topic), levelViewOf(request, topic));
    },
  );

  typed.delete(
    '/api/v1/topics/:topic/study/goal',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: topicParams, response: { 204: z.undefined() } },
    },
    async (request, reply) => {
      refuseWhenHidden(service, request, request.params.topic);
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
    (request) => {
      const { topic } = request.params;
      refuseWhenHidden(service, request, topic);
      const view = levelViewOf(request, topic);
      return service.saveGoal(keyOf(request, topic), request.body, view);
    },
  );
}

function registerLessons(typed: Typed, wiring: Wiring): void {
  const { service } = wiring;
  typed.get(
    '/api/v1/topics/:topic/study/lessons/:node',
    {
      config: { access: STUDY_ACCESS },
      schema: { params: lessonParams, response: { 200: studyLessonSchema } },
    },
    async (request) => {
      const { topic, node } = request.params;
      refuseWhenHidden(service, request, topic);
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
      const turn =
        plan.kind === 'generate' ? turnOf(request, reply, topic) : null;
      const send = openStream(reply);
      try {
        if (plan.kind !== 'generate' || !turn) send(noCall());
        else await service.generate(key, plan, { ...turn, onEvent: send });
      } catch (err) {
        request.log.warn({ err }, 'study lesson failed');
        send({ type: 'error', code: 'INTERNAL' });
      } finally {
        reply.raw.end();
      }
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

function registerHidden(typed: Typed, { service }: Wiring): void {
  typed.put(
    '/api/v1/topics/:topic/study/hidden',
    {
      config: { access: MASTER_ACCESS },
      schema: {
        params: topicParams,
        body: studyHiddenRequestSchema,
        response: { 204: z.undefined() },
      },
    },
    async (request, reply) => {
      service.setHidden(request.params.topic, request.body.hidden);
      return reply.status(204).send();
    },
  );
}

/** Study mode a master hid from the collection: only masters may use it (D2). */
function hiddenFor(
  service: StudyService,
  request: FastifyRequest,
  topic: string,
): boolean {
  return service.hidden(topic) && viewerOf(request).person.role !== 'master';
}

/** What a member reads of a collection whose study mode is hidden. */
const HIDDEN_STATE = studyStateSchema.parse({
  goal: null,
  subjects: [],
  next: null,
  resume: null,
  mapMissing: false,
  hidden: true,
});

function refuseWhenHidden(
  service: StudyService,
  request: FastifyRequest,
  topic: string,
): void {
  if (hiddenFor(service, request, topic))
    throw new AppError('FORBIDDEN', 'Study mode is hidden in this collection');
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
