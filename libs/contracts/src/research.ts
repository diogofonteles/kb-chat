import { z } from 'zod';
import { authorshipSchema, genreSchema } from './facets.js';
import { documentRefSchema } from './search.js';
import { answerMediaSchema, trackPassageSchema } from './track-citations.js';
import { pageCitationSchema } from './page-citations.js';
import {
  sweepCoverageSchema,
  sweepCursorSchema,
  sweepProgressSchema,
} from './sweep.js';

/**
 * A numbered source: [n] in the answer text points to sources[n - 1]. Its authorship
 * (KBC-020) is optional: turns saved before it have none and render without a badge. A
 * track of the collection (KBC-099, ADR 0035 §6) adds `media` and the cited `passages`, in
 * the order the answer cites them; older turns have neither and render as before. Its text
 * kind (`genre`, from the catalog) is optional too: it names the source under its title.
 */
export const answerSourceSchema = documentRefSchema.extend({
  n: z.number().int().positive(),
  authorship: authorshipSchema.optional(),
  author: z.string().optional(),
  genre: genreSchema.optional(),
  media: answerMediaSchema.optional(),
  passages: z.array(trackPassageSchema).max(50).optional(),
  /** A paged text's cited pages or slides (KBC-199), in the order the answer cites them. */
  pages: z.array(pageCitationSchema).max(50).optional(),
});
export type AnswerSource = z.infer<typeof answerSourceSchema>;

/** Previous turns sent with a follow-up (KBC-008 BR-4): the text only, never the documents read. */
export const MAX_HISTORY_TURNS = 20;

export const researchTurnSchema = z.object({
  question: z.string().min(1).max(2000),
  answer: z.string().max(20_000),
});
export type ResearchTurn = z.infer<typeof researchTurnSchema>;

/**
 * How hard the agent researches (KBC-011): `fast` uses the provider's fast model and a
 * short step budget with a focused answer; `deep` uses the deep model and the full budget;
 * `exhaustive` (KBC-017, ADR 0013) uses the deep model with a much larger budget, paging
 * through the whole collection, and ends with a coverage line.
 */
export const RESEARCH_PROFILES = ['fast', 'deep', 'exhaustive'] as const;
export const researchProfileSchema = z.enum(RESEARCH_PROFILES);
export type ResearchProfile = z.infer<typeof researchProfileSchema>;

/** The profiles that have a model of their own in Settings (KBC-011). */
export const MODEL_PROFILES = ['fast', 'deep'] as const;
export type ModelProfile = (typeof MODEL_PROFILES)[number];

/** Whose model a research profile runs on: the exhaustive one uses the deep model (KBC-017 BR-3). */
export const modelProfileOf = (profile: ResearchProfile): ModelProfile =>
  profile === 'fast' ? 'fast' : 'deep';

/**
 * `conversationId` and `turnId` (KBC-029, both or neither): the server records the turn in
 * that conversation as it runs, and the turn goes on when the page goes away. `sweep`
 * (KBC-030): "Continuar varredura" of an exhaustive turn, from its cursor.
 */
export const researchRequestSchema = z
  .strictObject({
    question: z.string().trim().min(1).max(2000),
    history: z.array(researchTurnSchema).max(MAX_HISTORY_TURNS).default([]),
    profile: researchProfileSchema.default('fast'),
    conversationId: z.uuid().optional(),
    turnId: z.uuid().optional(),
    sweep: sweepCursorSchema.optional(),
  })
  .superRefine((request, ctx) => {
    if (
      (request.conversationId === undefined) !==
      (request.turnId === undefined)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'conversationId and turnId go together',
      });
    if (request.sweep && request.profile !== 'exhaustive')
      ctx.addIssue({
        code: 'custom',
        message: 'a sweep cursor goes with the exhaustive profile',
      });
  });
export type ResearchRequest = z.input<typeof researchRequestSchema>;

/** The wall-clock ceiling of a recorded research turn (KBC-029): past it, it is stopped. */
export const RESEARCH_TURN_MAX_MINUTES = 60;

