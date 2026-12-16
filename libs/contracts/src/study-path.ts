import { z } from 'zod';

/**
 * The study path (KBC-201): the goal's subjects in order, each with what it needs first, the
 * depth the goal's purpose asks for and the goal lines it serves. The person's edits win over
 * any generation (BR-5).
 */

export const STUDY_DEPTHS = [
  'essential',
  'intermediate',
  'deep',
  'optional',
] as const;
export type StudyDepth = (typeof STUDY_DEPTHS)[number];

/** Where the path came from (BR-1): the syllabus sent, the collection map or the AI alone. */
export const STUDY_PATH_ORIGINS = ['syllabus', 'map', 'ai'] as const;
export const studyPathOriginSchema = z.enum(STUDY_PATH_ORIGINS);
export type StudyPathOrigin = z.infer<typeof studyPathOriginSchema>;

const nodeSchema = z.string().min(1).max(200);

/** One subject of the path as generated. */
export const studyPathItemSchema = z.object({
  node: nodeSchema,
  name: z.string().min(1).max(300),
  depth: z.enum(STUDY_DEPTHS),
  requires: z.array(nodeSchema).max(50),
  /** The goal card's lines it serves, counted from 1. */
  goals: z.array(z.number().int().positive()).max(8),
});
export type StudyPathItem = z.infer<typeof studyPathItemSchema>;

/** One edit of the person's (FR-3), kept and replayed over every generation. */
export const studyPathEditSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('remove'), node: nodeSchema }),
  z.object({ kind: z.literal('known'), node: nodeSchema, value: z.boolean() }),
  z.object({
    kind: z.literal('move'),
    node: nodeSchema,
    to: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal('depth'),
    node: nodeSchema,
    depth: z.enum(STUDY_DEPTHS),
  }),
  z.object({
    kind: z.literal('requires'),
    node: nodeSchema,
    requires: z.array(nodeSchema).max(50),
  }),
  z.object({ kind: z.literal('merge'), node: nodeSchema, into: nodeSchema }),
]);
export type StudyPathEdit = z.infer<typeof studyPathEditSchema>;

export const studyPathEditRequestSchema = z.object({
  edit: studyPathEditSchema,
});

/**
 * What the path keeps of the person's choices: their edits, and the collection's subjects they
 * accepted (BR-6), so that a new generation keeps both (BR-5). Only the API writes `add`.
 */
export const studyPathStoredEditSchema = z.union([
  studyPathEditSchema,
  z.object({
    kind: z.literal('add'),
    node: nodeSchema,
    name: z.string().min(1).max(300),
  }),
]);
export type StudyPathStoredEdit = z.infer<typeof studyPathStoredEditSchema>;

/** A subject of the path as the person sees it. */
export const studyPathEntrySchema = studyPathItemSchema.extend({
  known: z.boolean(),
  studied: z.boolean(),
  /** Every subject it needs is studied or known. */
  unlocked: z.boolean(),
});
export type StudyPathEntry = z.infer<typeof studyPathEntrySchema>;

/** The collection changed since the path was made (BR-6): proposals, never applied alone. */
export const studyPathChangesSchema = z.object({
  newDocs: z.number().int().positive(),
  suggestions: z.array(z.object({ node: nodeSchema, name: z.string() })),
});
export type StudyPathChanges = z.infer<typeof studyPathChangesSchema>;

export const studyPathSchema = z.object({
  origin: studyPathOriginSchema,
  generatedAt: z.string(),
  items: z.array(studyPathEntrySchema),
  changes: studyPathChangesSchema.nullable(),
});
export type StudyPath = z.infer<typeof studyPathSchema>;

export const studyPathChangesRequestSchema = z.object({
  action: z.enum(['accept', 'ignore']),
});
