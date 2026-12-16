import { z } from 'zod';
import { answerSourceSchema } from './research.js';

/**
 * A lesson's activities (KBC-202): what the person reads, a worked example, exercises to do and
 * the tutor's correction. The answer key never reaches the page (BR-3): only the correction,
 * which cites the collection, does.
 */

export const STUDY_ACTIVITY_KINDS = [
  'explanation',
  'worked_example',
  'faded_exercise',
  'open_exercise',
  'multiple_choice',
  'case',
  'retrieval',
] as const;
export const studyActivityKindSchema = z.enum(STUDY_ACTIVITY_KINDS);
export type StudyActivityKind = z.infer<typeof studyActivityKindSchema>;

/** The kinds the person answers (the others are read). */
export const STUDY_EXERCISE_KINDS: readonly StudyActivityKind[] = [
  'faded_exercise',
  'open_exercise',
  'multiple_choice',
  'case',
  'retrieval',
];

/** One activity as the page shows it: no answer key. */
export const studyActivitySchema = z.object({
  /** Its place in the lesson, which answers refer to. */
  id: z.number().int().nonnegative(),
  kind: studyActivityKindSchema,
  body: z.string().max(8000),
});
export type StudyActivity = z.infer<typeof studyActivitySchema>;

/** How a wrong answer went wrong (BR-4): used later by reviews and diagnosis. */
export const STUDY_ERROR_KINDS = [
  'distraction',
  'concept_gap',
  'transfer_failure',
] as const;
export const studyErrorKindSchema = z.enum(STUDY_ERROR_KINDS);
export type StudyErrorKind = z.infer<typeof studyErrorKindSchema>;

export const studyAnswerRequestSchema = z.object({
  activity: z.number().int().nonnegative(),
  answer: z.string().trim().min(1).max(4000),
});

/** The tutor's correction of an answer (FR-2): a grade, why, the source and the error's kind. */
export const studyCorrectionSchema = z.object({
  activity: z.number().int().nonnegative(),
  answer: z.string(),
  /** From 0 (wrong) to 1 (right). */
  score: z.number().min(0).max(1),
  comment: z.string(),
  errorKind: studyErrorKindSchema.nullable(),
  sources: z.array(answerSourceSchema).max(50),
  at: z.string(),
});
export type StudyCorrection = z.infer<typeof studyCorrectionSchema>;

/** "Explique de outro jeito", "mais um exemplo", "mais difícil" (BR-5). */
export const STUDY_MORE_KINDS = [
  'another_way',
  'another_example',
  'harder',
] as const;
export const studyMoreRequestSchema = z.object({
  kind: z.enum(STUDY_MORE_KINDS),
});
export type StudyMoreKind = (typeof STUDY_MORE_KINDS)[number];

/** A list of exercises from several studied subjects, mixed and unlabelled (FR-4, BR-6). */
export const studyInterleavedSchema = z.object({
  /** Two related subjects studied: the list may be asked for. */
  offered: z.boolean(),
  activities: z.array(studyActivitySchema).max(20),
  /** What the list's exercises cite. */
  sources: z.array(answerSourceSchema).max(50).default([]),
  corrections: z.array(studyCorrectionSchema),
});
export type StudyInterleaved = z.infer<typeof studyInterleavedSchema>;
