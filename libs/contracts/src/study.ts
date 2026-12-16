import { z } from 'zod';
import { answerSourceSchema } from './research.js';
import {
  studyActivitySchema,
  studyCorrectionSchema,
  studyInterleavedSchema,
} from './study-activities.js';
import { studyReviewSummarySchema } from './study-review.js';
import { studyPathSchema } from './study-path.js';

/**
 * Study mode (KBC-200, ADR 0043): one person's goal for one collection, the subjects of the
 * collection map (ADR 0039), the lessons generated for them and where the person stopped.
 */

/** The purpose questions (FR-2): what for, by when, where the person starts, what material there is. */
export const STUDY_QUESTIONS = [
  'purpose',
  'deadline',
  'start',
  'materials',
] as const;
export type StudyQuestion = (typeof STUDY_QUESTIONS)[number];

export const studyAnswersSchema = z.object({
  purpose: z.string().trim().min(1).max(500),
  deadline: z.string().trim().max(200).default(''),
  start: z.string().trim().max(500).default(''),
  materials: z.string().trim().max(500).default(''),
  /** KBC-203 BR-6: the exam's day (AAAA-MM-DD), if there is one; reviews come before it. */
  examDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/u)
    .or(z.literal(''))
    .default(''),
});
export type StudyAnswers = z.infer<typeof studyAnswersSchema>;

/** A goal card: 3 to 8 "Vou conseguir…" lines (FR-2). */
export const STUDY_CARD_MIN = 3;
export const STUDY_CARD_MAX = 8;
export const studyCardSchema = z
  .array(z.string().trim().min(1).max(300))
  .min(STUDY_CARD_MIN)
  .max(STUDY_CARD_MAX);

export const studyDraftRequestSchema = z.object({
  answers: studyAnswersSchema,
});
export const studyDraftSchema = z.object({ card: studyCardSchema });
export type StudyDraft = z.infer<typeof studyDraftSchema>;

export const studyGoalInputSchema = z.object({
  answers: studyAnswersSchema,
  card: studyCardSchema,
});
export type StudyGoalInput = z.infer<typeof studyGoalInputSchema>;

export const studyGoalSchema = studyGoalInputSchema.extend({
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StudyGoal = z.infer<typeof studyGoalSchema>;

/** A subject of the map's tree, in the tree's order (depth first, siblings by name). */
export const studySubjectSchema = z.object({
  node: z.string().min(1).max(200),
  name: z.string(),
  description: z.string(),
  depth: z.number().int().min(0),
  studied: z.boolean(),
});
export type StudySubject = z.infer<typeof studySubjectSchema>;

/** first/continue/done: the map's order (KBC-200); unlocked: the path's order (KBC-201 FR-4). */
export const STUDY_NEXT_REASONS = [
  'first',
  'continue',
  'done',
  'unlocked',
] as const;
export const studyNextSchema = z.object({
  node: z.string(),
  name: z.string(),
  reason: z.enum(STUDY_NEXT_REASONS),
});
export type StudyNext = z.infer<typeof studyNextSchema>;

export const studyResumeSchema = z.object({
  node: z.string(),
  name: z.string(),
  nextStep: z.string(),
  at: z.string(),
});
export type StudyResume = z.infer<typeof studyResumeSchema>;

export const studyStateSchema = z.object({
  goal: studyGoalSchema.nullable(),
  subjects: z.array(studySubjectSchema),
  next: studyNextSchema.nullable(),
  resume: studyResumeSchema.nullable(),
  /** The collection has no map yet (ADR 0039): no subjects to study. */
  mapMissing: z.boolean(),
  /** A master hid study mode from the collection (D2): only masters may use it. */
  hidden: z.boolean().default(false),
  /** The study path (KBC-201), once made; absent from a state written before it. */
  path: studyPathSchema.nullable().default(null),
  /** KBC-202 FR-4: the interleaved list, offered after two related subjects. */
  interleaved: studyInterleavedSchema.default({
    offered: false,
    activities: [],
    sources: [],
    corrections: [],
  }),
  /** KBC-203 FR-2: the cards due today. */
  review: studyReviewSummarySchema.default({ due: 0, minutes: 0, total: 0 }),
});
export type StudyState = z.infer<typeof studyStateSchema>;

export const studyHiddenRequestSchema = z.object({ hidden: z.boolean() });

/** A lesson (FR-4): text with [n@p.N] citations, and the sources it numbers. */
export const studyLessonSchema = z.object({
  node: z.string(),
  name: z.string(),
  /** `insufficient`: the subject has too little visible text; the body says what is missing. */
  status: z.enum(['ready', 'insufficient']),
  body: z.string().max(40_000),
  sources: z.array(answerSourceSchema).max(50),
  costUsd: z.number().min(0).nullable(),
  createdAt: z.string(),
  /** KBC-202: the lesson's activities in the order to do them (BR-1); empty for older lessons. */
  activities: z.array(studyActivitySchema).max(40).default([]),
  /** The person's corrected answers, by activity. */
  corrections: z.array(studyCorrectionSchema).default([]),
});
export type StudyLesson = z.infer<typeof studyLessonSchema>;

export const studyCloseRequestSchema = z.object({
  summary: z.string().trim().min(1).max(2000),
});
export const studyCloseSchema = z.object({
  comment: z.string(),
  nextStep: z.string(),
});
export type StudyClose = z.infer<typeof studyCloseSchema>;

/** What marks the tutor's own explanation in a lesson (BR-3): never cited, shown apart. */
export const TUTOR_MARK = 'Explicação do tutor:';
