import { z } from 'zod';
import {
  STUDY_DEVICES,
  STUDY_SESSION_MINUTES,
  studyBlockSchema,
  studyPlannedSchema,
} from './study-plan.js';

/**
 * KBC-207: one course grid per person, outside every collection (D1), with disciplines that
 * may become goals of collections, their exams and deliveries, and a plan across them all.
 */

export const STUDY_DISCIPLINE_STATUSES = ['done', 'current', 'future'] as const;
export const studyDisciplineStatusSchema = z.enum(STUDY_DISCIPLINE_STATUSES);
export type StudyDisciplineStatus = z.infer<typeof studyDisciplineStatusSchema>;

export const STUDY_DEADLINE_KINDS = ['exam', 'delivery'] as const;

/** The most disciplines a grid holds (a long course has about 60). */
export const STUDY_COURSE_MAX_DISCIPLINES = 80;
export const STUDY_COURSE_MAX_SEMESTER = 20;

/** A day of the calendar (AAAA-MM-DD): 2026-02-31 or 2026-13-01 are refused. */
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u, 'not a date (AAAA-MM-DD)')
  .refine((date) => {
    const time = Date.parse(`${date}T00:00:00.000Z`);
    return (
      !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === date
    );
  }, 'not a day of the calendar');

/** BR-3: an exam or a delivery of a discipline. */
export const studyDeadlineSchema = z.object({
  kind: z.enum(STUDY_DEADLINE_KINDS),
  date: day,
  title: z.string().trim().max(120).default(''),
});
export type StudyDeadline = z.infer<typeof studyDeadlineSchema>;

/** A discipline as the person confirms it; `key` names it inside the grid (prerequisites). */
export const studyDisciplineInputSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]{1,40}$/u),
  name: z.string().trim().min(1).max(120),
  semester: z.number().int().min(1).max(STUDY_COURSE_MAX_SEMESTER),
  status: studyDisciplineStatusSchema,
  /** The keys of the disciplines it builds on (BR-2). */
  requires: z.array(z.string()).max(20).default([]),
  /** The collection it is studied in, when linked (BR-1). */
  topic: z.string().min(1).max(200).nullable().default(null),
  /** BR-4: its share of the time. */
  weight: z.number().int().min(1).max(3).default(1),
  deadlines: z.array(studyDeadlineSchema).max(20).default([]),
});
export type StudyDisciplineInput = z.infer<typeof studyDisciplineInputSchema>;

/** The grid as it is saved: keys unique, prerequisites among them and never itself. */
export const studyCourseInputSchema = z
  .object({
    name: z.string().trim().max(120).default(''),
    /** The semester the person is in now (D2). */
    semester: z.number().int().min(1).max(STUDY_COURSE_MAX_SEMESTER),
    disciplines: z
      .array(studyDisciplineInputSchema)
      .max(STUDY_COURSE_MAX_DISCIPLINES),
    /** The week's blocks for the plan across goals (KBC-206's blocks). */
    blocks: z.array(studyBlockSchema).max(14).default([]),
  })
  .superRefine((course, ctx) => {
    const keys = new Set<string>();
    const topics = new Set<string>();
    for (const one of course.disciplines) {
      if (keys.has(one.key))
        ctx.addIssue({ code: 'custom', message: `repeated key ${one.key}` });
      keys.add(one.key);
      // One goal per person and collection (D1): one discipline per collection.
      if (one.topic !== null && topics.has(one.topic))
        ctx.addIssue({
          code: 'custom',
          message: `${one.topic} is linked to two disciplines`,
        });
      if (one.topic !== null) topics.add(one.topic);
    }
    for (const one of course.disciplines) {
      const unknown = one.requires.filter(
        (need) => need === one.key || !keys.has(need),
      );
      if (unknown.length > 0)
        ctx.addIssue({
          code: 'custom',
          message: `${one.key} requires unknown disciplines ${unknown.join(', ')}`,
        });
    }
  });
export type StudyCourseInput = z.infer<typeof studyCourseInputSchema>;

/** BR-5: a linked collection the person no longer sees leaves the plan. */
export const STUDY_COURSE_ACCESS = ['ok', 'removed'] as const;

export const studyDisciplineSchema = studyDisciplineInputSchema.extend({
  topicTitle: z.string().nullable(),
  access: z.enum(STUDY_COURSE_ACCESS).nullable(),
  /** The goal of the linked collection exists (it is made on linking). */
  goal: z.boolean(),
});
export type StudyDiscipline = z.infer<typeof studyDisciplineSchema>;

/** A collection the person sees today, offered for linking. */
export const studyCourseTopicSchema = z.object({
  slug: z.string(),
  title: z.string(),
});

export const studyCourseSchema = z.object({
  course: z
    .object({
      name: z.string(),
      semester: z.number().int(),
      disciplines: z.array(studyDisciplineSchema),
      blocks: z.array(studyBlockSchema),
      updatedAt: z.string(),
    })
    .nullable(),
  topics: z.array(studyCourseTopicSchema),
});
export type StudyCourse = z.infer<typeof studyCourseSchema>;

/** A PDF read (E2): its text stays on the server for a while; the cost shows before the AI. */
export const studyCourseReadingSchema = z.object({
  id: z.string(),
  pages: z.number().int().nonnegative(),
  /** US$ upper bound of reading it; 0 when nothing is paid per token. */
  estimateUsd: z.number().nonnegative(),
});
export type StudyCourseReading = z.infer<typeof studyCourseReadingSchema>;

export const studyCourseProposalQuerySchema = z.object({
  semester: z.number().int().min(1).max(STUDY_COURSE_MAX_SEMESTER),
});

/** What the AI read, for the person to confirm (AC-1): nothing is saved yet. */
export const studyCourseProposalSchema = z.object({
  disciplines: z.array(studyDisciplineInputSchema),
});
export type StudyCourseProposal = z.infer<typeof studyCourseProposalSchema>;

export const studyCoursePlanQuerySchema = z.object({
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
export type StudyCoursePlanQuery = z.infer<typeof studyCoursePlanQuerySchema>;

/** A deadline in the plan: covered by the goal's share of the blocks until it, or by how much not. */
export const studyCourseDeadlineSchema = studyDeadlineSchema.extend({
  /** Null for a discipline with no collection: there is nothing to measure. */
  covered: z.boolean().nullable(),
  missingMinutes: z.number().int().nonnegative(),
});

/** BR-4: one goal's share of the week and its deadlines. */
export const studyCourseGoalSchema = z.object({
  key: z.string(),
  name: z.string(),
  topic: z.string().nullable(),
  weight: z.number().int(),
  /** Minutes of this week's blocks that are its share (0 without a collection). */
  minutes: z.number().int().nonnegative(),
  access: z.enum(STUDY_COURSE_ACCESS).nullable(),
  deadlines: z.array(studyCourseDeadlineSchema),
});

export const studyCoursePlanSchema = z.object({
  /** The activity for now, in the collection chosen (KBC-206's), or none. */
  activity: studyPlannedSchema
    .extend({
      topic: z.string(),
      topicTitle: z.string(),
      discipline: z.string(),
    })
    .nullable(),
  available: z.number().int().nonnegative(),
  goals: z.array(studyCourseGoalSchema),
});
export type StudyCoursePlan = z.infer<typeof studyCoursePlanSchema>;
