import type {
  StudyGoal,
  StudyNext,
  StudyPath,
  StudyPathChanges,
  StudyPathEdit,
  StudyPathEntry,
  StudyPathOrigin,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type { LevelView } from '../../ports/level-view.js';
import type {
  StoredPath,
  StudyKey,
  StudyStorePort,
} from '../../ports/study-store.js';
import { splitFrontmatter, type CatalogEntry } from '../catalog/index.js';
import { fold, type MapSubject } from './study-map.js';
import {
  PathCycleError,
  applyEdits,
  checkEdit,
  nextInPath,
  parsePath,
  pathEntries,
  type EditedPath,
} from './study-path.js';
import { pathQuestion } from './study-prompts.js';
import { runTurn, succeeded, type StudyTurn } from './study-turn.js';

/** A document the person sent as the course's syllabus (BR-1): by its title. */
const SYLLABUS = /\b(ementa|plano de ensino|programa da disciplina)\b/u;

/** What the path needs from the rest of study mode. */
export interface PathHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  readonly titleOf: (topic: string) => string;
  /** The collection's documents, from the catalog. */
  readonly entriesOf: (topic: string) => readonly CatalogEntry[];
  readonly readDocument: (topic: string, id: string) => Promise<string | null>;
  readonly visibleSubjects: (
    topic: string,
    view: LevelView,
  ) => Promise<readonly MapSubject[] | null>;
  readonly visible: (topic: string, doc: string, view: LevelView) => boolean;
}

/** The question to make a path with, and what it was made from. */
export interface PathPlan {
  readonly origin: StudyPathOrigin;
  readonly question: string;
  readonly subjects: readonly MapSubject[];
  readonly docs: readonly string[];
  readonly cardSize: number;
}

/** A suggestion the person accepted, as the edit that keeps it (a name the store can read). */
const asAdded = (one: { node: string; name: string }) => ({
  kind: 'add' as const,
  node: one.node,
  name: one.name.trim().slice(0, 300),
});

/** The study path (KBC-201): made by the person's AI, edited by the person, never alone. */
export class StudyPaths {
  constructor(private readonly host: PathHost) {}

  /** The path as the person sees it, with what changed in the collection since (BR-6). */
  async view(
    key: StudyKey,
    view: LevelView,
    studied: ReadonlySet<string>,
  ): Promise<StudyPath | null> {
    const stored = this.host.store.path(key);
    if (!stored) return null;
    const edited = this.edited(key, stored);
    return {
      origin: stored.origin,
      generatedAt: stored.generatedAt,
      items: pathEntries(edited, studied),
      changes: await this.changes(key.topic, { stored, edited }, view),
    };
  }

  /** FR-4: the first unlocked subject, when there is a path. */
  next(path: StudyPath | null): StudyNext | null {
    return path ? nextInPath(path.items) : null;
  }

  /** BR-1: the syllabus, else the map, else the AI alone; with the docs seen now (BR-6). */
  async plan(
    key: StudyKey,
    goal: StudyGoal,
    view: LevelView,
  ): Promise<PathPlan> {
    const { topic } = key;
    const visible = this.visibleEntries(topic, view);
    const syllabus = await this.syllabus(topic, visible);
    const subjects = (await this.host.visibleSubjects(topic, view)) ?? [];
    const origin: StudyPathOrigin = syllabus
      ? 'syllabus'
      : subjects.length
        ? 'map'
        : 'ai';
    return {
      origin,
      subjects,
      docs: visible.map((entry) => entry.id),
      cardSize: goal.card.length,
      question: pathQuestion({
        topicTitle: this.host.titleOf(topic),
        purpose: goal.answers.purpose,
        card: goal.card,
        syllabus,
        subjects: subjects.map((subject) => subject.name),
      }),
    };
  }

