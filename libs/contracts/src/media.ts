import { z } from 'zod';
import { transcriptTermListSchema } from './media-terms.js';
import { learnedSpanSchema } from './transcript-learning.js';
import { authorSchema, authorSlugSchema } from './authors.js';
import { TOPIC_TITLE_MAX, topicSlugSchema } from './topics.js';
import {
  contentLevelSchema,
  levelChoiceSchema,
  levelRefSchema,
} from './access-levels.js';
import { MAX_VOICES, voiceIndexSchema } from './voice-index.js';
import {
  voiceMatchSchema,
  voiceProfileJobSchema,
  voiceProfileSuggestionSchema,
} from './voice-prints.js';

/**
 * The media library (phase 2, ADR 0022): audio uploaded to a collection, converted by the
 * media worker and streamed to the player (ADR 0025).
 */

/** The largest single upload (KBC-035 scope): 4 GB. */
export const MEDIA_MAX_UPLOAD_BYTES = 4 * 1024 ** 3;

/** Each part of a resumable upload (KBC-035 FR-2): what a broken connection can cost. */
export const MEDIA_UPLOAD_PART_BYTES = 8 * 1024 ** 2;

/** A person's converted space, unless a master changed it (KBC-035 BR-1). */
export const MEDIA_DEFAULT_QUOTA_BYTES = 5 * 1024 ** 3;

/** What an hour of audio takes once converted, for the quota's estimate (FR-3). */
export const MEDIA_AUDIO_BYTES_PER_HOUR = 30 * 1024 ** 2;

/** The largest quota a master may give a person: a typo, not a real need. */
export const MEDIA_MAX_QUOTA_BYTES = 1024 ** 5;

/** Audio formats accepted for upload, by extension and the MIME types browsers send. */
export const MEDIA_UPLOAD_EXTENSIONS = [
  'mp3',
  'm4a',
  'wav',
  'flac',
  'ogg',
  'opus',
] as const;
/** Video files whose sound alone is kept (KBC-186): they enter as a recording. */
export const MEDIA_VIDEO_EXTENSIONS = [
  'mp4',
  'mov',
  'm4v',
  'webm',
  'mkv',
] as const;
export const MEDIA_UPLOAD_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/flac',
  'audio/x-flac',
  'audio/ogg',
  'audio/opus',
  'video/mp4',
  'video/quicktime',
  'video/x-m4v',
  'video/webm',
  'video/x-matroska',
  'application/octet-stream',
] as const;

/**
 * Who a media item is by (KBC-049): one of its collection's authors, or null for
 * "Outros autores" (no author informed).
 */
export const mediaAuthorSchema = authorSchema.nullable();
export type MediaAuthor = z.infer<typeof mediaAuthorSchema>;

export const mediaIdSchema = z.uuid();

/** Where a media item is: sent, waiting, being converted, playable or failed. */
export const MEDIA_STATUSES = [
  'uploading',
  'queued',
  'processing',
  'ready',
  'failed',
] as const;
export const mediaStatusSchema = z.enum(MEDIA_STATUSES);
export type MediaStatus = z.infer<typeof mediaStatusSchema>;

/**
 * Why a media item failed: not an audio file (permanent), the conversion crashed (a retry
 * may help), the worker stopped too many times (KBC-034 BR-5), or the upload never ended.
 */
export const MEDIA_FAILURES = [
  'invalid-audio',
  'conversion-failed',
  'too-many-attempts',
  'upload-abandoned',
] as const;
export const mediaFailureSchema = z.enum(MEDIA_FAILURES);
export type MediaFailure = z.infer<typeof mediaFailureSchema>;

/* ---------- Transcription (KBC-036, ADR 0023) ---------- */

/** `low`: searchable and playable, always with the notice (BR-5). */
export const TRANSCRIPT_CONFIDENCES = ['normal', 'low'] as const;
export const transcriptConfidenceSchema = z.enum(TRANSCRIPT_CONFIDENCES);
export type TranscriptConfidence = z.infer<typeof transcriptConfidenceSchema>;

/**
 * Where a media item's transcription is: not asked yet (not converted), waiting for a
 * transcriber, being transcribed, done (the newest version is current) or given up.
 */
export const TRANSCRIPTION_STATUSES = [
  'none',
  'waiting',
  'transcribing',
  'done',
  'failed',
] as const;
export const transcriptionStatusSchema = z.enum(TRANSCRIPTION_STATUSES);
export type TranscriptionStatus = z.infer<typeof transcriptionStatusSchema>;

/** Whether a transcriber can pick the job up: seen in the last hour, not, or none paired. */
export const TRANSCRIBER_PRESENCES = ['on', 'off', 'none'] as const;
export const transcriberPresenceSchema = z.enum(TRANSCRIBER_PRESENCES);
export type TranscriberPresence = z.infer<typeof transcriberPresenceSchema>;

/** Who transcribed: the paired Mac (mlx-whisper, ADR 0023) or the Groq fallback (KBC-037). */
export const TRANSCRIPT_PROVIDERS = ['mlx-whisper', 'groq'] as const;
export const transcriptProviderSchema = z.enum(TRANSCRIPT_PROVIDERS);
export type TranscriptProvider = z.infer<typeof transcriptProviderSchema>;

/** Who a pending transcription waits for (KBC-037). */
export const TRANSCRIPTION_ROUTES = ['transcriber', 'groq'] as const;
export const transcriptionRouteSchema = z.enum(TRANSCRIPTION_ROUTES);
export type TranscriptionRoute = z.infer<typeof transcriptionRouteSchema>;

/** Why Groq left a job to the transcriber: the media monthly cap (KBC-037 FR-4). */
export const TRANSCRIPTION_HOLDS = ['monthly-cap'] as const;
export const transcriptionHoldSchema = z.enum(TRANSCRIPTION_HOLDS);
export type TranscriptionHold = z.infer<typeof transcriptionHoldSchema>;

export const mediaTranscriptionSchema = z.object({
  status: transcriptionStatusSchema,
  /** The current version's; null before the first transcript. */
  confidence: transcriptConfidenceSchema.nullable(),
  /** The current version (1, 2, …); null before the first transcript. */
  version: z.number().int().min(1).nullable(),
  /** While waiting: is a transcriber on (FR-1)? */
  transcriber: transcriberPresenceSchema,
  /** With `off`: the last time one was seen (or paired, if never seen). */
  transcriberOffSince: z.iso.datetime().nullable(),
  /** The newest attempt failed and the current transcript stayed (KBC-040 BR-3). */
  lastAttemptFailed: z.boolean().default(false),
  /** Who made the current transcript (KBC-037: "Transcrita pelo Groq"); null before one. */
  provider: transcriptProviderSchema.nullable().default(null),
  /** Who the pending job waits for: a paired transcriber or Groq (KBC-037). */
  route: transcriptionRouteSchema.default('transcriber'),
  /** Why Groq did not take the pending job (KBC-037 FR-4). */
  hold: transcriptionHoldSchema.nullable().default(null),
});
export type MediaTranscription = z.infer<typeof mediaTranscriptionSchema>;

/** Where a track item comes from (KBC-068 FR-4); bounds are the real ones, in the recording. */
export const trackParentSchema = z.object({
  id: mediaIdSchema,
  title: z.string().min(1).max(200),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
  /** 1-based, among the recording's approved tracks; null once it left the edit. */
  ordinal: z.number().int().min(1).nullable(),
  total: z.number().int().min(0),
  /** `If-Match` of a write to the track (KBC-073 BR-10). */
  version: z.number().int().min(0).default(0),
  /** Which cut plays: the stream of an older one stays a while for who is on it (BR-3). */
  fileVersion: z.number().int().min(1).default(1),
});
export type TrackParent = z.infer<typeof trackParentSchema>;

/** A stretch of a recording, in its time (KBC-106). */
export const hiddenSpanSchema = z.object({
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
});
export type HiddenSpan = z.infer<typeof hiddenSpanSchema>;

