import type {
  ResearchBilling,
  ResearchEvent,
  ResearchProfile,
  ResearchTurn,
  SweepCursor,
} from '@kb-chat/contracts';
import type { AgentLlmPort } from './llm.js';
import type { SpendLedgerPort } from './spend-ledger.js';
import type { LevelView } from './level-view.js';
import type { TrackShelf } from './track-shelf.js';

export interface ResearchInput {
  readonly topic: string;
  readonly question: string;
  readonly history: readonly ResearchTurn[];
  /** Step budget and prompt of the turn (KBC-011); the model was chosen with the runner. */
  readonly profile: ResearchProfile;
  readonly signal: AbortSignal;
  /** "Continuar varredura" (KBC-030): the exhaustive sweep resumes from this cursor. */
  readonly sweep?: SweepCursor;
  /** Model requests the turn may make (the house's free requests left, KBC-030). */
  readonly requestBudget?: number;
  /** The tracks this person may research (KBC-099); without it, texts only. */
  readonly tracks?: TrackShelf;
  /**
   * What the person (the one a master acts as) may see of the collection (ADR 0036 §7,
   * KBC-104): every tool, the sweep and the turn's MCP endpoint go through it.
   */
  readonly view: LevelView;
}

/**
 * Runs one research turn (ADR 0006) and streams its events. Two implementations:
 * the in-API tool loop over an AgentLlmPort (per-token providers) and Claude Code / Codex
 * driving the same tools over MCP (subscriptions, KBC-007).
 */
export interface ResearchRunnerPort {
  readonly model: string;
  readonly billing: ResearchBilling;
  /**
   * Finds out the model when that takes a moment (Codex's default, KBC-196), so the turn's
   * `start` names it; absent: `model` is known at once.
   */
  resolveModel?(): Promise<void>;
  configured(): boolean;
  run(input: ResearchInput): AsyncIterable<ResearchEvent>;
}

/** Whose spend a per-token turn checks and records, with the cap read on every check. */
export interface SpendScope {
  readonly principal: string;
  readonly dailyCapUsd: () => number;
  /** Where the spend goes; default the main ledger (the house has its own, KBC-022). */
  readonly ledger?: SpendLedgerPort;
}

/** The deep profile a fast turn may escalate to (ADR 0009). */
export interface Escalation<T> {
  /** The deep model (a per-token adapter, or a CLI model id). */
  readonly deep: T;
  /** Read on every turn: Settings' "Aprofundar automaticamente". */
  readonly enabled: () => boolean;
}

/** Builds the in-API tool loop (KBC-008) over a per-token model. */
export type PerTokenRunnerFactory = (
  llm: AgentLlmPort,
  scope: SpendScope,
  escalation?: Escalation<AgentLlmPort>,
) => ResearchRunnerPort;
