import { z } from 'zod';

/** KBC-206 BR-2: where the person studies now. */
export const STUDY_DEVICES = ['phone', 'desktop'] as const;
export type StudyDevice = (typeof STUDY_DEVICES)[number];

/** BR-2 (with AC-1's 10 min): the times offered at the start of a session; none is "livre". */
export const STUDY_SESSION_MINUTES = [5, 10, 15, 30, 60] as const;

/** BR-1: one block of the week, as "seg a sex, 30 min no celular". Days: 0 = Sunday … 6. */
export const studyBlockSchema = z.object({
  days: z
    .array(z.number().int().min(0).max(6))
    .min(1)
    .max(7)
    .refine((days) => new Set(days).size === days.length, 'repeated day'),
  minutes: z.number().int().min(5).max(600),
  device: z.enum(STUDY_DEVICES),
});
export type StudyBlock = z.infer<typeof studyBlockSchema>;

/** BR-1, BR-3: the week's blocks and the weight of each goal line (1 to 3, 1 by default). */
export const studyAvailabilitySchema = z.object({
  blocks: z.array(studyBlockSchema).max(14),
  weights: z.record(
    z.string().regex(/^\d{1,2}$/u),
    z.number().int().min(1).max(3),
  ),
});
export type StudyAvailability = z.infer<typeof studyAvailabilitySchema>;

/** BR-4: the kinds of activity the plan offers, shortest first. */
export const STUDY_PLAN_KINDS = [
  'cards',
  'quick',
  'short_lesson',
  'exercise',
  'lesson',
  'interleaved',
  'case',
] as const;
export type StudyPlanKind = (typeof STUDY_PLAN_KINDS)[number];

/** Why this activity, now (BR-3). */
export const STUDY_PLAN_REASONS = [
  'reviews_due',
  'exam_close',
  'goal_weight',
  'next_on_path',
  'nothing_left',
] as const;
export type StudyPlanReason = (typeof STUDY_PLAN_REASONS)[number];

/** FR-2: the one activity that fits the time and the device, with its estimate. */
export const studyPlannedSchema = z.object({
  kind: z.enum(STUDY_PLAN_KINDS),
  node: z.string().nullable(),
  name: z.string().nullable(),
  minutes: z.number().int().nonnegative(),
  reason: z.enum(STUDY_PLAN_REASONS),
  /** For cards: how many of the due ones fit. */
  cards: z.number().int().nonnegative().nullable(),
});
export type StudyPlanned = z.infer<typeof studyPlannedSchema>;

/** FR-3, BR-5: this week against its plan, and what the replanning did. */
export const studyWeekSchema = z.object({
  /** Minutes the blocks offer this week. */
  available: z.number().int().nonnegative(),
  planned: z.array(z.string()),
  done: z.array(z.string()),
  postponed: z.array(z.string()),
  cut: z.array(z.string()),
  /** Whether what is left fits before the exam; `null` without an exam date. */
  examCovered: z.boolean().nullable(),
  examDate: z.string().nullable(),
});
export type StudyWeek = z.infer<typeof studyWeekSchema>;

/** BR-6: the minutes each kind takes the person, from their history. */
export const studyEstimatesSchema = z.record(
  z.enum(STUDY_PLAN_KINDS),
  z.number().nonnegative(),
);
export type StudyEstimates = z.infer<typeof studyEstimatesSchema>;

export const studyPlanSchema = z.object({
  activity: studyPlannedSchema.nullable(),
  week: studyWeekSchema,
  availability: studyAvailabilitySchema,
  estimates: studyEstimatesSchema,
});
export type StudyPlan = z.infer<typeof studyPlanSchema>;

export const studyPlanQuerySchema = z.object({
  minutes: z.coerce
    .number()
    .int()
    .refine(
      (n) => (STUDY_SESSION_MINUTES as readonly number[]).includes(n),
      'not a session length',
    )
    .optional(),
  device: z.enum(STUDY_DEVICES).default('desktop'),
});
export type StudyPlanQuery = z.infer<typeof studyPlanQuerySchema>;

/** BR-6: the bounds of a measured activity: 3 s (one card) to 4 h. */
export const STUDY_TIMING_MIN = 0.05;
export const STUDY_TIMING_MAX = 240;

/** BR-6: how long one activity took, measured on the page (cards: per card). */
export const studyTimingSchema = z.object({
  kind: z.enum(STUDY_PLAN_KINDS),
  minutes: z.number().min(STUDY_TIMING_MIN).max(STUDY_TIMING_MAX),
});
export type StudyTiming = z.infer<typeof studyTimingSchema>;
