import { topicSlugSchema, type ResearchEvent } from '@kb-chat/contracts';
import type {
  FastifyBaseLogger,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { principalOf, type RouteAccess } from '../auth/index.js';
import type { StudyService, StudyTurn } from './study-service.js';

/** What study mode's routes share (KBC-200, KBC-201). */

/** Study mode is research's: who may research a collection may study it. */
export const STUDY_ACCESS = {
  topicParam: 'topic',
  feature: 'research',
} as const satisfies RouteAccess;

export const topicParams = z.object({ topic: topicSlugSchema });

export const keyOf = (request: FastifyRequest, topic: string) => ({
  person: principalOf(request),
  topic,
});

/** Aborts the AI call when the client goes away. */
export function abortOnDisconnect(reply: FastifyReply): AbortSignal {
  const abort = new AbortController();
  reply.raw.on('close', () => {
    if (!reply.raw.writableFinished) abort.abort();
  });
  return abort.signal;
}

export type Typed = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  ZodTypeProvider
>;

/** What each group of routes needs: the service, the AI routes' config and the person's turn. */
export interface Wiring {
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
  /** Refuses a write when a master hid study mode here (D2). */
  readonly refuseWhenHidden: (request: FastifyRequest, topic: string) => void;
}

/** Opens the reply as a stream of research events. */
export function openStream(
  reply: FastifyReply,
): (event: ResearchEvent) => void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  return (event) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
}