export const mediaItemSchema = z.object({
  id: mediaIdSchema,
  topic: topicSlugSchema,
  title: z.string().min(1).max(200),
  author: mediaAuthorSchema,
  status: mediaStatusSchema,
  /** Conversion progress (0–100) while processing; null otherwise. */
  progress: z.number().int().min(0).max(100).nullable(),
  failure: mediaFailureSchema.nullable(),
  /** Known once converted. */
  durationMs: z.number().int().min(0).nullable(),
  /** Size of the converted file. */
  bytes: z.number().int().min(0).nullable(),
  createdAt: z.iso.datetime(),
  /** A master may queue the conversion again (a failure that is not permanent). */
  canRetry: z.boolean(),
  /**
   * The person may change its details (KBC-050 BR-1). Defaults to false so a web newer than
   * its API still reads the item.
   */
  canEdit: z.boolean().default(false),
  /** A master may queue a new transcription: it is ready and none is pending (KBC-040 FR-3). */
  canTranscribeAgain: z.boolean().default(false),
  /** A master may send its waiting transcription to Groq now (KBC-037). */
  canUseGroq: z.boolean().default(false),
  /** Where the person who asks stopped (KBC-041 FR-2): 0 when never heard or heard to the end. */
  positionMs: z.number().int().min(0),
  /** When that person heard it to 95% or more (BR-2); null otherwise. */
  completedAt: z.iso.datetime().nullable(),
  /**
   * When the server saved that person's position (its clock); null when never saved. A
   * browser's unsent copy is used only if no other device saved one since (FR-3).
   */
  positionUpdatedAt: z.iso.datetime().nullable(),
  /** Where its automatic transcription is (KBC-036). */
  transcription: mediaTranscriptionSchema,
  /** The recording it was cut from: only a track item has one (KBC-068). */
  parent: trackParentSchema.nullable().default(null),
  /** A track that left the edit: it stays to say so, and cannot be played (BR-5). */
  archived: z.boolean().default(false),
  /**
   * Its access level (KBC-105), or null for "Sem nível": only for masters and for whoever
   * may edit it, in a collection with levels. Absent for everyone else (ADR 0036 §9).
   */
  level: contentLevelSchema.optional(),
  /**
   * The parts of a recording this person may not hear (KBC-106 FR-2): its tracks above their
   * level. The player skips them; the stream, the text and the search leave them out. Absent
   * when there is none.
   */
  hidden: z.array(hiddenSpanSchema).optional(),
  /**
   * The own levels of its tracks (KBC-106 BR-1), one per track that has one: for whoever sees
   * the level badge, so raising the recording can say how many tracks go up with it.
   */
  ownTrackLevels: z.array(levelRefSchema).optional(),
});
export type MediaItem = z.infer<typeof mediaItemSchema>;

/**
 * A row of a collection's list (/midia): the item and, for a recording, its published tracks
 * in order, for who has `media-tracks` (v2 media-list: "3 faixas" and the chevron, as the
 * library's rows). Empty for a track, an undivided audio or who does not see tracks.
 */
export const mediaListItemSchema = mediaItemSchema.extend({
  tracks: z.array(mediaItemSchema).default([]),
});
export type MediaListItem = z.infer<typeof mediaListItemSchema>;

export const mediaListSchema = z.object({
  items: z.array(mediaListItemSchema),
});
export type MediaList = z.infer<typeof mediaListSchema>;

/** "Dividir em faixas": not now, by the person, or proposed by the AI (KBC-072 BR-1). */
export const TRACK_CHOICES = ['none', 'manual', 'ai'] as const;
export const trackChoiceSchema = z.enum(TRACK_CHOICES);
export type TrackChoice = z.infer<typeof trackChoiceSchema>;

/**
 * How far past the estimate seen at the send the real one may be (KBC-072 BR-4): the most
 * the send shows, and the limit of the run it starts (KBC-112 BR-6).
 */
export const PLAN_ESTIMATE_TOLERANCE = 1.25;

/** What a person asks for an audio in the guided flow "Preparar áudio" (KBC-072 FR-1). */
export const preparationPlanSchema = z.strictObject({
  transcribe: z.boolean(),
  speakers: z.boolean(),
  tracks: trackChoiceSchema,
  subjects: z.boolean(),
  /**
   * The estimate shown when the person chose a paid option: what they agreed to. The paid
   * step never runs by itself above it (BR-4).
   */
  acceptedUsd: z.number().nonnegative().max(1_000).nullable().default(null),
});
export type PreparationPlan = z.infer<typeof preparationPlanSchema>;
export type PreparationPlanRequest = z.input<typeof preparationPlanSchema>;

/** The file's SHA-256, in lowercase hex: how a repeated file is recognized (KBC-035 BR-2). */
export const mediaSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

/** The length the browser read from the file; null when it could not. */
const measuredLengthSchema = z.number().int().positive().nullable();

/** POST /api/v1/topics/:topic/media/check (KBC-035 FR-1, FR-3): before anything is sent. */
export const uploadCheckRequestSchema = z.strictObject({
  sha256: mediaSha256Schema,
  bytes: z.number().int().min(1).max(MEDIA_MAX_UPLOAD_BYTES),
  durationMs: measuredLengthSchema,
});
export type UploadCheckRequest = z.infer<typeof uploadCheckRequestSchema>;

const uploadCheckMediaSchema = z.object({
  id: mediaIdSchema,
  title: z.string().min(1).max(200),
});

/** The same file in another sub-collection of the collection (KBC-091): a warning only. */
export const uploadElsewhereSchema = uploadCheckMediaSchema.extend({
  topic: z.string().min(1),
});
export type UploadElsewhere = z.infer<typeof uploadElsewhereSchema>;

/** What a chosen file is to this collection and person. */
export const uploadCheckSchema = z.discriminatedUnion('verdict', [
  z.object({
    verdict: z.literal('new'),
    elsewhere: z.array(uploadElsewhereSchema).optional(),
  }),
  z.object({ verdict: z.literal('duplicate'), media: uploadCheckMediaSchema }),
  /** The file is here at a level the person does not see: nothing names it (KBC-105 BR-6). */
  z.object({ verdict: z.literal('duplicate-hidden') }),
  z.object({
    verdict: z.literal('resume'),
    media: uploadCheckMediaSchema,
    offset: z.number().int().min(0),
  }),
  z.object({ verdict: z.literal('expired') }),
  z.object({
    verdict: z.literal('over-quota'),
    quotaBytes: z.number().int().positive(),
  }),
]);
export type UploadCheck = z.infer<typeof uploadCheckSchema>;

/** The `details` of a `MEDIA_DUPLICATE`. */
export const duplicateDetailsSchema = z.object({
  media: uploadCheckMediaSchema,
});

/** The `details` of a `MEDIA_DUPLICATE` at a level the person does not see (KBC-105 BR-6). */
export const duplicateHiddenDetailsSchema = z.object({
  hidden: z.literal(true),
});

/** GET /api/v1/topics/:topic/media/levels: what an upload there may choose (KBC-105 BR-2). */
export const mediaLevelChoicesSchema = z.object({
  /** The top-level collection whose scale this is (a sub-collection uses its parent's). */
  collection: topicSlugSchema,
  /** Lowest first, up to the person's own (masters: all); empty without a scale. */
  levels: z.array(levelChoiceSchema),
});
export type MediaLevelChoices = z.infer<typeof mediaLevelChoicesSchema>;

/** The `details` of a `MEDIA_QUOTA_EXCEEDED`. */
export const quotaDetailsSchema = z.object({
  quotaBytes: z.number().int().positive(),
});

/** POST /api/v1/topics/:topic/media: the metadata; the file follows over tus (KBC-035). */
export const createMediaRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  /** An author of the collection (registered first with POST …/authors), or null. */
  author: authorSlugSchema.nullable(),
  fileName: z.string().min(1).max(255),
  bytes: z.number().int().min(1).max(MEDIA_MAX_UPLOAD_BYTES),
  /** Left out: only the transcription, as before KBC-072. */
  plan: preparationPlanSchema.optional(),
  /** Left out by what sends with PUT …/file: the file is then never called repeated. */
  sha256: mediaSha256Schema.nullable().optional(),
  durationMs: measuredLengthSchema.optional(),
  /** Required in a collection with levels (KBC-105 BR-1): at or below the sender's own. */
  level: levelRefSchema.optional(),
});
export type CreateMediaRequest = z.input<typeof createMediaRequestSchema>;

/** PATCH /api/v1/media/:id (KBC-050 FR-1): what changes; what is left out stays. */
export const updateMediaRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
  /** An author of the collection it ends up in, or null for "Outros autores". */
  author: authorSlugSchema.nullable().optional(),
  /** The collection to move it to. */
  topic: topicSlugSchema.optional(),
  /**
   * Its new level (KBC-105 BR-3); required when moving to another top-level collection with
   * levels (BR-4).
   */
  level: levelRefSchema.optional(),
});
export type UpdateMediaRequest = z.infer<typeof updateMediaRequestSchema>;

/* ---------- Listening: speed, display and position, per person (KBC-041) ---------- */

/** The playback speeds of the player's menu (screens.md T15). */
export const MEDIA_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type MediaSpeed = (typeof MEDIA_SPEEDS)[number];

/** From this share of its length a media counts as heard and its position resets (BR-2). */
export const MEDIA_COMPLETION_RATIO = 0.95;

/** How far "Voltar" and "Avançar" go, in seconds (KBC-043, screens.md T15 "Pulos"). */
export const MEDIA_SKIP_BACK_SECONDS = [5, 10, 15, 30] as const;
export const MEDIA_SKIP_FORWARD_SECONDS = [10, 15, 30, 45, 60] as const;

