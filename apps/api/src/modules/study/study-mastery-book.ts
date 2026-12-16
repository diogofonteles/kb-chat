import type {
  StudyDiagnostic,
  StudyDiagnosticAnswer,
  StudyEvidence,
  StudyKnownFrom,
  StudyMastery,
  StudyPath,
  StudyPathEntry,
  StudyProgress,
  StudyProgressAdjust,
  StudyProgressGoal,
  StudyProgressSubject,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type {
  StoredDiagnostic,
  StoredEvidence,
} from '../../ports/study-evidence.js';
import type { StudyKey, StudyStorePort } from '../../ports/study-store.js';
import {
  DIAGNOSTIC_MIN,
  diagnosticQuestion,
  parseDiagnostic,
} from './progress-prompts.js';
import { parseCorrection } from './study-activities.js';
import {
  externalGoal,
  fragileOf,
  masteryOf,
  reached,
  RIGHT_SCORE,
} from './study-mastery.js';
import { correctionQuestion } from './study-prompts.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';

export interface MasteryHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  /** The path as the person sees it, only its subjects they see; null without one. */
  readonly path: (key: StudyKey, view: LevelView) => Promise<StudyPath | null>;
  /** A subject proved known: the path marks it, and the next activity moves on (BR-3). */
  readonly known: (key: StudyKey, node: string) => void;
}

/** KBC-205: the state per subject, the panel per goal line and the initial diagnostic. */
export class StudyMasteryBook {
  constructor(private readonly host: MasteryHost) {}

  /** FR-3: per goal line, its subjects at autonomous or above, and each subject's last fact. */
  async progress(key: StudyKey, view: LevelView): Promise<StudyProgress> {
    const goal = this.host.store.goal(key);
    if (!goal) throw new AppError('NOT_FOUND', 'No goal yet');
    const path = await this.host.path(key, view);
    const facts: Facts = {
      evidence: this.host.store.evidence.all(key),
      adjustments: this.host.store.evidence.adjustments(key),
      mastered: this.host.store.tutor.mastered(key),
    };
    const evidence = facts.evidence;
    const subjects = (path?.items ?? []).map((entry) =>
      this.subjectOf(entry, facts),
    );
    const goals = goal.card.map((text, at) =>
      goalOf({ line: at + 1, text }, { path, subjects, evidence }),
    );
    return { goals, subjects, diagnostic: this.diagnosticOf(key) };
  }

  /** BR-5: a state set by hand (or cleared); BR-6: a record of a practice done outside. */
  async adjust(
    key: StudyKey,
    change: StudyProgressAdjust,
    view: LevelView,
  ): Promise<StudyProgress> {
    if (change.kind === 'external') this.record(key, change);
    else {
      await this.onPath(key, change.node, view);
      const mastery = change.kind === 'mastery' ? change.mastery : null;
      this.host.store.evidence.adjust(key, change.node, mastery);
    }
    return this.progress(key, view);
  }

  /** FR-2: the open diagnostic, or a new one over the path's subjects (BR-3). */
  async diagnose(key: StudyKey, turn: StudyTurn): Promise<StudyDiagnostic> {
    const open = this.host.store.evidence.diagnostic(key);
    if (open && open.index < open.questions.length) return viewOf(open);
    const path = await this.host.path(key, turn.view);
    const subjects = path?.items ?? [];
    if (!subjects.length)
      throw new AppError('STUDY_DIAGNOSTIC_NO_PATH', 'No path to ask about');
    const done = succeeded(
      await runTurn(key.topic, diagnosticQuestion(subjects), turn),
    );
    const questions = parseDiagnostic(done.answer, subjects);
    if (questions.length < DIAGNOSTIC_MIN)
      throw new AppError('PROVIDER_UNAVAILABLE', 'The diagnostic came short');
    const fresh: StoredDiagnostic = { questions, index: 0, results: {} };
    // Two starts at once: the first one written is the diagnostic, the other reads it.
    if (!this.host.store.evidence.saveDiagnostic(key, fresh, open))
      return this.diagnosticOf(key) ?? viewOf(fresh);
    return viewOf(fresh);
  }

  /** One answer graded; the last one marks what is known and what is fragile (BR-3). */
  async answer(
    key: StudyKey,
    sent: StudyDiagnosticAnswer,
    turn: StudyTurn,
  ): Promise<StudyDiagnostic> {
    const before = this.host.store.evidence.diagnostic(key);
    if (!before) throw new AppError('NOT_FOUND', 'No diagnostic open');
    // A page left behind, the diagnostic finished in another tab included.
    const question = before.questions[before.index];
    if (sent.question !== before.index + 1 || !question) throw moved();
    const right = await this.grade(
      key,
      { question, answer: sent.answer },
      turn,
    );
    const after = advanced(before, question.node, right);
    if (!this.host.store.evidence.saveDiagnostic(key, after, before))
      throw moved();
    this.host.store.evidence.add(key, {
      node: question.node,
      kind: 'diagnostic',
      right,
      support: 'alone',
      at: this.host.now(),
    });
    if (after.index >= after.questions.length) this.settle(key, after);
    return viewOf(after);
  }

