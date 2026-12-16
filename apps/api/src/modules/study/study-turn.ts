import {
  apiErrorCodeSchema,
  type ResearchEvent,
  type SavedResearchTurn,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type { ResearchRunnerPort } from '../../ports/research-runner.js';
import { pendingTurn, recordTurn } from '../research/index.js';

/** What a lesson or a draft runs as: the person's research turn (decision of KBC-200). */
export interface StudyTurn {
  readonly runner: ResearchRunnerPort;
  readonly view: LevelView;
  readonly signal: AbortSignal;
  /** Each event as it comes (a lesson streams, NFR-1). */
  readonly onEvent?: (event: ResearchEvent) => void;
  /** Where a failed turn is logged. */
  readonly log?: { warn: (detail: object, message: string) => void };
}

/** A turn that failed becomes the error it ended with (nothing is kept from it). */
export function succeeded(done: SavedResearchTurn): SavedResearchTurn {
  if (done.status !== 'failed') return done;
  const code = apiErrorCodeSchema.safeParse(done.error);
  throw new AppError(
    code.success ? code.data : 'PROVIDER_UNAVAILABLE',
    `The study turn failed: ${done.error ?? 'unknown'}`,
  );
}

/** One research turn as the person's AI runs it, assembled as the history keeps it. */
export async function runTurn(
  topic: string,
  question: string,
  turn: StudyTurn,
): Promise<SavedResearchTurn> {
  const events: ResearchEvent[] = [];
  const emit = (event: ResearchEvent) => {
    events.push(event);
    turn.onEvent?.(event);
  };
  await streamTurn({ topic, question, turn }, emit);
  const pending = pendingTurn({
    id: 'study',
    question,
    profile: 'fast',
    at: new Date().toISOString(),
  });
  return recordTurn(pending, events);
}

/** The turn's events, from `start` to `done` or `error`; a failure becomes `error`. */
async function streamTurn(
  call: {
    readonly topic: string;
    readonly question: string;
    readonly turn: StudyTurn;
  },
  emit: (event: ResearchEvent) => void,
): Promise<void> {
  const { runner, view, signal } = call.turn;
  await runner.resolveModel?.().catch(() => undefined);
  emit({ type: 'start', model: runner.model, billing: runner.billing });
  try {
    const input = { topic: call.topic, question: call.question, history: [] };
    for await (const event of runner.run({
      ...input,
      profile: 'fast',
      view,
      signal,
    }))
      emit(event);
  } catch (err) {
    call.turn.log?.warn({ err }, 'study turn failed');
    emit({
      type: 'error',
      code: err instanceof AppError ? err.code : 'INTERNAL',
    });
  }
}