/** What the agent is doing, shown as a discreet line while it works (ADR 0006). */
export const researchStepSchema = z.object({
  /**
   * `deepen`: the fast pass was not enough and the deep profile takes over (ADR 0009);
   * `delegate`: the exhaustive orchestrator handed tasks to sub-researchers (ADR 0014,
   * superseded by ADR 0021; kept so older streams stay valid); `sweep`: the exhaustive
   * orchestrator planned the app's sweep (KBC-030).
   */
  kind: z.enum([
    'search',
    'subjects',
    'read',
    'related',
    'deepen',
    'delegate',
    'sweep',
  ]),
  /** Short pt-BR description, e.g. "Buscando “cinco princípios ocultos”". */
  text: z.string(),
  /** The document a `read` step read (titles repeat in a collection). */
  document: z.string().optional(),
  /** The sub-researcher that took the step (ADR 0014); absent for the main agent. */
  agent: z.number().int().positive().optional(),
});
export type ResearchStep = z.infer<typeof researchStepSchema>;

/** How a research turn was paid: per token (cost shown, daily cap) or by a subscription (KBC-007 BR-2). */
export const researchBillingSchema = z.enum([
  'per-token',
  'subscription',
  /** US$ 0 with free models (KBC-022). */
  'free',
]);
export type ResearchBilling = z.infer<typeof researchBillingSchema>;

/**
 * Who paid a research turn (KBC-022): an AI the administrator lends (the house plan, or the
 * owner's Claude subscription, KBC-024, or his ChatGPT one, KBC-027), or the person's own.
 */
export const researchPlanSchema = z.enum([
  'house',
  'app-subscription',
  'app-chatgpt-subscription',
  'own',
]);
export type ResearchPlan = z.infer<typeof researchPlanSchema>;

/** Which model call a piece of answer text came from (KBC-011): one segment per call. */
const segmentSchema = z.number().int().nonnegative();

/**
 * Server-sent events of POST /topics/:topic/research (one JSON object per `data:` line).
 * `start` comes first, with the model and billing of the turn (so a stopped turn is saved
 * with them); `sources` repeats the full list whenever the agent meets new documents; [n] in the text
 * points to the source numbered n. Text streams at once as `token`s of a segment; when the
 * model call that wrote a segment turns out to call tools, `retract` takes that segment back
 * out of the answer (it was the agent thinking aloud, ADR 0009).
 */
export const researchEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    model: z.string(),
    billing: researchBillingSchema,
  }),
  z.object({ type: z.literal('step'), step: researchStepSchema }),
  z.object({
    type: z.literal('sources'),
    sources: z.array(answerSourceSchema),
  }),
  z.object({
    type: z.literal('token'),
    text: z.string(),
    segment: segmentSchema,
  }),
  z.object({ type: z.literal('retract'), segment: segmentSchema }),
  /** The exhaustive sweep's estimate and progress (KBC-030). */
  z.object({ type: z.literal('sweep'), sweep: sweepProgressSchema }),
  z.object({
    type: z.literal('done'),
    usd: z.number().nonnegative(),
    billing: researchBillingSchema,
    model: z.string(),
    interrupted: z.boolean(),
    steps: z.number().int().nonnegative(),
    /** True when a fast turn escalated to the deep profile; `model` is then the deep one. */
    escalated: z.boolean().optional(),
    /** Who paid (KBC-022); absent from runners that do not know. */
    plan: researchPlanSchema.optional(),
    /** House plan: researches left today. */
    remaining: z.number().int().nonnegative().optional(),
    /** Exhaustive sweep (KBC-030): the coverage the app measured. */
    coverage: sweepCoverageSchema.optional(),
    /** Exhaustive sweep that did not finish: where "Continuar varredura" resumes. */
    sweep: sweepCursorSchema.optional(),
  }),
  z.object({
    type: z.literal('error'),
    code: z.string(),
    /** HOUSE_QUOTA_EXHAUSTED: the person's researches a day (KBC-022), for the message. */
    limit: z.number().int().nonnegative().optional(),
  }),
]);
export type ResearchEvent = z.infer<typeof researchEventSchema>;