  private async grade(
    key: StudyKey,
    at: {
      readonly question: StoredDiagnostic['questions'][number];
      readonly answer: string;
    },
    turn: StudyTurn,
  ): Promise<boolean> {
    const question = correctionQuestion({
      name: at.question.name,
      activity: at.question.body,
      key: at.question.key,
      answer: at.answer,
    });
    const done = succeeded(await runTurn(key.topic, question, turn));
    const read = done.interrupted ? null : parseCorrection(done.answer);
    if (!read)
      throw new AppError('PROVIDER_UNAVAILABLE', 'The tutor wrote no reading');
    return read.score >= RIGHT_SCORE;
  }

  /** BR-3: a subject answered right with no miss is known: it leaves the next activity. */
  private settle(key: StudyKey, done: StoredDiagnostic): void {
    for (const [node, result] of Object.entries(done.results))
      if (result.right > 0 && result.wrong === 0) this.host.known(key, node);
  }

  private record(
    key: StudyKey,
    change: Extract<StudyProgressAdjust, { kind: 'external' }>,
  ): void {
    const lines = this.host.store.goal(key)?.card.length ?? 0;
    if (change.line > lines)
      throw new AppError('NOT_FOUND', 'No such goal line');
    this.host.store.evidence.add(key, {
      node: goalNode(change.line),
      kind: 'external',
      right: true,
      support: 'alone',
      at: this.host.now(),
      note: change.note,
    });
  }

  private async onPath(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<void> {
    const path = await this.host.path(key, view);
    if (!path?.items.some((entry) => entry.node === node))
      throw new AppError('NOT_FOUND', 'No such subject on the path');
  }

  private subjectOf(entry: StudyPathEntry, facts: Facts): StudyProgressSubject {
    const own = facts.evidence.filter((one) => one.node === entry.node);
    const knownFrom = knownFromOf(entry, own, facts.mastered);
    const adjusted = facts.adjustments.get(entry.node);
    const last = own.at(-1);
    return {
      node: entry.node,
      name: entry.name,
      mastery: adjusted ?? masteryOf(own, knownFrom),
      adjusted: adjusted !== undefined,
      knownFrom,
      fragile: fragileOf(own),
      last: last ? withoutNode(last) : null,
    };
  }

  private diagnosticOf(key: StudyKey): StudyDiagnostic | null {
    const stored = this.host.store.evidence.diagnostic(key);
    return stored ? viewOf(stored) : null;
  }
}

/** What the panel reads once per request. */
interface Facts {
  readonly evidence: readonly StoredEvidence[];
  readonly adjustments: ReadonlyMap<string, StudyMastery>;
  readonly mastered: ReadonlySet<string>;
}

/** Where "já sei" came from: the tutor's check, the diagnostic, or the person on the path. */
function knownFromOf(
  entry: StudyPathEntry,
  own: readonly StoredEvidence[],
  mastered: ReadonlySet<string>,
): StudyKnownFrom | null {
  if (!entry.known) return null;
  if (mastered.has(entry.node)) return 'tutor';
  return own.some((one) => one.kind === 'diagnostic' && one.right)
    ? 'diagnostic'
    : 'path';
}

const moved = () =>
  new AppError('STUDY_DIAGNOSTIC_MOVED', 'The diagnostic moved on');

/** BR-4: one goal line, with its subjects reached, what is missing and its own records. */
function goalOf(
  line: { readonly line: number; readonly text: string },
  at: {
    readonly path: StudyPath | null;
    readonly subjects: readonly StudyProgressSubject[];
    readonly evidence: readonly StoredEvidence[];
  },
): StudyProgressGoal {
  const nodes = new Set(
    (at.path?.items ?? [])
      .filter((entry) => entry.goals.includes(line.line))
      .map((entry) => entry.node),
  );
  const mine = at.subjects.filter((one) => nodes.has(one.node));
  const records = at.evidence
    .filter((one) => one.node === goalNode(line.line))
    .map(withoutNode)
    .reverse();
  return {
    ...line,
    reached: mine.filter((one) => reached(one.mastery)).length,
    total: mine.length,
    subjects: mine.map((one) => one.node),
    external: externalGoal(line.text),
    records,
  };
}

const goalNode = (line: number): string => `goal:${line}`;

const withoutNode = (one: StoredEvidence): StudyEvidence => ({
  kind: one.kind,
  right: one.right,
  support: one.support,
  at: one.at,
  note: one.note,
});

/** The diagnostic as the page sees it: the question to answer, never a key. */
function viewOf(stored: StoredDiagnostic): StudyDiagnostic {
  const question = stored.questions[stored.index];
  const results = Object.entries(stored.results);
  const finished = !question;
  const named = (node: string) =>
    stored.questions.find((one) => one.node === node)?.name ?? node;
  return {
    total: stored.questions.length,
    current: question ? stored.index + 1 : null,
    question: question?.body ?? null,
    subject: question?.name ?? null,
    known: finished
      ? results
          .filter(([, r]) => r.right > 0 && r.wrong === 0)
          .map(([n]) => named(n))
      : [],
    fragile: finished
      ? results.filter(([, r]) => !r.last).map(([n]) => named(n))
      : [],
  };
}

function advanced(
  before: StoredDiagnostic,
  node: string,
  right: boolean,
): StoredDiagnostic {
  const was = before.results[node] ?? { right: 0, wrong: 0, last: right };
  const now = right
    ? { ...was, right: was.right + 1, last: true }
    : { ...was, wrong: was.wrong + 1, last: false };
  return {
    ...before,
    index: before.index + 1,
    results: { ...before.results, [node]: now },
  };
}