/** GET/PUT /api/v1/media/preferences: one person's choices, for every media and device. */
export const mediaPreferencesSchema = z.strictObject({
  speed: z.literal(MEDIA_SPEEDS),
  /** Remaining time (true) or total length (false) on the right of the time slider. */
  showRemaining: z.boolean(),
  skipBackSec: z.literal(MEDIA_SKIP_BACK_SECONDS),
  skipForwardSec: z.literal(MEDIA_SKIP_FORWARD_SECONDS),
  /** "Encurtar silêncios" (KBC-044): off until the person turns it on (BR-2). */
  skipSilences: z.boolean(),
  /**
   * "Destacar palavra a palavra" (KBC-045): on until the person turns it off. No `.default()`:
   * the partial PUT would then fill it in and turn a saved choice back on.
   */
  wordHighlight: z.boolean(),
  /**
   * "Parar no fim do trecho" (KBC-160): "Ouvir o trecho" pauses at the cited passage's end;
   * on until the person turns it off. No `.default()`, as `wordHighlight` (BR-4).
   */
  stopAtPassageEnd: z.boolean(),
});
export type MediaPreferences = z.infer<typeof mediaPreferencesSchema>;

/**
 * PUT /api/v1/media/preferences. `skipSilences`, `wordHighlight` and `stopAtPassageEnd` may
 * be absent (a client from before KBC-044, KBC-045 or KBC-160): the account then keeps its
 * stored choice.
 */
export const saveMediaPreferencesRequestSchema = mediaPreferencesSchema.extend({
  skipSilences: z.boolean().optional(),
  wordHighlight: z.boolean().optional(),
  stopAtPassageEnd: z.boolean().optional(),
});
export type SaveMediaPreferencesRequest = z.infer<
  typeof saveMediaPreferencesRequestSchema
>;

/** PUT /api/v1/media/:id/progress: where the person is, in ms. */
export const mediaProgressRequestSchema = z.strictObject({
  positionMs: z.number().int().min(0),
  /**
   * The server's save this one continues (`positionUpdatedAt` as the client last saw it;
   * null when it saw none). A newer save from another device makes it a 409 (FR-3).
   */
  basedOn: z.iso.datetime().nullable(),
  /** The cut the player is on: an older one is translated (KBC-073 BR-3). */
  fileVersion: z.number().int().min(1).optional(),
});
export type MediaProgressRequest = z.infer<typeof mediaProgressRequestSchema>;

/** The answer to PUT …/progress: what the server keeps now for that person. */
export const mediaProgressSchema = z.object({
  positionMs: z.number().int().min(0),
  completedAt: z.iso.datetime().nullable(),
  positionUpdatedAt: z.iso.datetime(),
});
export type MediaProgress = z.infer<typeof mediaProgressSchema>;

/* ---------- Bookmarks (KBC-042) ---------- */

/** The longest note of a bookmark. */
export const MEDIA_BOOKMARK_NOTE_MAX = 2_000;
/** The most bookmarks one person keeps in one media. */
export const MEDIA_BOOKMARKS_PER_MEDIA = 1_000;

export const mediaBookmarkIdSchema = z.uuid();
/** A note as kept: trimmed, at most 2 000 characters; blank means no note. */
const bookmarkNoteSchema = z
  .string()
  .trim()
  .max(MEDIA_BOOKMARK_NOTE_MAX)
  .nullable()
  .transform((note) => (note === '' ? null : note));

