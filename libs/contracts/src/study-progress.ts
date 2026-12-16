import { z } from 'zod';

/**
 * Mastery and progress (KBC-205): each subject's state comes from evidence recorded where the
 * fact happened (an exercise corrected, a card reviewed, the tutor, the diagnostic, by hand),
 * and the panel shows, per line of the goal card, how many of its subjects the person does alone.
 */

/** BR-1: new, building (right with help), autonomous (right alone), transferred (new case). */
export const STUDY_MASTERY = [
  'new',
  'building',
  'autonomous',
  'transferred',
] as const;
export const studyMasterySchema = z.enum(STUDY_MASTERY);
export type StudyMastery = z.infer<typeof studyMasterySchema>;

/** Where a piece of evidence came from. */
export const STUDY_EVIDENCE_KINDS = [
  'activity',
  'card',
  'tutor',
  'check',
  'diagnostic',
  'external',
] as const;
export const studyEvidenceKindSchema = z.enum(STUDY_EVIDENCE_KINDS);
export type StudyEvidenceKind = z.infer<typeof studyEvidenceKindSchema>;

/** How the answer was given: with help, alone, or on a new case with the choice explained. */
export const STUDY_SUPPORTS = ['with', 'alone', 'transfer'] as const;
export const studySupportSchema = z.enum(STUDY_SUPPORTS);
export type StudySupport = z.infer<typeof studySupportSchema>;

export const studyEvidenceSchema = z.object({
  kind: studyEvidenceKindSchema,
  right: z.boolean(),
  support: studySupportSchema,
  at: z.string(),
  /** A short note: the person's own words for an external record. */
  note: z.string().max(500).nullable(),
});
export type StudyEvidence = z.infer<typeof studyEvidenceSchema>;

/** Why a subject counts as known without lessons: the diagnostic, the tutor or the path. */
export const STUDY_KNOWN_FROM = ['diagnostic', 'tutor', 'path'] as const;
export type StudyKnownFrom = (typeof STUDY_KNOWN_FROM)[number];

export const studyProgressSubjectSchema = z.object({
  node: z.string(),
  name: z.string(),
  mastery: studyMasterySchema,
  /** BR-5: the person set it by hand ("ajustado por você"). */
  adjusted: z.boolean(),
  knownFrom: z.enum(STUDY_KNOWN_FROM).nullable(),
  /** BR-3: the diagnostic found a wrong answer and nothing right since. */
  fragile: z.boolean(),
  last: studyEvidenceSchema.nullable(),
});
export type StudyProgressSubject = z.infer<typeof studyProgressSubjectSchema>;

export const studyProgressGoalSchema = z.object({
  /** The goal card's line, counted from 1. */
  line: z.number().int().positive(),
  text: z.string(),
  /** Subjects of the line (from the path) at autonomous or above. */
  reached: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  subjects: z.array(z.string()),
  /** BR-6: a practice the AI cannot watch; evidence comes from outside. */
  external: z.boolean(),
  /** The person's own records for the line (BR-6), newest first. */
  records: z.array(studyEvidenceSchema),
});
export type StudyProgressGoal = z.infer<typeof studyProgressGoalSchema>;

/** BR-5 and BR-6: a state set by hand, or a record of a practice done outside. */
export const studyProgressAdjustSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mastery'),
    node: z.string().min(1).max(200),
    mastery: studyMasterySchema,
  }),
  z.object({ kind: z.literal('clear'), node: z.string().min(1).max(200) }),
  z.object({
    kind: z.literal('external'),
    line: z.number().int().positive(),
    note: z.string().trim().min(1).max(500),
  }),
]);
export type StudyProgressAdjust = z.infer<typeof studyProgressAdjustSchema>;

/** FR-2: the initial diagnostic, one question at a time; keys stay on the server. */
export const studyDiagnosticSchema = z.object({
  total: z.number().int().min(1).max(15),
  /** The question to answer now, counted from 1; null once finished. */
  current: z.number().int().min(1).max(15).nullable(),
  question: z.string().nullable(),
  subject: z.string().nullable(),
  /** Once finished: the subjects found known and those found fragile. */
  known: z.array(z.string()),
  fragile: z.array(z.string()),
});
export type StudyDiagnostic = z.infer<typeof studyDiagnosticSchema>;

export const studyDiagnosticAnswerSchema = z.object({
  /** The question answered, as the page showed it (1-based): a page left behind is refused. */
  question: z.number().int().min(1).max(15),
  answer: z.string().trim().min(1).max(4000),
});
export type StudyDiagnosticAnswer = z.infer<typeof studyDiagnosticAnswerSchema>;

export const studyProgressSchema = z.object({
  goals: z.array(studyProgressGoalSchema),
  subjects: z.array(studyProgressSubjectSchema),
  diagnostic: studyDiagnosticSchema.nullable(),
});
export type StudyProgress = z.infer<typeof studyProgressSchema>;
