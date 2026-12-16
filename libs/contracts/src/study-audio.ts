import { z } from 'zod';

/**
 * KBC-208 FR-3: a lesson read aloud. The voice comes from the person's AI provider when it
 * has one (D3): OpenAI or Gemini; `fake` only in tests and the stub server.
 */
export const STUDY_VOICES = ['openai', 'gemini', 'fake'] as const;
export const studyVoiceSchema = z.enum(STUDY_VOICES);
export type StudyVoice = z.infer<typeof studyVoiceSchema>;

/** Where a lesson's audio stands: kept (play it, no new cost) or what making it would cost. */
export const studyLessonAudioSchema = z.object({
  ready: z.boolean(),
  /** The file to play, once kept (BR-4). */
  url: z.string().nullable(),
  /** The provider's voice; null when the provider in use has none (AC-7). */
  voice: studyVoiceSchema.nullable(),
  /** The characters read aloud. */
  chars: z.number().int().nonnegative(),
  /** What making it costs at most (0: free); null when there is no voice. */
  estimateUsd: z.number().min(0).nullable(),
});
export type StudyLessonAudio = z.infer<typeof studyLessonAudioSchema>;