/** One person's mark in one media, with their note. */
export const mediaBookmarkSchema = z.object({
  id: mediaBookmarkIdSchema,
  mediaId: mediaIdSchema,
  positionMs: z.number().int().min(0),
  note: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MediaBookmark = z.infer<typeof mediaBookmarkSchema>;

/** GET /api/v1/media/:id/bookmarks: the person's marks in that media, by position. */
export const mediaBookmarkListSchema = z.object({
  items: z.array(mediaBookmarkSchema),
});

/**
 * POST /api/v1/media/:id/bookmarks. The client names the bookmark (a new uuid): the mark
 * shows at once with its final id, and sending it again never makes a second one.
 */
export const createMediaBookmarkRequestSchema = z.strictObject({
  id: mediaBookmarkIdSchema,
  positionMs: z.number().int().min(0),
  note: bookmarkNoteSchema.optional(),
  /** The cut the player is on: an older one is translated (KBC-073 BR-3). */
  fileVersion: z.number().int().min(1).optional(),
});
export type CreateMediaBookmarkRequest = z.infer<
  typeof createMediaBookmarkRequestSchema
>;

/** PATCH /api/v1/media/:id/bookmarks/:bookmarkId: the new note (null clears it). */
export const updateMediaBookmarkRequestSchema = z.strictObject({
  note: bookmarkNoteSchema,
});
export type UpdateMediaBookmarkRequest = z.infer<
  typeof updateMediaBookmarkRequestSchema
>;

/** A mark in "Meus marcadores", with the media it belongs to. */
export const myMediaBookmarkSchema = mediaBookmarkSchema.extend({
  mediaTitle: z.string(),
  mediaDurationMs: z.number().int().min(0).nullable(),
});
export type MyMediaBookmark = z.infer<typeof myMediaBookmarkSchema>;

/** GET /api/v1/media/bookmarks: the person's marks in every media they still see. */
export const myMediaBookmarkListSchema = z.object({
  items: z.array(myMediaBookmarkSchema),
});

const ACCEPTED_MEDIA: readonly string[] = [
  ...MEDIA_UPLOAD_EXTENSIONS,
  ...MEDIA_VIDEO_EXTENSIONS,
];

/** True when a file name ends with an accepted audio or video extension. */
export function hasAcceptedMediaExtension(fileName: string): boolean {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return false;
  return ACCEPTED_MEDIA.includes(fileName.slice(dot + 1).toLowerCase());
}

/* ---------- The media worker protocol (ADR 0022 §3) ---------- */

/**
 * Converting for the browser and measuring its silences (VM worker, KBC-044),
 * transcribing (a paired transcriber, ADR 0023), separating the voices of a transcribed
 * recording (a paired transcriber, ADR 0029 §1), computing its waveform peaks (VM worker,
 * ADR 0029 §4) and cutting an approved track out of its rendition (VM worker, ADR 0029 §5).
 */
export const MEDIA_JOB_KINDS = [
  'transcode',
  'transcribe',
  'silences',
  'diarize',
  'waveform',
  'voice-profile',
  'cut',
  /** A collection's track documents to write and pass through kb on the Mac (KBC-099). */
  'kb-publish',
  /**
   * A document or link sent from the app, converted and ingested on the Mac (KBC-149,
   * ADR 0040). Leased by a transcriber marked "Publica no acervo", like kb-publish.
   */
  'doc-ingest',
  /**
   * The sound of a recording link, or the entries of a list, sent from the app, downloaded by
   * a paired transcriber when the server writes the vault (KBC-198, ADR 0042): the video sites
   * refuse the server's address. The job itself is a doc-ingest job.
   */
  'link-audio',
] as const;
export const mediaJobKindSchema = z.enum(MEDIA_JOB_KINDS);
export type MediaJobKind = z.infer<typeof mediaJobKindSchema>;

export const mediaJobIdSchema = z.uuid();

export const leaseRequestSchema = z.strictObject({
  worker: z.string().min(1).max(100),
  kinds: z.array(mediaJobKindSchema).min(1),
});
export type LeaseRequest = z.infer<typeof leaseRequestSchema>;

/**
 * A leased job: the paths are relative to the shared media directory. `leaseId` names this
 * lease: a worker whose lease expired (the job went back to the queue) can no longer touch it.
 */
export const workerJobSchema = z.object({
  id: mediaJobIdSchema,
  leaseId: z.uuid(),
  kind: z.literal('transcode'),
  mediaId: mediaIdSchema,
  attempt: z.number().int().min(1),
  sourcePath: z.string().min(1),
  targetPath: z.string().min(1),
  /** Where the 16 kHz mono FLAC for the transcriber goes (ADR 0022 §4); absent from older APIs. */
  flacTargetPath: z.string().min(1).optional(),
  leaseMs: z.number().int().min(1),
});
export type WorkerJob = z.infer<typeof workerJobSchema>;

const leaseOwnerSchema = z.strictObject({
  worker: z.string().min(1).max(100),
  leaseId: z.uuid(),
});

/** More than a collection's speakers; the bound only keeps a heartbeat small. */
export const MAX_HELD_VOICE_PROFILES = 1_000;

/** The cuts of a transcription done so far (KBC-072 FR-3); older transcribers omit it. */
export const jobCutsSchema = z
  .strictObject({
    done: z.number().int().nonnegative(),
    total: z.number().int().positive(),
  })
  .refine(({ done, total }) => done <= total, {
    error: 'More cuts done than there are',
  });
export type JobCuts = z.infer<typeof jobCutsSchema>;

export const heartbeatRequestSchema = leaseOwnerSchema.extend({
  progress: z.number().int().min(0).max(100).nullable(),
  /** The profiles whose prints this job holds in memory (KBC-071 BR-2). */
  voiceProfiles: z.array(z.uuid()).max(MAX_HELD_VOICE_PROFILES).optional(),
  cuts: jobCutsSchema.optional(),
});
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;

/** A heartbeat with nothing to say is 204; this one says which prints to drop now. */
export const heartbeatResponseSchema = z.strictObject({
  revokedVoiceProfiles: z.array(z.uuid()),
});
export type HeartbeatResponse = z.infer<typeof heartbeatResponseSchema>;

export const completeTranscodeRequestSchema = leaseOwnerSchema.extend({
  durationMs: z.number().int().min(0),
  bytes: z.number().int().min(1),
  /**
   * Bytes of the 16 kHz mono FLAC made in the same run for the transcriber (ADR 0022 §4),
   * at the work path with `.flac`; absent from a worker that made none.
   */
  flacBytes: z.number().int().min(1).optional(),
});
export type CompleteTranscodeRequest = z.infer<
  typeof completeTranscodeRequestSchema
>;

/** The most documents one kb-publish job carries (ADR 0035 §3). */
export const KB_PUBLISH_MAX_ITEMS = 50;
/** The most one job may spend on kb's own key (ADR 0035 §11). */
export const KB_PUBLISH_MAX_BUDGET_USD = 0.5;

export const failJobRequestSchema = leaseOwnerSchema.extend({
  /**
   * `invalid-audio` is permanent and never retried (KBC-034 BR-5). `not-configured` is the
   * Mac's own setup (KBC-117: the kb's AI key missing): the job waits and spends no attempt.
   */
  failure: z.enum(['invalid-audio', 'conversion-failed', 'not-configured']),
  /** For the log; never shown to people. */
  detail: z.string().max(2_000),
  /**
   * A kb-publish step that failed after another spent (KBC-099, ADR 0035 §11): what kb
   * spent on the owner's key before failing, booked so it is never lost.
   */
  spendUsd: z.number().min(0).max(KB_PUBLISH_MAX_BUDGET_USD).optional(),
});
export type FailJobRequest = z.infer<typeof failJobRequestSchema>;

/**
 * A leased transcode job: the paths are relative to the shared media directory (the VM
 * worker). A transcribe job (below) is fetched over HTTP instead.
 */
export const transcribeJobSchema = z.object({
  id: mediaJobIdSchema,
  leaseId: z.uuid(),
  kind: z.literal('transcribe'),
  mediaId: mediaIdSchema,
  attempt: z.number().int().min(1),
  leaseMs: z.number().int().min(1),
  /** Known once converted; null for an item converted before durations were kept. */
  durationMs: z.number().int().min(0).nullable(),
  /** GET it (with `?leaseId=`) for the job's 16 kHz mono FLAC (or the audio rendition). */
  audioPath: z.string().min(1),
});
export type TranscribeJob = z.infer<typeof transcribeJobSchema>;

/**
 * A transcription routed to Groq (KBC-037), leased by the VM worker: it cuts the audio on
 * the shared disk and sends each chunk through the API, which holds the key (ADR 0017).
 */
export const groqTranscribeJobSchema = z.object({
  id: mediaJobIdSchema,
  leaseId: z.uuid(),
  kind: z.literal('transcribe'),
  provider: z.literal('groq'),
  mediaId: mediaIdSchema,
  attempt: z.number().int().min(1),
  leaseMs: z.number().int().min(1),
  durationMs: z.number().int().min(0).nullable(),
  /** The 16 kHz FLAC, relative to the media directory; it may be gone already. */
  sourcePath: z.string().min(1),
  /** The audio rendition, read when the FLAC is gone (ADR 0022 §4). */
  renditionPath: z.string().min(1).nullable(),
  /** The term list every chunk is prompted with. */
  termsVersion: z.number().int().min(1),
});
export type GroqTranscribeJob = z.infer<typeof groqTranscribeJobSchema>;

/* ---------- Silence maps (KBC-044, ADR 0025 §3) ---------- */

/** One pause of a media item, in ms of the original timeline (end after start). */
export const silenceIntervalSchema = z
  .object({
    startMs: z.number().int().min(0),
    endMs: z.number().int().min(0),
  })
  .refine((span) => span.startMs < span.endMs, {
    error: 'startMs must come before endMs',
  });
export type SilenceInterval = z.infer<typeof silenceIntervalSchema>;

/** The most pauses one map holds (a 4 h recording with a pause every 2 s is 7 200). */
export const MAX_SILENCE_INTERVALS = 20_000;

/**
 * How the worker measures silences (FR-1): ffmpeg `silencedetect` at −35 dB for 1.0 s.
 * The version names this set: a map of an older version is measured again (backfill).
 */
export const SILENCE_DETECTOR = {
  version: 1,
  noiseDb: -35,
  minSilenceMs: 1_000,
} as const;

export const silenceDetectorSchema = z.object({
  version: z.number().int().min(1),
  noiseDb: z.number().max(0),
  minSilenceMs: z.number().int().min(1),
});

/** A leased silences job (VM worker): measure the audio rendition at `sourcePath`. */
export const silencesJobSchema = z.object({
  id: mediaJobIdSchema,
  leaseId: z.uuid(),
  kind: z.literal('silences'),
  mediaId: mediaIdSchema,
  attempt: z.number().int().min(1),
  /** The audio rendition, relative to the shared media directory. */
  sourcePath: z.string().min(1),
  leaseMs: z.number().int().min(1),
  detector: silenceDetectorSchema,
});
export type SilencesJob = z.infer<typeof silencesJobSchema>;

/**
 * How the worker measures a waveform (KBC-066): the loudest sample of every 100 ms as one
 * byte. The version names this set: a waveform of an older one is measured again.
 */
export const WAVEFORM = { version: 1, peaksPerSecond: 10 } as const;

/** The longest recording's peaks in base64 (12 h at 10 per second, 4 chars per 3 bytes). */
export const MAX_WAVEFORM_BASE64 = 576_000;

/** A leased waveform job (VM worker): measure the audio rendition at `sourcePath`. */
export const waveformJobSchema = silencesJobSchema
  .omit({ detector: true })
  .extend({
    kind: z.literal('waveform'),
    version: z.number().int().min(1),
    peaksPerSecond: z.number().int().min(1),
  });
export type WaveformJob = z.infer<typeof waveformJobSchema>;

/**
 * A leased cut (VM worker, KBC-068): `startMs..endMs` of the rendition at `sourcePath`,
 * copied without re-encoding to `targetPath`, the lease's own work file.
 */
export const cutJobSchema = silencesJobSchema.omit({ detector: true }).extend({
  kind: z.literal('cut'),
  targetPath: z.string().min(1),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(1),
});
export type CutJob = z.infer<typeof cutJobSchema>;

/** The jobs the VM worker leases: conversions, silence maps, waveforms and cuts. */
export const vmWorkerJobSchema = z.discriminatedUnion('kind', [
  workerJobSchema,
  groqTranscribeJobSchema,
  silencesJobSchema,
  waveformJobSchema,
  cutJobSchema,
]);
export type VmWorkerJob = z.infer<typeof vmWorkerJobSchema>;

/** POST /api/v1/media-worker/jobs/:id/silences: the pauses found, in order, not overlapping. */
export const completeSilencesRequestSchema = leaseOwnerSchema.extend({
  /** The detector version the job asked for. */
  detectorVersion: z.number().int().min(1),
  intervals: z.array(silenceIntervalSchema).max(MAX_SILENCE_INTERVALS),
  /** Wall time of the detection on the worker (NFR-1). */
  elapsedMs: z.number().int().min(0),
});
export type CompleteSilencesRequest = z.infer<
  typeof completeSilencesRequestSchema
>;

/**
 * POST /api/v1/media-worker/jobs/:id/cut: the file written and how long it really is: stream
 * copy ends on an AAC packet (BR-3).
 */
export const completeCutRequestSchema = leaseOwnerSchema.extend({
  bytes: z.number().int().min(1),
  durationMs: z.number().int().min(1),
});
export type CompleteCutRequest = z.infer<typeof completeCutRequestSchema>;

const peaksSchema = z.base64().max(MAX_WAVEFORM_BASE64);

/** POST /api/v1/media-worker/jobs/:id/waveform: one byte per peak, in base64. */
export const completeWaveformRequestSchema = leaseOwnerSchema.extend({
  version: z.number().int().min(1),
  peaks: peaksSchema,
  /** Wall time on the worker (NFR-2: ≤ 20 s per hour of audio). */
  elapsedMs: z.number().int().min(0),
});
export type CompleteWaveformRequest = z.infer<
  typeof completeWaveformRequestSchema
>;

/** GET /api/v1/media/:id/waveform (for whoever may listen): the peaks, empty until measured. */
export const mediaWaveformSchema = z.object({
  status: z.enum(['pending', 'ready', 'failed']),
  peaksPerSecond: z.number().int().min(1),
  peaks: peaksSchema,
});
export type MediaWaveform = z.infer<typeof mediaWaveformSchema>;

/**
 * Whether a media item's silence map exists: still to be measured (FR-1: after the
 * conversion), measured, or given up after the queue's last attempt (AC-5).
 */
export const SILENCE_MAP_STATUSES = ['pending', 'ready', 'failed'] as const;

/**
 * GET /api/v1/media/:id/silences (FR-3, with the stream's access rules): the pauses of
 * the current map, in order; empty while pending. Also the base for track snapping
 * (KBC-066).
 */
export const mediaSilencesSchema = z.object({
  status: z.enum(SILENCE_MAP_STATUSES),
  /** The detector version of the map; null while pending. */
  version: z.number().int().min(1).nullable(),
  /** The shortest pause the map holds. */
  minSilenceMs: z.number().int().min(1),
  intervals: z.array(silenceIntervalSchema),
});
export type MediaSilenceStatus = (typeof SILENCE_MAP_STATUSES)[number];
export type MediaSilences = z.infer<typeof mediaSilencesSchema>;

export { MAX_VOICES, voiceIndexSchema };
export const voiceCountSchema = z.number().int().min(1).max(MAX_VOICES);

/** A leased voice separation (KBC-064): the audio as for a transcription, and the hint. */
export const diarizeJobSchema = transcribeJobSchema.extend({
  kind: z.literal('diarize'),
  /** How many voices the person said there are (BR-4); null lets the model estimate. */
  voices: voiceCountSchema.nullable(),
});
export type DiarizeJob = z.infer<typeof diarizeJobSchema>;

/* ---------- Track documents through kb on the Mac (KBC-099, ADR 0035 §3) ---------- */

/**
 * The only path the API renders, `raw/media/<recording id>/<track id>.md`: no `..`, no
 * other folder, so a job can never write outside the collection's media folder.
 */
const KB_DOCUMENT_PATH =
  /^raw\/media\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.md$/;

/** A document to write, relative to the collection's vault folder (`raw/media/…`). */
export const kbWriteItemSchema = z.object({
  op: z.literal('write'),
  path: z.string().regex(KB_DOCUMENT_PATH),
  markdown: z.string().max(5_000_000),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
});

/**
 * A document to take out of the vault (KBC-100 BR-2): its track was archived, deleted or
 * moved, or its recording got tracks. Removing a file that is not there is not an error.
 */
export const kbRemoveItemSchema = z.object({
  op: z.literal('remove'),
  path: z.string().regex(KB_DOCUMENT_PATH),
});

export const kbPublishItemSchema = z.discriminatedUnion('op', [
  kbWriteItemSchema,
  kbRemoveItemSchema,
]);
export type KbPublishItem = z.infer<typeof kbPublishItemSchema>;

/** A kb domain (`espiritualidade`, `esoterismo`): one word, as `kb topic new` files it. */
export const kbDomainSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/);

/** A collection's name in the vault, up to what a title on the screen may hold (KBC-048). */
const kbTopicTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(TOPIC_TITLE_MAX)
  // One line: kb would write a line break as a block in topic.yaml (review suggestion).
  .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);

