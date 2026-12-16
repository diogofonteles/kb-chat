import {
  studyCourseInputSchema,
  studyCoursePlanQuerySchema,
  studyCoursePlanSchema,
  studyCourseProposalQuerySchema,
  studyCourseProposalSchema,
  studyCourseReadingSchema,
  studyCourseSchema,
} from '@kb-chat/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../app-error.js';
import type { LlmPort } from '../../ports/llm.js';
import { levelViewOf } from '../access-levels/index.js';
import { canSee, principalOf, type RouteAccess } from '../auth/index.js';
import type { SpendService } from '../spend/index.js';
import type { CourseViewer } from './study-course-book.js';
import { abortOnDisconnect, type Typed, type Wiring } from './study-http.js';

/** The person's course grid (KBC-207): theirs only, outside every collection (D1, NFR-3). */
const COURSE_ACCESS = { feature: 'research' } as const satisfies RouteAccess;

/** The most bytes of a curriculum PDF (E1). */
export const COURSE_PDF_MAX_BYTES = 5 * 1024 * 1024;

export const COURSE_READINGS = '/api/v1/study/course/readings';
export const COURSE_PROPOSAL = '/api/v1/study/course/readings/:id/disciplines';

/** What the course routes need beyond study mode's wiring. */
export interface CourseWiring {
  /** The person's model and spend controls (D2): the AI that answers them in research. */
  readonly aiOf: (principal: string) => {
    readonly llm: LlmPort;
    readonly spend: SpendService;
  };
  /** Every collection, for the ones the person sees (linking, BR-5). */
  readonly topics: () => readonly { slug: string; title: string }[];
}

/** BR-5: what the person sees, decided by the request's own grants and levels. */
function viewerOf(request: FastifyRequest, course: CourseWiring): CourseViewer {
  const all = course.topics();
  const known = new Set(all.map((topic) => topic.slug));
  const sees = (topic: string) => known.has(topic) && canSee(request, topic);
  return {
    person: principalOf(request),
    sees,
    viewOf: (topic) => levelViewOf(request, topic),
    topics: () => all.filter((topic) => sees(topic.slug)),
  };
}

export function registerCourse(
  typed: Typed,
  wiring: Wiring,
  course: CourseWiring,
): void {
  registerGrid(typed, wiring, course);
  registerCoursePlan(typed, wiring, course);
  registerUpload(typed, wiring, course);
  registerProposal(typed, wiring, course);
}

function registerGrid(typed: Typed, wiring: Wiring, course: CourseWiring) {
  const { courses } = wiring.service;
  typed.get(
    '/api/v1/study/course',
    {
      config: { access: COURSE_ACCESS },
      schema: { response: { 200: studyCourseSchema } },
    },
    (request) => courses.course(viewerOf(request, course)),
  );
  typed.put(
    '/api/v1/study/course',
    {
      config: { access: COURSE_ACCESS },
      schema: {
        body: studyCourseInputSchema,
        response: { 200: studyCourseSchema },
      },
    },
    (request) => courses.save(viewerOf(request, course), request.body),
  );
}

/** FR-4: the plan across goals (no AI, NFR-1). */
function registerCoursePlan(
  typed: Typed,
  wiring: Wiring,
  course: CourseWiring,
) {
  const { courses } = wiring.service;
  typed.get(
    '/api/v1/study/course/plan',
    {
      config: { access: COURSE_ACCESS },
      schema: {
        querystring: studyCoursePlanQuerySchema,
        response: { 200: studyCoursePlanSchema },
      },
    },
    (request) => courses.plan(viewerOf(request, course), request.query),
  );
}

const aiAccess = (wiring: Wiring) => ({
  access: COURSE_ACCESS,
  rateLimit: wiring.aiConfig.rateLimit,
});

/** E2: the PDF's text first, with the cost; the AI reads it only when the person sends it. */
function registerUpload(typed: Typed, wiring: Wiring, course: CourseWiring) {
  const { courses } = wiring.service;
  typed.addContentTypeParser(
    'application/pdf',
    { parseAs: 'buffer', bodyLimit: COURSE_PDF_MAX_BYTES },
    (_request, body, done) => done(null, body),
  );
  typed.post(
    COURSE_READINGS,
    {
      config: aiAccess(wiring),
      bodyLimit: COURSE_PDF_MAX_BYTES,
      schema: { response: { 201: studyCourseReadingSchema } },
    },
    async (request, reply) => {
      if (!(request.body instanceof Buffer))
        throw new AppError(
          'VALIDATION_FAILED',
          'Send the PDF as application/pdf',
        );
      const person = principalOf(request);
      const reading = await courses.read(
        person,
        new Uint8Array(request.body),
        course.aiOf(person),
      );
      return reply.code(201).send(reading);
    },
  );
}

/** AC-1: the person's AI reads the disciplines of a PDF read before. */
function registerProposal(typed: Typed, wiring: Wiring, course: CourseWiring) {
  const { courses } = wiring.service;
  typed.post(
    COURSE_PROPOSAL,
    {
      config: aiAccess(wiring),
      schema: {
        params: z.object({ id: z.string().uuid() }),
        body: studyCourseProposalQuerySchema,
        response: { 200: studyCourseProposalSchema },
      },
    },
    (request, reply) => {
      const person = principalOf(request);
      return courses.propose(
        person,
        { id: request.params.id, semester: request.body.semester },
        { ...course.aiOf(person), signal: abortOnDisconnect(reply) },
      );
    },
  );
}