  /** Runs the path's turn and keeps it; the person's edits stay (BR-5). False with no path. */
  async generate(
    key: StudyKey,
    plan: PathPlan,
    turn: StudyTurn,
  ): Promise<boolean> {
    const done = succeeded(await runTurn(key.topic, plan.question, turn));
    if (done.interrupted) return false;
    const items = parsePath(done.answer, plan.subjects, plan.cardSize);
    if (items.length === 0) return false;
    this.host.store.savePath(key, {
      origin: plan.origin,
      items,
      docs: plan.docs,
      generatedAt: this.host.now(),
    });
    return true;
  }

  /** FR-3: an edit of the person's, refused when it closes a cycle (BR-4). */
  edit(key: StudyKey, edit: StudyPathEdit): void {
    const stored = this.requirePath(key);
    try {
      checkEdit(this.edited(key, stored).items, edit);
    } catch (err) {
      if (!(err instanceof PathCycleError)) throw err;
      throw new AppError('STUDY_PATH_CYCLE', err.explanation, {
        details: { explanation: err.explanation },
      });
    }
    this.host.store.addPathEdit(key, edit);
  }

  /** FR-5: the collection's changes taken in, or set aside; the path never changes alone. */
  async settle(
    key: StudyKey,
    action: 'accept' | 'ignore',
    view: LevelView,
  ): Promise<void> {
    const stored = this.requirePath(key);
    const edited = this.edited(key, stored);
    const changes = await this.changes(key.topic, { stored, edited }, view);
    // Accepted subjects are kept as the person's own choice, so a new generation keeps them.
    const accepted = action === 'accept' ? (changes?.suggestions ?? []) : [];
    for (const one of accepted.map(asAdded).filter((add) => add.name))
      this.host.store.addPathEdit(key, one);
    this.host.store.savePath(key, {
      ...stored,
      docs: this.visibleEntries(key.topic, view).map((entry) => entry.id),
    });
  }

  /** "Estudar <next>" after a subject on the path, or null without a path. */
  nextStepAfter(
    key: StudyKey,
    closed: { readonly node: string; readonly name: string },
    studied: ReadonlySet<string>,
  ): string | null {
    const stored = this.host.store.path(key);
    if (!stored) return null;
    const entries = pathEntries(
      this.edited(key, stored),
      new Set([...studied, closed.node]),
    );
    const next = nextInPath(entries);
    return next ? `Estudar ${next.name}` : `Rever ${closed.name}`;
  }

  private edited(key: StudyKey, stored: StoredPath): EditedPath {
    return applyEdits(stored.items, this.host.store.pathEdits(key));
  }

  private requirePath(key: StudyKey): StoredPath {
    const stored = this.host.store.path(key);
    if (!stored) throw new AppError('NOT_FOUND', 'No study path');
    return stored;
  }

  /** New visible documents since the path was made, and the map's subjects it lacks. */
  private async changes(
    topic: string,
    path: { readonly stored: StoredPath; readonly edited: EditedPath },
    view: LevelView,
  ): Promise<StudyPathChanges | null> {
    const seen = new Set(path.stored.docs);
    const newDocs = this.visibleEntries(topic, view).filter(
      (entry) => !seen.has(entry.id),
    ).length;
    if (newDocs === 0) return null;
    const inPath = new Set([
      ...path.edited.items.map((item) => item.node),
      ...path.edited.removed,
    ]);
    const subjects = (await this.host.visibleSubjects(topic, view)) ?? [];
    return {
      newDocs,
      suggestions: subjects
        .filter((subject) => !inPath.has(subject.node))
        .map((subject) => ({ node: subject.node, name: subject.name })),
    };
  }

  private visibleEntries(topic: string, view: LevelView): CatalogEntry[] {
    return this.host
      .entriesOf(topic)
      .filter((entry) => this.host.visible(topic, entry.id, view));
  }

  private async syllabus(
    topic: string,
    entries: readonly CatalogEntry[],
  ): Promise<{ title: string; text: string } | null> {
    const found = entries.find((entry) => SYLLABUS.test(fold(entry.title)));
    if (!found) return null;
    const text = await this.host.readDocument(topic, found.id);
    if (text === null) return null;
    return { title: found.title, text: splitFrontmatter(text).body.trim() };
  }
}

export type { StudyPathEntry };