/**
 * What the Mac needs to create a collection's vault topic with `kb topic new` (KBC-114
 * FR-2): its title and domain and, for a sub-collection, its parent's (created first when
 * missing). The API still never writes the vault (Q7).
 */
export const kbCollectionSchema = z.object({
  title: kbTopicTitleSchema,
  domain: kbDomainSchema,
  parent: z
    .object({
      slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
      title: kbTopicTitleSchema,
      domain: kbDomainSchema,
    })
    .nullable(),
});
export type KbCollection = z.infer<typeof kbCollectionSchema>;

/**
 * A leased kb-publish job: the collection's vault folder (`topic`), what to write there and
 * the most kb may spend on it (`budgetUsd`, passed as `--budget`).
 */
export const kbPublishJobSchema = z.object({
  id: mediaJobIdSchema,
  leaseId: z.uuid(),
  kind: z.literal('kb-publish'),
  topic: topicSlugSchema,
  attempt: z.number().int().min(1),
  leaseMs: z.number().int().min(1),
  budgetUsd: z.number().min(0).max(KB_PUBLISH_MAX_BUDGET_USD),
  items: z.array(kbPublishItemSchema).min(1).max(KB_PUBLISH_MAX_ITEMS),
  /** Additive (KBC-114): what `kb topic new` needs when the vault has no folder for it. */
  collection: kbCollectionSchema.optional(),
});
export type KbPublishJob = z.infer<typeof kbPublishJobSchema>;

/** A facet kb wrote as a word or a number (kb 0.0.12: `depth: 1.4`, `relevance: core`). */
const facetValue = z
  .union([z.string().max(100), z.number()])
  .optional()
  .catch(undefined);

/**
 * The kb facets a written document has now, as kb wrote them (for the report only). It is
 * read after kb spent, so a facet of an unexpected shape is dropped, never a reason to
 * refuse the whole result (KBC-099 review).
 */
export const kbFacetsSchema = z.looseObject({
  genre: facetValue,
  depth: facetValue,
  relevance: facetValue,
  concepts: z.array(z.string().max(300)).max(200).optional().catch(undefined),
  summary: z.string().max(5_000).optional().catch(undefined),
});
export type KbFacets = z.infer<typeof kbFacetsSchema>;

/** POST /api/v1/media-worker/jobs/:id/kb-result: per document, what kb did and spent. */
export const completeKbPublishRequestSchema = leaseOwnerSchema.extend({
  documents: z
    .array(
      z.strictObject({
        path: kbWriteItemSchema.shape.path,
        ok: z.boolean(),
        error: z.string().max(2_000).optional(),
        facets: kbFacetsSchema.optional().catch(undefined),
        spendUsd: z.number().min(0).max(KB_PUBLISH_MAX_BUDGET_USD),
      }),
    )
    .max(KB_PUBLISH_MAX_ITEMS),
});
export type CompleteKbPublishRequest = z.infer<
  typeof completeKbPublishRequestSchema
>;

/**
 * What kb spends per track's first publication, measured by the KBC-099 spike on kb 0.0.12
 * (classify + link ≈ US$ 0.0007–0.0010): the estimate shown before publishing many tracks.
 */
export const KB_PUBLISH_USD_PER_TRACK = 0.001;

/** One collection's track documents, for "Publicar no acervo as faixas que já existem". */
export const trackDocumentsCollectionSchema = z.object({
  topic: topicSlugSchema,
  title: z.string(),
  /**
   * Its transcriptions that are, or are to be, documents: published, non-archived tracks
   * and recordings that never had a track (KBC-114 BR-8), each with a transcript.
   */
  tracks: z.number().int().min(0),
  /** Of those, the ones whose document is not in the vault as it is now. */
  toPublish: z.number().int().min(0),
  /** Documents waiting for the Mac, published, and failed (kb or the Mac). */
  queued: z.number().int().min(0),
  published: z.number().int().min(0),
  failed: z.number().int().min(0),
});
export type TrackDocumentsCollection = z.infer<
  typeof trackDocumentsCollectionSchema
>;

/** What the Mac reported of its last automatic sync with production (KBC-100 FR-4). */
export const vaultSyncReportSchema = z.strictObject({
  ok: z.boolean(),
  /** The end of sync-vault.sh's output (why it failed, or what it sent). */
  detail: z.string().max(2_000),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime(),
});
export type VaultSyncReport = z.infer<typeof vaultSyncReportSchema>;

/** A document kb or the Mac gave up on after its attempts, with **Tentar de novo**. */
export const failedDocumentSchema = z.object({
  mediaId: z.uuid(),
  topic: topicSlugSchema,
  title: z.string(),
  error: z.string(),
  since: z.iso.datetime(),
});
export type FailedDocument = z.infer<typeof failedDocumentSchema>;

/** The publishing queue as masters see it in Transcritores (KBC-100 FR-3, T22). */
export const publicationQueueSchema = z.object({
  /** Documents (writes and removals) waiting for the Mac or for production. */
  waiting: z.number().int().min(0),
  /** When the Mac last finished a publication; null before the first. */
  lastPublishedAt: z.iso.datetime().nullable(),
  lastSync: vaultSyncReportSchema.nullable(),
  /** At most 20, the newest first. */
  failed: z.array(failedDocumentSchema),
});
export type PublicationQueue = z.infer<typeof publicationQueueSchema>;

/** GET /api/v1/media/track-documents (masters, KBC-099 scope of 2026-11-06). */
export const trackDocumentsOverviewSchema = z.object({
  usdPerTrack: z.number().min(0),
  /** What the media monthly ceiling still allows this month. */
  remainingUsd: z.number().min(0),
  collections: z.array(trackDocumentsCollectionSchema),
  /** Additive (KBC-100): absent from an API older than it. */
  queue: publicationQueueSchema.optional(),
});
export type TrackDocumentsOverview = z.infer<
  typeof trackDocumentsOverviewSchema
>;

