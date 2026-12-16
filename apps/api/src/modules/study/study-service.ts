import {
  STUDY_CARD_MIN,
  studyAnswersSchema,
  type AnswerSource,
  pageSpanOf,
  type PageSpan,
  type StudyAnswers,
  type StudyGoal,
  type StudyGoalInput,
  type StudyLesson,
  type StudyNext,
  type StudyPath,
  type StudyState,
  type StudyTutorDetour,
  type StudySubject,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type {
  StoredLesson,
  StudyKey,
  StudyStorePort,
} from '../../ports/study-store.js';
import type { VaultReaderPort } from '../../ports/vault-reader.js';
import { splitFrontmatter, type CatalogEntry } from '../catalog/index.js';
import type { MapSection, MapSubject, StudyMap } from './study-map.js';
import { StudyPaths } from './study-paths.js';
import { StudyPractice, hideKey, type PracticeHost } from './study-practice.js';
import { StudyMasteryBook } from './study-mastery-book.js';
import { StudyCourseBook, type CourseHost } from './study-course-book.js';
import { StudyPlanBook, type PlanHost } from './study-plan-book.js';
import { StudyTutor, type TutorHost } from './study-tutor.js';
import { StudyReviews } from './study-reviews.js';
import { parseActivities, splitKey } from './study-activities.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';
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

export interface StudyServiceDeps {
  readonly store: StudyStorePort;
  readonly map: StudyMap;
  readonly vault: VaultReaderPort;
  /** A document of a collection, from the catalog. */
  readonly entryOf: (topic: string, id: string) => CatalogEntry | undefined;
  /** The collection's documents, for the path's syllabus and its changes (KBC-201). */
  readonly entriesOf: (topic: string) => readonly CatalogEntry[];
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
  /** The study path (KBC-201). */
  readonly paths: StudyPaths;
  /** Exercises, corrections and interleaving (KBC-202). */
  readonly practice: StudyPractice;
  /** Spaced review (KBC-203). */
  readonly reviews: StudyReviews;
  /** The tutor beside a lesson (KBC-204). */
  readonly tutor: StudyTutor;
  readonly mastery: StudyMasteryBook;
  /** The plan by time and device (KBC-206). */
  readonly plans: StudyPlanBook;
  /** The person's course grid and the plan across goals (KBC-207). */
  readonly courses: StudyCourseBook;

  constructor(private readonly deps: StudyServiceDeps) {
    this.paths = new StudyPaths({
      store: deps.store,
      now: deps.now,
      titleOf: deps.titleOf,
      entriesOf: deps.entriesOf,
      readDocument: (topic, id) => deps.vault.readDocument(topic, id),
      visibleSubjects: (topic, view) => this.visibleSubjects(topic, view),
      visible: (topic, doc, view) => this.visible(topic, doc, view),
    });
    this.reviews = new StudyReviews({
      store: deps.store,
      now: deps.now,
      visible: (topic, doc, view) => this.visible(topic, doc, view),
      subjects: (topic, view) => this.visibleNodes(topic, view),
    });
    this.practice = new StudyPractice(this.practiceHost());
    this.tutor = new StudyTutor(this.tutorHost());
    this.mastery = new StudyMasteryBook({
      store: deps.store,
      now: deps.now,
      path: (key, view) => this.visiblePath(key, view),
      known: (key, node) => this.passed(key, node),
    });
    this.plans = new StudyPlanBook(this.planHost());
    this.courses = new StudyCourseBook(this.courseHost());
  }

  private courseHost(): CourseHost {
    return {
      store: this.deps.store,
      now: this.deps.now,
      titleOf: this.deps.titleOf,
      hidden: (topic) => this.deps.store.hidden(topic),
      ensureGoal: (key, purpose, view) => this.ensureGoal(key, purpose, view),
      glance: (key, query, view) => this.plans.glance(key, query, view),
    };
  }

  /** KBC-207 FR-2: a linked discipline's goal, its card from the map's subjects (no AI). */
  private async ensureGoal(
    key: StudyKey,
    purpose: string,
    view: LevelView,
  ): Promise<void> {
    if (this.deps.store.goal(key)) return;
    const names = ((await this.visibleSubjects(key.topic, view)) ?? []).map(
      (subject) => subject.name,
    );
    const answers = studyAnswersSchema.parse({ purpose });
    this.deps.store.saveGoal(
      key,
      { answers, card: fallbackCard(names) },
      this.deps.now(),
    );
  }

  private planHost(): PlanHost {
    return {
      store: this.deps.store,
      now: this.deps.now,
      path: (key, view) => this.visiblePath(key, view),
      subjects: async (key, view) =>
        (await this.visibleSubjects(key.topic, view)) ?? [],
      due: async (key, view) => (await this.reviews.summary(key, view)).due,
    };
  }

  /** KBC-205: the path with only the subjects the person sees today. */
  private async visiblePath(
    key: StudyKey,
    view: LevelView,
  ): Promise<StudyPath | null> {
    if (!this.deps.store.goal(key)) return null;
    const path = await this.paths.view(key, view, this.studied(key));
    const visible = await this.visibleNodes(key.topic, view);
    return (
      path && {
        ...path,
        items: path.items.filter((one) => visible?.has(one.node) ?? true),
      }
    );
  }

  private practiceHost(): PracticeHost {
    return {
      corrected: (key, node, correction) =>
        this.reviews.fromError(key, { node, correction }),
      store: this.deps.store,
      now: this.deps.now,
      titleOf: this.deps.titleOf,
      lesson: (key, node, view) => this.visibleLesson(key, node, view),
      studied: (key, view) => this.studiedVisible(key, view),
      related: (key, view) => this.related(key, view),
      seesAll: (topic, sources, view) =>
        sources.every((source) => this.visible(topic, source.id, view)),
    };
  }

  private tutorHost(): TutorHost {
    return {
      store: this.deps.store,
      now: this.deps.now,
      lesson: (key, node, view) => this.visibleLesson(key, node, view),
      prerequisites: (key, node, view) => this.prerequisites(key, node, view),
      visible: (topic, doc, view) => this.visible(topic, doc, view),
      passed: (key, node) => this.passed(key, node),
    };
  }

  /** KBC-204 BR-2: the subject's prerequisites on the path that the person sees. */
  private async prerequisites(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<StudyTutorDetour[]> {
    const path = await this.paths.view(key, view, this.studied(key));
    const items = new Map((path?.items ?? []).map((item) => [item.node, item]));
    const seen = await this.visibleNodes(key.topic, view);
    return (items.get(node)?.requires ?? [])
      .filter((need) => seen === null || seen.has(need))
      .flatMap((need) => {
        const item = items.get(need);
        return item ? [{ node: item.node, name: item.name }] : [];
      });
  }

  /** KBC-204 BR-4: a subject proved known passes on the path, so the next one unlocks. */
  private passed(key: StudyKey, node: string): void {
    const path = this.deps.store.path(key);
    if (!path?.items.some((item) => item.node === node)) return;
    this.paths.edit(key, { kind: 'known', node, value: true });
  }

  /** The person's goal in the collection, or null. */
  goal(key: StudyKey): StudyGoal | null {
    return this.deps.store.goal(key);
  }

  /** The ids of the subjects the person sees today (KBC-203: their cards are shown). */
  private async visibleNodes(
    topic: string,
    view: LevelView,
  ): Promise<ReadonlySet<string> | null> {
    const subjects = await this.visibleSubjects(topic, view);
    return subjects && new Set(subjects.map((one) => one.node));
  }

  /** The subjects whose lesson the person has (KBC-201: what unlocks the path). */
  studied(key: StudyKey): ReadonlySet<string> {
    return this.deps.store.lessonNodes(key);
  }

  async state(key: StudyKey, view: LevelView): Promise<StudyState> {
    const subjects = await this.visibleSubjects(key.topic, view);
    const goal = this.deps.store.goal(key);
    const studied = goal ? this.deps.store.lessonNodes(key) : new Set<string>();
    const progress = goal ? this.deps.store.progress(key) : null;
    const list: StudySubject[] = (subjects ?? []).map((subject) => ({
      ...subject,
      studied: studied.has(subject.node),
    }));
    const path = goal ? await this.paths.view(key, view, studied) : null;
    const nameOf = (node: string) =>
      [...list, ...(path?.items ?? [])].find((one) => one.node === node)
        ?.name ?? node;
    return {
      goal,
      subjects: list,
      path,
      next: goal ? this.nextOf(path, list, progress?.node ?? null) : null,
      resume: progress
        ? {
            node: progress.node,
            name: nameOf(progress.node),
            nextStep: progress.nextStep,
            at: progress.at,
          }
        : null,
      mapMissing: subjects === null,
      ...(await this.extras(key, view)),
    };
  }

  /** D2's flag and the interleaved list (KBC-202 FR-4). */
  private async extras(key: StudyKey, view: LevelView) {
    return {
      hidden: this.deps.store.hidden(key.topic),
      interleaved: await this.practice.interleaved(key, view),
      review: await this.reviews.summary(key, view),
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
    const before = this.deps.store.goal(key)?.answers.examDate ?? '';
    this.deps.store.saveGoal(key, goal, this.deps.now());
    // BR-6 only when the date changes: saving the goal again must not make reviewed cards due.
    if (goal.answers.examDate !== before) this.reviews.examChanged(key);
    return this.state(key, view);
  }

  /** A master hides study mode from a collection, or shows it again (D2). */
  setHidden(topic: string, hidden: boolean): void {
    this.deps.store.setHidden(topic, hidden, this.deps.now());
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
    const subject = await this.subject(key, node, view);
    const stored = this.deps.store.lesson(key, node);
    if (stored && this.seesAll(key.topic, stored, view))
      return { kind: 'stored', lesson: this.lessonOf(key, stored) };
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

  /** KBC-208: a kept lesson the person may read today, as stored (its text and version). */
  async keptLesson(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<StoredLesson> {
    const plan = await this.plan(key, node, view);
    const stored = this.deps.store.lesson(key, node);
    if (plan.kind !== 'stored' || !stored)
      throw new AppError('NOT_FOUND', 'The lesson was not generated yet');
    return stored;
  }

  /** Runs the lesson's turn and keeps it when it ended with text (BR-6); else null. */
  async generate(
    key: StudyKey,
    plan: Extract<LessonPlan, { kind: 'generate' }>,
    turn: StudyTurn,
  ): Promise<StudyLesson | null> {
    const done = await runTurn(key.topic, plan.question, hideKey(turn));
    if (done.status === 'failed' || done.interrupted || !done.answer.trim())
      return null;
    const answer = withUncitedTutor(done.answer.trim());
    const stored = this.deps.store.saveLesson(key, {
      node: plan.subject.node,
      name: plan.subject.name,
      // The key stays out of the body the page reads (BR-3).
      body: clamped(splitKey(answer)[0].trim()),
      activities: parseActivities(answer),
      sources: done.sources
        .filter((source): source is AnswerSource => !('restricted' in source))
        .slice(0, MAX_LESSON_SOURCES),
      engine: done.model,
      costUsd: done.billing === 'per-token' ? done.usd : 0,
      createdAt: this.deps.now(),
    });
    return this.lessonOf(key, stored);
  }

  /** A kept lesson as the page reads it: activities in BR-1's order, with the corrections. */
  lessonOf(key: StudyKey, stored: StoredLesson): StudyLesson {
    return {
      ...lessonOf(stored, 'ready'),
      ...this.practice.lessonParts(key, stored),
    };
  }

  /** A kept lesson the person may open today (KBC-202: more and corrections go through it). */
  private async visibleLesson(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<StoredLesson> {
    await this.subject(key, node, view);
    const stored = this.deps.store.lesson(key, node);
    if (!stored || !this.seesAll(key.topic, stored, view))
      throw new AppError('NOT_FOUND', 'No lesson');
    return stored;
  }

  /** The subjects studied that the person still sees (KBC-202 BR-6). */
  private async studiedVisible(
    key: StudyKey,
    view: LevelView,
  ): Promise<Set<string>> {
    const visible = new Set(
      ((await this.visibleSubjects(key.topic, view)) ?? []).map(
        (one) => one.node,
      ),
    );
    return new Set(
      [...this.deps.store.closedNodes(key)].filter((node) => visible.has(node)),
    );
  }

  /** KBC-202 BR-6: one subject needs the other on the path, or the map gives them one parent. */
  private async related(
    key: StudyKey,
    view: LevelView,
  ): Promise<(a: string, b: string) => boolean> {
    const parents = new Map(
      ((await this.visibleSubjects(key.topic, view)) ?? []).map((one) => [
        one.node,
        one.parent ?? null,
      ]),
    );
    const needs = new Map(
      (this.deps.store.path(key)?.items ?? []).map((item) => [
        item.node,
        item.requires,
      ]),
    );
    const needsOf = (a: string, b: string) =>
      needs.get(a)?.includes(b) === true;
    return (a, b) => {
      const parent = parents.get(a);
      const sameParent =
        parent !== undefined && parent !== null && parent === parents.get(b);
      return sameParent || needsOf(a, b) || needsOf(b, a);
    };
  }

  /** Closes a lesson (FR-5): the tutor's comment, and where the person stopped. */
  async close(
    key: StudyKey,
    closing: { readonly node: string; readonly summary: string },
    turn: StudyTurn,
  ): Promise<{ comment: string; nextStep: string }> {
    const { node, summary } = closing;
    this.requireGoal(key);
    const subject = await this.subject(key, node, turn.view);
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
    const at = this.deps.now();
    this.deps.store.closeLesson(key, node, at);
    const lesson = this.deps.store.lesson(key, node);
    if (lesson) this.reviews.fromLesson(key, lesson);
    this.deps.store.saveProgress(key, { node, summary, comment, nextStep, at });
    return { comment, nextStep };
  }

  /** The next activity: the path's first unlocked subject when there is a path (FR-4). */
  private nextOf(
    path: StudyPath | null,
    list: readonly StudySubject[],
    last: string | null,
  ): StudyNext | null {
    return path ? this.paths.next(path) : nextActivity(list, last);
  }

  /** "Estudar <next>" after a subject (on the path, when there is one), or "Rever <it>". */
  private async nextStepAfter(
    key: StudyKey,
    subject: MapSubject,
    view: LevelView,
  ): Promise<string> {
    const onPath = this.paths.nextStepAfter(
      key,
      subject,
      this.deps.store.lessonNodes(key),
    );
    if (onPath !== null) return onPath;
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

  /** A map subject the person may see, or a subject of their path (KBC-201) not on the map. */
  private async subject(
    key: StudyKey,
    node: string,
    view: LevelView,
  ): Promise<MapSubject> {
    const subject =
      (await this.visibleSubjects(key.topic, view))?.find(
        (s) => s.node === node,
      ) ?? this.pathSubject(key, node);
    if (!subject) throw new AppError('NOT_FOUND', 'No such subject');
    return subject;
  }

  /** A subject the path brought (a syllabus's topic, the AI's): no dossier, so no sources. */
  private pathSubject(key: StudyKey, node: string): MapSubject | undefined {
    const item = this.deps.store
      .path(key)
      ?.items.find((one) => one.node === node);
    return item
      ? { node, name: item.name, description: '', depth: 0, parent: null }
      : undefined;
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
      activities: [],
      corrections: [],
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
    activities: [],
    corrections: [],
  };
}
export type { StudyTurn } from './study-turn.js';
