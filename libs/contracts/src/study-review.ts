import { z } from 'zod';
import { pageSpanSchema } from './page-citations.js';

/**
 * Spaced review (KBC-203): cards born of closed lessons and corrected errors, or written by the
 * person, scheduled by FSRS. A card's back is its answer: the page shows it once asked.
 */

export const STUDY_REVIEW_KINDS = [
  'short',
  'cloze',
  'open',
  'explain',
] as const;
export const studyReviewKindSchema = z.enum(STUDY_REVIEW_KINDS);
export type StudyReviewKind = z.infer<typeof studyReviewKindSchema>;

/** Corrected by the AI (BR-3): the person writes an answer; the others are graded by the person. */
export const STUDY_OPEN_KINDS: readonly StudyReviewKind[] = ['open', 'explain'];

export const STUDY_CARD_ORIGINS = ['lesson', 'error', 'own'] as const;
export type StudyCardOrigin = (typeof STUDY_CARD_ORIGINS)[number];

/** The four FSRS grades (BR-3). */
export const STUDY_GRADES = ['again', 'hard', 'good', 'easy'] as const;
export const studyGradeSchema = z.enum(STUDY_GRADES);
export type StudyGrade = z.infer<typeof studyGradeSchema>;

/** Where a card came from (BR-4): "Ver fonte" opens it at the page. */
export const studyCardSourceSchema = z.object({
  id: z.string(),
  title: z.string(),
  pages: pageSpanSchema.nullable(),
});
export type StudyCardSource = z.infer<typeof studyCardSourceSchema>;

export const studyReviewCardSchema = z.object({
  id: z.number().int().positive(),
  /** The subject it came from, or null for one of the person's own. */
  node: z.string().nullable(),
  subject: z.string(),
  kind: studyReviewKindSchema,
  origin: z.enum(STUDY_CARD_ORIGINS),
  front: z.string().max(4000),
  back: z.string().max(4000),
  source: studyCardSourceSchema.nullable(),
  due: z.string(),
  suspended: z.boolean(),
  reps: z.number().int().nonnegative(),
});
export type StudyReviewCard = z.infer<typeof studyReviewCardSchema>;

/** Today's queue (FR-2, BR-5): what is due, oldest first, and about how long it takes. */
export const studyReviewSchema = z.object({
  cards: z.array(studyReviewCardSchema),
  minutes: z.number().int().nonnegative(),
  examDate: z.string().nullable(),
});
export type StudyReview = z.infer<typeof studyReviewSchema>;

export const studyCardsSchema = z.object({
  cards: z.array(studyReviewCardSchema),
});

export const studyCardInputSchema = z.object({
  kind: studyReviewKindSchema,
  front: z.string().trim().min(1).max(4000),
  back: z.string().trim().min(1).max(4000),
});
export type StudyCardInput = z.infer<typeof studyCardInputSchema>;

export const studyCardPatchSchema = z
  .object({
    front: z.string().trim().min(1).max(4000),
    back: z.string().trim().min(1).max(4000),
    suspended: z.boolean(),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, 'nothing to change');
export type StudyCardPatch = z.infer<typeof studyCardPatchSchema>;

export const studyGradeRequestSchema = z.object({ grade: studyGradeSchema });

export const studyCardCheckRequestSchema = z.object({
  answer: z.string().trim().min(1).max(4000),
});

/** The tutor's reading of an open answer, and the grade it suggests (the person may change it). */
export const studyCardCheckSchema = z.object({
  score: z.number().min(0).max(1),
  comment: z.string(),
  suggested: studyGradeSchema,
});
export type StudyCardCheck = z.infer<typeof studyCardCheckSchema>;

/** The block on the study page (FR-2): how many cards are due and about how long. */
export const studyReviewSummarySchema = z.object({
  due: z.number().int().nonnegative(),
  minutes: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export type StudyReviewSummary = z.infer<typeof studyReviewSummarySchema>;

/** KBC-208 D2: at most this many answers given offline are sent in one request. */
export const STUDY_SYNC_MAX = 200;

/** A grade given with no network: its id is made on the device, `at` is when it was given. */
export const studyOfflineAnswerSchema = z.object({
  id: z.uuid(),
  card: z.number().int().positive(),
  grade: studyGradeSchema,
  at: z.iso.datetime({ offset: true }),
});
export type StudyOfflineAnswer = z.infer<typeof studyOfflineAnswerSchema>;

export const studySyncRequestSchema = z.object({
  /** Whose answers (their e-mail, lower case): a session of anyone else is refused (AC-9). */
  person: z.string().trim().toLowerCase().min(3).max(320),
  answers: z.array(studyOfflineAnswerSchema).min(1).max(STUDY_SYNC_MAX),
});

/**
 * Why an answer was not applied: its card was deleted meanwhile (AC-5), or it is still there
 * but out of the person's level today (it may be answered again when it comes back).
 */
export const STUDY_SYNC_SKIPS = ['card_removed', 'card_hidden'] as const;
export type StudySyncSkip = (typeof STUDY_SYNC_SKIPS)[number];

/**
 * What the server did with the answers (BR-2): applied in the order given, an id it has
 * already seen counted as `already` and never graded again (AC-4).
 */
export const studySyncSchema = z.object({
  applied: z.number().int().nonnegative(),
  already: z.number().int().nonnegative(),
  skipped: z.array(
    z.object({
      id: z.string(),
      card: z.number().int().positive(),
      reason: z.enum(STUDY_SYNC_SKIPS),
    }),
  ),
});
export type StudySync = z.infer<typeof studySyncSchema>;