/** POST /api/v1/media/track-documents/publish: the collections a master chose. */
export const publishExistingTracksRequestSchema = z.strictObject({
  topics: z.array(topicSlugSchema).min(1).max(100),
});
export type PublishExistingTracksRequest = z.infer<
  typeof publishExistingTracksRequestSchema
>;

/** Queued for the Mac, and skipped as already in the vault as they are now. */
export const publishExistingTracksResultSchema = z.object({
  queued: z.number().int().min(0),
  skipped: z.number().int().min(0),
});
export type PublishExistingTracksResult = z.infer<
  typeof publishExistingTracksResultSchema
>;

/**
 * Where a track (or a recording without tracks) stands in the AI research (KBC-100 BR-4):
 * only `live` means production's catalog sees the document as it is now.
 */
export const PUBLICATION_OUT_REASONS = [
  'no-folder',
  'cap',
  'not-published',
] as const;
export type PublicationOutReason = (typeof PUBLICATION_OUT_REASONS)[number];

export const trackPublicationSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('live'), since: z.iso.datetime() }),
  z.object({ state: z.literal('updating'), since: z.iso.datetime() }),
  z.object({
    state: z.literal('waiting-mac'),
    /** Since when no Mac that publishes was seen; null when none is paired. */
    offSince: z.iso.datetime().nullable(),
  }),
  z.object({
    state: z.literal('failed'),
    since: z.iso.datetime(),
    /** kb's or the Mac's output, shortened. */
    reason: z.string(),
  }),
  z.object({
    state: z.literal('out'),
    reason: z.enum(PUBLICATION_OUT_REASONS),
  }),
]);
export type TrackPublication = z.infer<typeof trackPublicationSchema>;
export type TrackPublicationState = TrackPublication['state'];

/**
 * GET /api/v1/media/:id/publication (`media-edit`): null for a media that has no document
 * (a recording with tracks, an archived track, one not transcribed yet).
 */
export const mediaPublicationSchema = z.object({
  mediaId: z.uuid(),
  publication: trackPublicationSchema.nullable(),
});
export type MediaPublication = z.infer<typeof mediaPublicationSchema>;

/** POST …/jobs/lease answers one of these, by the kinds the token may lease. */
export const leasedJobSchema = z.union([
  // Before `transcribeJobSchema`: the answer is serialized by the first that fits.
  groqTranscribeJobSchema,
  workerJobSchema,
  transcribeJobSchema,
  silencesJobSchema,
  diarizeJobSchema,
  waveformJobSchema,
  voiceProfileJobSchema,
  cutJobSchema,
  kbPublishJobSchema,
]);
export type LeasedWorkerJob = z.infer<typeof leasedJobSchema>;

/** A transcriber is "on" when seen within this window (FR-1: the last hour). */
export const TRANSCRIBER_ONLINE_MS = 60 * 60 * 1000;

/* ---------- Transcribers: paired workers ("Transcritores", masters only) ---------- */

export const transcriberIdSchema = z.uuid();

export const transcriberSchema = z.object({
  id: transcriberIdSchema,
  name: z.string().min(1).max(60),
  kinds: z.array(mediaJobKindSchema),
  createdAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
  /** Seen within TRANSCRIBER_ONLINE_MS. */
  online: z.boolean(),
  /** The item it holds now, if any, and what it does to it (KBC-064: transcribe or separate). */
  currentJob: z
    .object({
      mediaId: mediaIdSchema,
      title: z.string(),
      kind: mediaJobKindSchema.default('transcribe'),
    })
    .nullable(),
});
export type Transcriber = z.infer<typeof transcriberSchema>;

export const transcriberListSchema = z.object({
  items: z.array(transcriberSchema),
});
export type TranscriberList = z.infer<typeof transcriberListSchema>;

/* ---------- The transcriber's own status (KBC-114, ADR 0023 amendment 2026-11-09) ---------- */

/** What a transcriber says it is doing; `offline` is the API's, when it stopped saying. */
export const TRANSCRIBER_STATES = [
  'idle',
  'working',
  'waiting',
  'error',
  /** Its last word as it exits: it runs only when needed (KBC-114 AC-18). */
  'stopped',
] as const;
export const transcriberStateSchema = z.enum(TRANSCRIBER_STATES);
export type TranscriberState = z.infer<typeof transcriberStateSchema>;

/**
 * Why a transcriber cannot do a kind it was marked for, as it says (KBC-117): the kb's AI
 * key is not on the Mac, or kb itself is not.
 */
export const UNAVAILABLE_REASONS = ['kb-ai-key-missing', 'kb-missing'] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

/** A transcriber that sent no status for this long is shown as off (BR-9). */
export const TRANSCRIBER_STATUS_STALE_MS = 2 * 60 * 1000;

const workerJobLabelSchema = z.string().max(200);

/** POST /api/v1/media-worker/status: the worker's heartbeat, every 30 s and on each change. */
export const transcriberStatusReportSchema = z.strictObject({
  state: transcriberStateSchema,
  /** What it waits for, or why it failed, in a line. */
  detail: z.string().max(300).nullable(),
  /** The transcriber's version and its parameters' (`0.1.0 (2026-10-28.1)`). */
  version: z.string().max(60),
  kinds: z.array(mediaJobKindSchema).max(MEDIA_JOB_KINDS.length),
  startedAt: z.iso.datetime(),
  currentJob: z
    .strictObject({
      id: mediaJobIdSchema,
      kind: mediaJobKindSchema,
      label: workerJobLabelSchema,
      startedAt: z.iso.datetime(),
      progress: z.number().int().min(0).max(100).nullable(),
    })
    .nullable(),
  /** The newest first. */
  recentJobs: z
    .array(
      z.strictObject({
        id: mediaJobIdSchema,
        kind: mediaJobKindSchema,
        label: workerJobLabelSchema,
        outcome: z.enum(['done', 'failed', 'stopped']),
        finishedAt: z.iso.datetime(),
        detail: z.string().max(300).nullable(),
      }),
    )
    .max(10),
  lastError: z
    .strictObject({ at: z.iso.datetime(), message: z.string().max(500) })
    .nullable(),
  /** Jobs it finished and failed since it started. */
  counts: z.strictObject({
    done: z.number().int().min(0),
    failed: z.number().int().min(0),
  }),
  /** The kb vault on the Mac, when it publishes (KBC-099). */
  vaultPath: z.string().max(500).nullable(),
  kbVersion: z.string().max(100).nullable(),
  /** What is left in the OpenRouter account kb spends from (KBC-009 BR-3), when it can tell. */
  kbBalanceUsd: z.number().optional(),
  /** Kinds it cannot do now, and why (KBC-117); absent from a worker before it. */
  unavailable: z
    .array(
      z.strictObject({
        kind: mediaJobKindSchema,
        reason: z.enum(UNAVAILABLE_REASONS),
        detail: z.string().max(300),
      }),
    )
    .max(MEDIA_JOB_KINDS.length)
    .optional(),
});
export type TranscriberStatusReport = z.infer<
  typeof transcriberStatusReportSchema
>;

/** The launchd service's label on the Mac (KBC-114 FR-7). */
export const TRANSCRIBER_SERVICE_LABEL = 'br.com.nova-alexandria.transcriber';

/**
 * Why jobs of a kind wait with no transcriber taking them (review r2 S-2, N-2): none is
 * paired, none is marked for it, the marked one could not load what it needs, or the media
 * monthly ceiling stops publications.
 */
export const BLOCKED_REASONS = [
  'none-paired',
  'not-marked',
  'not-installed',
  'monthly-cap',
  ...UNAVAILABLE_REASONS,
] as const;
export type BlockedReason = (typeof BLOCKED_REASONS)[number];

/** One paired transcriber as masters see its status (KBC-114 FR-8, FR-10). */
export const transcriberStatusItemSchema = z.object({
  id: transcriberIdSchema,
  name: z.string(),
  kinds: z.array(mediaJobKindSchema),
  lastSeenAt: z.iso.datetime().nullable(),
  /** Its last status, or `offline` without one for TRANSCRIBER_STATUS_STALE_MS. */
  state: z.enum(['idle', 'working', 'waiting', 'error', 'offline']),
  report: transcriberStatusReportSchema
    .extend({ receivedAt: z.iso.datetime() })
    .nullable(),
});
export type TranscriberStatusItem = z.infer<typeof transcriberStatusItemSchema>;

/** GET /api/v1/media/transcribers/status (masters). */
export const transcriberStatusOverviewSchema = z.object({
  items: z.array(transcriberStatusItemSchema),
  /** Track documents waiting for the Mac (KBC-100's queue). */
  kbQueue: z.object({ waiting: z.number().int().min(0) }),
  /**
   * How to turn it on, and whether this API can start it (development). Never a uv command:
   * the service installs and starts itself (the owner, KBC-114 AC-17).
   */
  start: z.object({
    label: z.string(),
    startCommand: z.string(),
    canStartHere: z.boolean(),
  }),
  /**
   * Why work waits with the transcriber off (review BR-15, QA F-1): kinds no paired
   * transcriber takes, and work it was started for and took none of.
   */
  attention: z.object({
    blocked: z.array(
      z.object({
        kind: mediaJobKindSchema,
        ready: z.number().int().min(1),
        reason: z.enum(BLOCKED_REASONS),
      }),
    ),
    stuck: z
      .object({
        ready: z.number().int().min(1),
        /** Started and took nothing, or launchctl could not start it (`detail` says why). */
        reason: z.enum(['took-nothing', 'start-failed']),
        detail: z.string().max(500).nullable(),
      })
      .nullable(),
  }),
});
export type TranscriberStatusOverview = z.infer<
  typeof transcriberStatusOverviewSchema
