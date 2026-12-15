import {
  apiErrorCodeSchema,
  STUDY_CARD_MIN,
  type AnswerSource,
  pageSpanOf,
  type PageSpan,
  type ResearchEvent,
  type SavedResearchTurn,
  type StudyAnswers,
  type StudyGoalInput,
  type StudyLesson,
  type StudyNext,
  type StudyState,
  type StudySubject,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type { ResearchRunnerPort } from '../../ports/research-runner.js';
import type {
  StoredLesson,
  StudyKey,
  StudyStorePort,
} from '../../ports/study-store.js';
import type { VaultReaderPort } from '../../ports/vault-reader.js';
import { splitFrontmatter, type CatalogEntry } from '../catalog/index.js';
import { pendingTurn, recordTurn } from '../research/index.js';
import type { MapSection, MapSubject, StudyMap } from './study-map.js';
import {
  cardLines,
  commentQuestion,
  draftQuestion,
  fallbackCard,
  lessonQuestion,
  threeSentences,
  withUncitedTutor,
  type LessonSource,
} from './study-prompts.js';

/** The sections a lesson starts from (the dossier's central ones first). */
const MAX_LESSON_SECTIONS = 12;
/** A stored lesson keeps within what the lesson contract carries. */
const MAX_LESSON_SOURCES = 50;
const MAX_LESSON_CHARS = 40_000;

/** A body over the contract's size, cut at the last paragraph that fits. */
function clamped(body: string): string {
  if (body.length <= MAX_LESSON_CHARS) return body;
  const cut = body.slice(0, MAX_LESSON_CHARS);
  const paragraph = cut.lastIndexOf('\n\n');
  return paragraph > 0 ? cut.slice(0, paragraph) : cut;
}

/** A turn that failed becomes the error it ended with (nothing is kept from it). */
function succeeded(done: SavedResearchTurn): SavedResearchTurn {
  if (done.status !== 'failed') return done;
  const code = apiErrorCodeSchema.safeParse(done.error);
  throw new AppError(
    code.success ? code.data : 'PROVIDER_UNAVAILABLE',
    `The study turn failed: ${done.error ?? 'unknown'}`,
  );
}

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

export interface StudyServiceDeps {
  readonly store: StudyStorePort;
  readonly map: StudyMap;
  readonly vault: VaultReaderPort;
  /** A document of a collection, from the catalog. */
  readonly entryOf: (topic: string, id: string) => CatalogEntry | undefined;
  readonly titleOf: (topic: string) => string;
  readonly now: () => string;
}

/** A subject's lesson, or why there is none to generate (AC-4). */
export type LessonPlan =
  | { readonly kind: 'stored'; readonly lesson: StudyLesson }
  | { readonly kind: 'insufficient'; readonly lesson: StudyLesson }
  | {
      readonly kind: 'generate';
      readonly subject: MapSubject;
      readonly question: string;
    };

/** Study mode (KBC-200): goals, the map's subjects, lessons and where the person stopped. */
export class StudyService {
  constructor(private readonly deps: StudyServiceDeps) {}

  async state(key: StudyKey, view: LevelView): Promise<StudyState> {
    const subjects = await this.visibleSubjects(key.topic, view);
    const goal = this.deps.store.goal(key);
    const studied = goal ? this.deps.store.lessonNodes(key) : new Set<string>();
    const progress = goal ? this.deps.store.progress(key) : null;
    const list: StudySubject[] = (subjects ?? []).map((subject) => ({
      ...subject,
      studied: studied.has(subject.node),
    }));
    const nameOf = (node: string) =>
      list.find((subject) => subject.node === node)?.name ?? node;
    return {
      goal,
      subjects: list,
      next: goal ? nextActivity(list, progress?.node ?? null) : null,
      resume: progress
        ? {
            node: progress.node,
            name: nameOf(progress.node),
            nextStep: progress.nextStep,
            at: progress.at,
          }
        : null,
      mapMissing: subjects === null,
      hidden: this.deps.store.hidden(key.topic),
    };
  }

  /** A goal card drafted by the person's AI from their answers (FR-2), or one from the map. */
  async draft(
    key: StudyKey,
    answers: StudyAnswers,
    turn: StudyTurn,
  ): Promise<string[]> {
    const names = (
      (await this.visibleSubjects(key.topic, turn.view)) ?? []
    ).map((subject) => subject.name);
    const question = draftQuestion({
      topicTitle: this.deps.titleOf(key.topic),
      answers,
      subjects: names,
    });
    const answer = succeeded(await runTurn(key.topic, question, turn)).answer;
    const lines = cardLines(answer);
    return lines.length >= STUDY_CARD_MIN ? lines : fallbackCard(names);
  }

  saveGoal(
    key: StudyKey,
    goal: StudyGoalInput,
    view: LevelView,
  ): Promise<StudyState> {
    this.deps.store.saveGoal(key, goal, this.deps.now());
    return this.state(key, view);
  }

  /** A master hides study mode from a collection, or shows it again (D2). */
  setHidden(topic: string, hidden: boolean): void {
    this.deps.store.setHidden(topic, hidden, this.deps.now());
  }

  /** The collections whose study mode a master hid (D2), for the sidebar. */
  hiddenTopics(): string[] {
    return this.deps.store.hiddenTopics();
  }

  hidden(topic: string): boolean {
    return this.deps.store.hidden(topic);
  }

  deleteGoal(key: StudyKey): boolean {
    return this.deps.store.deleteGoal(key);
  }

  /** The stored lesson, the missing-material notice, or the question to generate it. */
  async plan(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<LessonPlan> {
    const goal = this.requireGoal(key);
    const subject = await this.subject(key.topic, node, view);
    const stored = this.deps.store.lesson(key, node);
    if (stored && this.seesAll(key.topic, stored, view))
      return { kind: 'stored', lesson: lessonOf(stored, 'ready') };
    // A source was restricted since: the lesson is written again from what is visible.
    if (stored) this.deps.store.deleteLesson(key, node);
    const sources = await this.visibleSources(key.topic, node, view);
    if (sources.length === 0)
      return { kind: 'insufficient', lesson: this.insufficient(subject) };
    return {
      kind: 'generate',
      subject,
      question: lessonQuestion({
        name: subject.name,
        description: subject.description,
        purpose: goal.answers.purpose,
        sources,
      }),
    };
  }

  /** Runs the lesson's turn and keeps it when it ended with text (BR-6); else null. */
  async generate(
    key: StudyKey,
    plan: Extract<LessonPlan, { kind: 'generate' }>,
    turn: StudyTurn,
  ): Promise<StudyLesson | null> {
    const done = await runTurn(key.topic, plan.question, turn);
    if (done.status === 'failed' || done.interrupted || !done.answer.trim())
      return null;
    const stored = this.deps.store.saveLesson(key, {
      node: plan.subject.node,
      name: plan.subject.name,
      body: clamped(withUncitedTutor(done.answer.trim())),
      sources: done.sources
        .filter((source): source is AnswerSource => !('restricted' in source))
        .slice(0, MAX_LESSON_SOURCES),
      engine: done.model,
      costUsd: done.billing === 'per-token' ? done.usd : 0,
      createdAt: this.deps.now(),
    });
    return lessonOf(stored, 'ready');
  }

  /** Closes a lesson (FR-5): the tutor's comment, and where the person stopped. */
  async close(
    key: StudyKey,
    closing: { readonly node: string; readonly summary: string },
    turn: StudyTurn,
  ): Promise<{ comment: string; nextStep: string }> {
    const { node, summary } = closing;
    this.requireGoal(key);
    const subject = await this.subject(key.topic, node, turn.view);
    if (!this.deps.store.lesson(key, node))
      throw new AppError('NOT_FOUND', 'No lesson to close');
    const done = succeeded(
      await runTurn(
        key.topic,
        commentQuestion({ name: subject.name, summary }),
        turn,
      ),
    );
    const comment = done.interrupted ? '' : threeSentences(done.answer);
    if (!comment)
      throw new AppError('PROVIDER_UNAVAILABLE', 'The tutor wrote no comment');
    const nextStep = await this.nextStepAfter(key, subject, turn.view);
    this.deps.store.saveProgress(key, {
      node,
      summary,
      comment,
      nextStep,
      at: this.deps.now(),
    });
    return { comment, nextStep };
  }

  /** "Estudar <next>" after a subject, or "Rever <it>" when nothing else is left. */
  private async nextStepAfter(
    key: StudyKey,
    subject: MapSubject,
    view: LevelView,
  ): Promise<string> {
    const subjects = (await this.visibleSubjects(key.topic, view)) ?? [];
    const studied = this.deps.store.lessonNodes(key);
    const next = nextActivity(
      subjects.map((s) => ({ ...s, studied: studied.has(s.node) })),
      subject.node,
    );
    return next && next.node !== subject.node
      ? `Estudar ${next.name}`
      : `Rever ${subject.name}`;
  }

  private requireGoal(key: StudyKey) {
    const goal = this.deps.store.goal(key);
    if (!goal) throw new AppError('NOT_FOUND', 'No study goal');
    return goal;
  }

  private async subject(
    topic: string,
    node: string,
    view: LevelView,
  ): Promise<MapSubject> {
    const subject = (await this.visibleSubjects(topic, view))?.find(
      (s) => s.node === node,
    );
    if (!subject) throw new AppError('NOT_FOUND', 'No such subject');
    return subject;
  }

  /**
   * The map's subjects the person may know of (BR-5, as KBC-144 BR-1): a subject whose
   * dossier points only at documents above their level is left out, name and all.
   */
  private async visibleSubjects(
    topic: string,
    view: LevelView,
  ): Promise<readonly MapSubject[] | null> {
    const subjects = await this.deps.map.subjects(topic);
    if (!subjects) return null;
    const placed = (await this.deps.map.placedDocs(topic)) ?? new Map();
    const kept: MapSubject[] = [];
    for (const subject of subjects) {
      // The tree's placements decide; a dossier only for a subject the tree places nothing in.
      const docs =
        placed.get(subject.node) ??
        (await this.deps.map.dossierDocs(topic, subject.node));
      if (
        !docs?.size ||
        [...docs].some((doc) => this.visible(topic, doc, view))
      )
        kept.push(subject);
    }
    return kept;
  }

  /**
   * Judged as a research source is (conversation-mask's `visibilityIn`): a sub-collection's
   * document where it really is (ADR 0028); one gone from the catalog open without a scale
   * and closed with one (fail-closed).
   */
  private visible(topic: string, doc: string, view: LevelView): boolean {
    const entry = this.deps.entryOf(topic, doc);
    if (!entry) return view.allows(topic, { id: doc, media: null });
    return view.allows(entry.home?.topic ?? topic, {
      id: entry.home?.id ?? entry.id,
      media: entry.media,
    });
  }

  /** Whether every source of a stored lesson is still visible to the person (BR-5). */
  private seesAll(
    topic: string,
    stored: StoredLesson,
    view: LevelView,
  ): boolean {
    return stored.sources.every((source) =>
      this.visible(topic, source.id, view),
    );
  }

  /**
   * The dossier's sections in documents the person may see (BR-5), one per document, with
   * the pages the dossier's sections of it cover (KBC-199).
   */
  private async visibleSources(
    topic: string,
    node: string,
    view: LevelView,
  ): Promise<LessonSource[]> {
    const sections = (await this.deps.map.sections(topic, node)) ?? [];
    const byDoc = new Map<string, MapSection[]>();
    for (const section of sections.slice(0, MAX_LESSON_SECTIONS * 4)) {
      if (!this.visible(topic, section.doc, view)) continue;
      byDoc.set(section.doc, [...(byDoc.get(section.doc) ?? []), section]);
    }
    const out: LessonSource[] = [];
    for (const [doc, placed] of [...byDoc].slice(0, MAX_LESSON_SECTIONS)) {
      const entry = this.deps.entryOf(topic, doc);
      const text = await this.deps.vault.readDocument(topic, doc);
      if (!entry || text === null) continue;
      const body = splitFrontmatter(text).body.normalize('NFC');
      if (!body.trim()) continue;
      out.push({
        title: entry.title,
        pages: spanOf(body, placed, entry.original?.name),
      });
    }
    return out;
  }

  private insufficient(subject: MapSubject): StudyLesson {
    return {
      node: subject.node,
      name: subject.name,
      status: 'insufficient',
      body: [
        `O acervo ainda não tem trechos que você possa ler sobre ${subject.name}.`,
        '',
        'Para estudar este assunto, falta consultar:',
        `- o material da disciplina sobre ${subject.name} (apostila, slides ou capítulo do livro);`,
        '- as anotações de aula desse tema.',
        '',
        'Quando o material entrar no acervo, a aula pode ser gerada.',
      ].join('\n'),
      sources: [],
      costUsd: null,
      createdAt: this.deps.now(),
    };
  }
}

/** The pages the dossier's sections of one document cover, first to last. */
function spanOf(
  body: string,
  sections: readonly MapSection[],
  original: string | undefined,
): PageSpan | null {
  const spans = sections
    .map((section) =>
      pageSpanOf(
        body,
        { start: section.start, end: Math.min(section.end, body.length) },
        original ? { name: original } : null,
      ),
    )
    .filter((span): span is PageSpan => span !== null);
  const [first] = spans;
  if (!first) return null;
  const same = spans.filter((span) => span.kind === first.kind);
  return {
    kind: first.kind,
    from: Math.min(...same.map((span) => span.from)),
    to: Math.max(...same.map((span) => span.to)),
  };
}

/**
 * The one next activity (FR-3): the first subject not studied after the one the person
 * stopped at, in the tree's order; with no progress, the tree's first subject.
 */
export function nextActivity(
  subjects: readonly StudySubject[],
  stoppedAt: string | null,
): StudyNext | null {
  const at = stoppedAt
    ? subjects.findIndex((subject) => subject.node === stoppedAt)
    : -1;
  const after = [...subjects.slice(at + 1), ...subjects.slice(0, at + 1)];
  const next = after.find((subject) => !subject.studied);
  if (next)
    return {
      node: next.node,
      name: next.name,
      reason: stoppedAt ? 'continue' : 'first',
    };
  const last = subjects.at(-1);
  return last ? { node: last.node, name: last.name, reason: 'done' } : null;
}

function lessonOf(
  stored: StoredLesson,
  status: StudyLesson['status'],
): StudyLesson {
  return {
    node: stored.node,
    name: stored.name,
    status,
    body: stored.body,
    sources: [...stored.sources],
    costUsd: stored.costUsd,
    createdAt: stored.createdAt,
  };
}

/** One research turn as the person's AI runs it, assembled as the history keeps it. */
async function runTurn(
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
