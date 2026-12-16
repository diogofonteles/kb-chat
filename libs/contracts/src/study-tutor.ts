import { z } from 'zod';
import { studyErrorKindSchema } from './study-activities.js';
import { answerSourceSchema } from './research.js';

/**
 * The tutor beside a lesson (KBC-204): one conversation per person, collection and subject, where
 * the person switches between the tutor and plain research (BR-6). The server, not the prompt alone,
 * keeps the hints before the solution (BR-1) and the reason when the strategy changes (BR-3).
 */

export const STUDY_TUTOR_MODES = ['tutor', 'research'] as const;
export const studyTutorModeSchema = z.enum(STUDY_TUTOR_MODES);
export type StudyTutorMode = z.infer<typeof studyTutorModeSchema>;

/** What a tutor message does: the page labels it ("Pista 1 de 2", "Desvio: Enzimas"…). */
export const STUDY_TUTOR_STRATEGIES = [
  'hint',
  'question',
  'explanation',
  'detour',
  'cases',
  'solution',
  'answer',
  'check',
] as const;
export const studyTutorStrategySchema = z.enum(STUDY_TUTOR_STRATEGIES);
export type StudyTutorStrategy = z.infer<typeof studyTutorStrategySchema>;

/** A short detour to a prerequisite of the path (BR-2), open until the tutor brings the person back. */
export const studyTutorDetourSchema = z.object({
  node: z.string(),
  name: z.string(),
});
export type StudyTutorDetour = z.infer<typeof studyTutorDetourSchema>;

export const studyTutorMessageSchema = z.object({
  id: z.number().int().positive(),
  role: z.enum(['person', 'tutor']),
  mode: studyTutorModeSchema,
  text: z.string(),
  /** Only on the tutor's messages in tutor mode. */
  strategy: studyTutorStrategySchema.nullable(),
  /** How the attempt answered by this message went wrong (FR-2, kept for KBC-205). */
  errorKind: studyErrorKindSchema.nullable(),
  /** BR-3: one sentence saying why the strategy changed. */
  reason: z.string().nullable(),
  detour: studyTutorDetourSchema.nullable(),
  /** What the message cites (BR-5), as a research answer does. */
  sources: z.array(answerSourceSchema),
  at: z.string(),
});
export type StudyTutorMessage = z.infer<typeof studyTutorMessageSchema>;

/** "Já sei isso" (BR-4): the questions asked so far, one at a time; the keys stay on the server. */
export const studyTutorCheckSchema = z.object({
  total: z.number().int().min(1).max(3),
  /** The question being answered, from 1. */
  current: z.number().int().min(1).max(3),
});
export type StudyTutorCheck = z.infer<typeof studyTutorCheckSchema>;

export const studyTutorThreadSchema = z.object({
  node: z.string(),
  name: z.string(),
  messages: z.array(studyTutorMessageSchema),
  /** Hints given since the last attempt that was right (BR-1: the solution after two). */
  hints: z.number().int().nonnegative(),
  detour: studyTutorDetourSchema.nullable(),
  check: studyTutorCheckSchema.nullable(),
  /** The subject was proved known ("dominado", BR-4). */
  mastered: z.boolean(),
});
export type StudyTutorThread = z.infer<typeof studyTutorThreadSchema>;

export const studyTutorAskSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  mode: studyTutorModeSchema,
  /** The person asked for the solution (BR-1). */
  solution: z.boolean().default(false),
});
export type StudyTutorAsk = z.infer<typeof studyTutorAskSchema>;