>;

/** POST /api/v1/media/transcribers/local/start: what `launchctl kickstart` said. */
export const localTranscriberStartSchema = z.object({
  ok: z.boolean(),
  detail: z.string().max(500),
});
export type LocalTranscriberStart = z.infer<typeof localTranscriberStartSchema>;

/** POST /api/v1/media/transcribers: the name the Mac goes by. */
export const pairTranscriberRequestSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
});
export type PairTranscriberRequest = z.infer<
  typeof pairTranscriberRequestSchema
>;

/** The answer to pairing: the token, shown this once and never again (BR-1). */
export const pairedTranscriberSchema = z.object({
  transcriber: transcriberSchema,
  token: z.string().min(32),
});
export type PairedTranscriber = z.infer<typeof pairedTranscriberSchema>;

/** GET /api/v1/media-worker/terms: the term list put in every chunk's prompt. */
export const transcriptionTermsSchema = z.object({
  version: z.number().int().min(1),
  terms: z.array(z.string().min(1)),
});
export type TranscriptionTerms = z.infer<typeof transcriptionTermsSchema>;

/*
 * The raw result, as the transcriber produced it (ADR 0023 §3-4): one entry per chunk with
 * its offset in the track, each holding whisper's own output. Unknown keys are kept: the
 * file is stored as received and is the source of truth for every later derivation.
 */
const finite = z.number().refine(Number.isFinite);
const inOrder = (span: { start: number; end: number }) =>
  span.start <= span.end;
const ORDER = { error: 'start must not come after end' };

/** Bounds of one raw result (an hour of speech is ~10 000 words in ~150 chunks). */
export const RAW_TRANSCRIPT_LIMITS = {
  chunks: 20_000,
  segmentsPerChunk: 2_000,
  wordsPerSegment: 2_000,
  segmentText: 10_000,
  wordText: 200,
} as const;

export const rawWordSchema = z
  .looseObject({
    word: z.string().max(RAW_TRANSCRIPT_LIMITS.wordText),
    start: finite,
    end: finite,
    probability: finite.nullable().optional(),
  })
  .refine(inOrder, ORDER);
export const rawSegmentSchema = z
  .looseObject({
    start: finite,
    end: finite,
    text: z.string().max(RAW_TRANSCRIPT_LIMITS.segmentText),
    avg_logprob: finite.nullable().optional(),
    compression_ratio: finite.nullable().optional(),
    no_speech_prob: finite.nullable().optional(),
    temperature: finite.nullable().optional(),
    words: z
      .array(rawWordSchema)
      .max(RAW_TRANSCRIPT_LIMITS.wordsPerSegment)
      .optional(),
  })
  .refine(inOrder, ORDER);
/** Whisper's own output for one chunk (the Mac's, or Groq's put in the same shape). */
export const rawChunkResultSchema = z.looseObject({
  segments: z
    .array(rawSegmentSchema)
    .max(RAW_TRANSCRIPT_LIMITS.segmentsPerChunk),
});
export type RawChunkResult = z.infer<typeof rawChunkResultSchema>;
export const rawChunkSchema = z
  .looseObject({
    /** Seconds from the start of the track. */
    offset: finite.min(0),
    end: finite.min(0),
    result: rawChunkResultSchema,
  })
  .refine((chunk) => chunk.offset <= chunk.end, ORDER);
export const rawTranscriptSchema = z.looseObject({
  chunks: z.array(rawChunkSchema).max(RAW_TRANSCRIPT_LIMITS.chunks),
});
export type RawTranscript = z.infer<typeof rawTranscriptSchema>;
export type RawSegment = z.infer<typeof rawSegmentSchema>;

/** POST /api/v1/media-worker/jobs/:id/transcript: the raw result of a transcribe job. */
export const completeTranscribeRequestSchema = leaseOwnerSchema.extend({
  provider: z.enum(['mlx-whisper']),
  model: z.string().min(1).max(200),
  /** The worker's parameter set (VAD, temperatures, …), versioned in one config file. */
  parametersVersion: z.string().min(1).max(40),
  parameters: z.record(z.string(), z.unknown()),
  /** The term list version the prompts used (GET …/terms). */
  termsVersion: z.number().int().min(1),
  /** `skipped` when speech was under 40 % of the track (BR-4). */
  vad: z.enum(['applied', 'skipped']),
  speechRatio: z.number().min(0).max(1),
  /** Wall time of the transcription on the worker. */
  elapsedMs: z.number().int().min(0),
  raw: rawTranscriptSchema,
});
export type CompleteTranscribeRequest = z.infer<
  typeof completeTranscribeRequestSchema
>;

/** The largest raw result the API takes (an hour of speech is a few MB). */
export const MAX_RAW_TRANSCRIPT_BYTES = 64 * 1024 * 1024;

/* ---------- Voices of a recording (KBC-064, ADR 0029 §1) ---------- */

/** The engines a transcriber may separate voices with (the model is swappable). */
export const DIARIZATION_ENGINES = ['senko', 'pyannote'] as const;

/** The most turns one separation may send (an hour of debate is a few thousand). */
export const MAX_SPEAKER_TURNS = 100_000;

/**
 * One turn as the transcriber found it: seconds from the start, and the engine's own name
 * for the voice. Strict: a voice print (embedding) has no field to travel in (BR-1).
 */
export const rawSpeakerTurnSchema = z
  .strictObject({
    start: finite.min(0),
    end: finite.min(0),
    voice: z.string().min(1).max(40),
  })
  .refine(inOrder, ORDER);
export type RawSpeakerTurn = z.infer<typeof rawSpeakerTurnSchema>;

/**
 * The engine's parameters, plain values only (BR-1): no array or object can carry a vector,
 * so a voice print has nowhere to hide in the stored row or raw file.
 */
export const diarizeParametersSchema = z
  .record(
    z.string().min(1).max(40),
    z.union([z.string().max(200), finite, z.boolean(), z.null()]),
  )
  .refine((parameters) => Object.keys(parameters).length <= 30, {
    error: 'at most 30 parameters',
  });

/** POST /api/v1/media-worker/jobs/:id/diarization: the turns of a diarize job, nothing else. */
export const completeDiarizeRequestSchema = leaseOwnerSchema.extend({
  engine: z.enum(DIARIZATION_ENGINES),
  model: z.string().min(1).max(200),
  parametersVersion: z.string().min(1).max(40),
  parameters: diarizeParametersSchema,
  /** The hint the job carried (BR-4); the API checks the job's own, not this one. */
  requestedVoices: voiceCountSchema.nullable(),
  elapsedMs: z.number().int().min(0),
  raw: z.strictObject({
    turns: z.array(rawSpeakerTurnSchema).max(MAX_SPEAKER_TURNS),
  }),
  /** The closest voice profile per voice (KBC-071 FR-3), kept out of `raw`. */
  voiceMatches: z.array(voiceMatchSchema).max(MAX_VOICES).optional(),
});
export type CompleteDiarizeRequest = z.infer<
  typeof completeDiarizeRequestSchema
>;

/** The largest separation result the API takes. */
export const MAX_DIARIZATION_BYTES = 16 * 1024 * 1024;

/** POST /api/v1/media/:id/diarize: "Separar vozes", with the optional number of voices. */
export const diarizeRequestSchema = z.strictObject({
  voices: voiceCountSchema.nullable().optional(),
});
export type DiarizeRequest = z.infer<typeof diarizeRequestSchema>;

/** Where a media item's voice separation is: never asked, waiting, running, done, given up. */
export const DIARIZATION_STATUSES = [
  'none',
  'waiting',
  'diarizing',
  'done',
  'failed',
] as const;
export const diarizationStatusSchema = z.enum(DIARIZATION_STATUSES);
export type DiarizationStatus = z.infer<typeof diarizationStatusSchema>;

export const speakerTurnSchema = z.object({
  voice: voiceIndexSchema,
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
});
export type SpeakerTurn = z.infer<typeof speakerTurnSchema>;

/**
 * The voice of one segment of the current transcript (the one that speaks most of it), in
 * the transcript's order; null where no voice was found (silence, music).
 */
export const segmentVoiceSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  voice: voiceIndexSchema.nullable(),
});
export type SegmentVoice = z.infer<typeof segmentVoiceSchema>;

/** Who a voice is, as read (KBC-065 BR-2, BR-6): `name` is null but for a `person`. */
export const VOICE_LABEL_KINDS = ['person', 'audience', 'unnamed'] as const;
export const voiceLabelSchema = z.object({
  voice: voiceIndexSchema,
  kind: z.enum(VOICE_LABEL_KINDS),
  speakerId: z.uuid().nullable(),
  name: z.string().min(1).nullable(),
  /** The collection's main author: shown with ✦ (BR-2). */
  main: z.boolean(),
});
export type VoiceLabel = z.infer<typeof voiceLabelSchema>;

/** A voice joined to another (KBC-065 FR-2), kept so the join can be undone. */
export const mergedVoiceSchema = z.object({
  voice: voiceIndexSchema,
  into: voiceIndexSchema,
});
export type MergedVoice = z.infer<typeof mergedVoiceSchema>;

/**
 * The current separation of a recording, read against its current transcript. Voices joined
 * by a person read as one everywhere: `turns`, `voices`, `voiceCount` and `segments`.
 */
export const diarizationSchema = z.object({
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  /** The transcript the voices are shown on (the current one). */
  transcriptVersion: z.number().int().min(1),
  /** Made on an older transcript (BR-3): shown with "Feita sobre uma transcrição anterior". */
  staleTranscript: z.boolean(),
  requestedVoices: voiceCountSchema.nullable(),
  voiceCount: z.number().int().min(0).max(MAX_VOICES),
  voices: z.array(
    z.object({
      voice: voiceIndexSchema,
      speakingMs: z.number().int().min(0),
    }),
  ),
  turns: z.array(speakerTurnSchema),
  segments: z.array(segmentVoiceSchema),
  /** One per voice in `voices` (KBC-065). */
  labels: z.array(voiceLabelSchema),
  merged: z.array(mergedVoiceSchema),
  /** A new separation's names wait for "Confirmar nomes" (BR-5). */
  namesPending: z.boolean(),
});
export type Diarization = z.infer<typeof diarizationSchema>;

/** GET /api/v1/media/:id/speakers: for `media-edit` only (FR-4). */
export const mediaSpeakersSchema = z.object({
  mediaId: mediaIdSchema,
  status: diarizationStatusSchema,
  /** A transcriber that separates voices is on, off, or none is marked for it (AC-9). */
  transcriber: transcriberPresenceSchema,
  transcriberOffSince: z.iso.datetime().nullable(),
  /** "Separar vozes" is possible now: a current transcript and nothing queued or running. */
  canRequest: z.boolean(),
  /** The newest separation; null before the first. */
  diarization: diarizationSchema.nullable(),
  /** Names suggested by voice, waiting for a person (KBC-071). */
  voiceSuggestions: z.array(voiceProfileSuggestionSchema).default([]),
});
export type MediaSpeakers = z.infer<typeof mediaSpeakersSchema>;

/**
 * The voices on GET …/transcript (KBC-064 FR-4): the current separation, its voice per
 * segment carried by the transcript's own segments.
 */
export const transcriptSpeakersSchema = diarizationSchema.omit({
  segments: true,
});
export type TranscriptSpeakers = z.infer<typeof transcriptSpeakersSchema>;

/* ---------- Transcript for reading and subtitles (KBC-038) ---------- */

/**
 * One segment of the current transcript, already filtered (ADR 0023 §5), times in ms. For
 * whoever edits recordings, the voice that speaks most of it once voices are separated
 * (KBC-064 FR-3; null: none found); absent for everyone else.
 */
export const transcriptSegmentSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  text: z.string(),
  voice: voiceIndexSchema.nullable().optional(),
  /** Inside a track this person may not hear (KBC-106 BR-2): kept in place, with no text. */
  restricted: z.literal(true).optional(),
});
export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;

/** The most segments one request for words may ask (KBC-045): the panel's page. */
export const TRANSCRIPT_WORDS_MAX_SEGMENTS = 200;

/** GET /api/v1/media/:id/transcript/words: which segments (`from`, the first, and `count`). */
export const transcriptWordsQuerySchema = z.object({
  from: z.coerce.number().int().min(0).max(1_000_000),
  count: z.coerce.number().int().min(1).max(TRANSCRIPT_WORDS_MAX_SEGMENTS),
});
export type TranscriptWordsQuery = z.infer<typeof transcriptWordsQuerySchema>;

export const transcriptWordSchema = z.object({
  /**
   * The word's place in the whole transcript (KBC-093 FR-7), what a correction names. Absent
   * in words saved for offline listening before it existed.
   */
  position: z.number().int().min(0).optional(),
  /** The segment's index in the transcript. */
  segment: z.number().int().min(0),
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  text: z.string(),
});
export type TranscriptWord = z.infer<typeof transcriptWordSchema>;

/**
 * The words of a range of segments (KBC-045 FR-1), apart from the transcript so that reading
 * it never scans every word. A segment without word times has none here; `version` says
 * which transcript they belong to.
 */
export const mediaTranscriptWordsSchema = z.object({
  mediaId: mediaIdSchema,
  version: z.number().int().min(1),
  /** Goes up with each word correction or undo of this version (KBC-093 BR-4, ADR 0034 §2). */
  revision: z.number().int().min(0).default(0),
  words: z.array(transcriptWordSchema),
  /** The words of these segments the learning replaced (KBC-113 FR-5). */
  learned: z.array(learnedSpanSchema).default([]),
});
export type MediaTranscriptWords = z.infer<typeof mediaTranscriptWordsSchema>;

/** GET /api/v1/media/:id/transcript: the current version (the newest, KBC-036 BR-3). */
export const mediaTranscriptSchema = z.object({
  mediaId: mediaIdSchema,
  version: z.number().int().min(1),
  /** Goes up with each word correction or undo of this version (KBC-093 BR-4, ADR 0034 §2). */
  revision: z.number().int().min(0).default(0),
  /** `low`: always shown with the notice (KBC-036 BR-5, KBC-038 BR-2). */
  confidence: transcriptConfidenceSchema,
  segments: z.array(transcriptSegmentSchema),
  /** The current separation (KBC-064 FR-4): only for `media-edit`, once there is one. */
  speakers: transcriptSpeakersSchema.optional(),
  /**
   * Who each voice is, for everyone who may listen once voices are separated (KBC-065 FR-4,
   * KBC-151 BR-0); for whoever only listens, names waiting for confirmation read as unnamed.
   */
  voiceNames: z.array(voiceLabelSchema).optional(),
  /** The term list it was made with: for masters only (KBC-040 FR-4). */
  termList: transcriptTermListSchema.optional(),
});
export type MediaTranscript = z.infer<typeof mediaTranscriptSchema>;

/* ---------- Naming the voices (KBC-065, ADR 0029 §2) ---------- */

/** Which separation a change is about: voice numbers mean nothing in another version. */
export const separationVersionSchema = z.number().int().min(1);

/** PUT /api/v1/media/:id/voices/:voice: a speaker, the audience, or back to no name. */
export const nameVoiceRequestSchema = z
  .strictObject({
    version: separationVersionSchema,
    speakerId: z.uuid().nullable(),
    audience: z.boolean(),
  })
  .refine((one) => !(one.audience && one.speakerId !== null), {
    error: 'a voice is a speaker or the audience, not both',
  });
export type NameVoiceRequest = z.infer<typeof nameVoiceRequestSchema>;

/** POST /api/v1/media/:id/voices/merge: `voice` becomes part of `into`. */
export const mergeVoicesRequestSchema = z
  .strictObject({
    version: separationVersionSchema,
    voice: voiceIndexSchema,
    into: voiceIndexSchema,
  })
  .refine((one) => one.voice !== one.into, {
    error: 'a voice cannot join itself',
  });
export type MergeVoicesRequest = z.infer<typeof mergeVoicesRequestSchema>;

/** POST /api/v1/media/:id/voices/split: undoes a join. */
export const splitVoiceRequestSchema = z.strictObject({
  version: separationVersionSchema,
  voice: voiceIndexSchema,
});
export type SplitVoiceRequest = z.infer<typeof splitVoiceRequestSchema>;

/** POST /api/v1/media/:id/voices/confirm: "Confirmar nomes" (BR-5). */
export const confirmVoicesRequestSchema = z.strictObject({
  version: separationVersionSchema,
});
export type ConfirmVoicesRequest = z.infer<typeof confirmVoicesRequestSchema>;

/** PATCH /api/v1/media/transcribers/:id: what a paired transcriber may do (FR-6). */
export const TRANSCRIBER_KINDS = [
  'transcribe',
  'diarize',
  'voice-profile',
  /** "Publica no acervo" (KBC-099): writes track documents into the vault and runs kb. */
  'kb-publish',
] as const;
export const updateTranscriberRequestSchema = z.strictObject({
  kinds: z.array(z.enum(TRANSCRIBER_KINDS)).min(1),
});
export type UpdateTranscriberRequest = z.infer<
  typeof updateTranscriberRequestSchema
>;
