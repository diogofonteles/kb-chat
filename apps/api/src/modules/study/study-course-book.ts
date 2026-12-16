import { randomUUID } from 'node:crypto';
import type {
  StudyCourse,
  StudyCourseInput,
  StudyCoursePlan,
  StudyCoursePlanQuery,
  StudyCourseProposal,
  StudyCourseReading,
  StudyDisciplineInput,
  StudyPlanned,
} from '@kb-chat/contracts';
import { extractText, getDocumentProxy } from 'unpdf';
import { AppError } from '../../app-error.js';
import { appDayOf } from '../../app-calendar.js';
import type { LevelView } from '../../ports/level-view.js';
import type { LlmPort } from '../../ports/llm.js';
import type { StudyKey, StudyStorePort } from '../../ports/study-store.js';
import { tokensOf, type SpendService } from '../spend/index.js';
import {
  COURSE_MAX_OUTPUT,
  COURSE_SYSTEM,
  courseQuestion,
  disciplinesOf,
} from './course-prompts.js';
import {
  chooseGoal,
  courseWeek,
  type CourseGoal,
} from './study-course-planner.js';

/** The most pages of a curriculum read (E1). */
export const COURSE_PDF_MAX_PAGES = 40;
/** Less text than this is a scanned file: refused before any AI (AC-5). */
export const COURSE_TEXT_MIN = 200;
/** How long a read PDF's text waits for the person to send it to the AI. */
const READING_TTL_MS = 30 * 60 * 1000;

/** A collection's state for the plan across goals (KBC-206 per collection). */
export interface CourseGlance {
  readonly left: number;
  readonly due: number;
  readonly lesson: number;
  readonly activity: StudyPlanned | null;
}

/** What the grid reads from the rest of study mode. */
export interface CourseHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  titleOf(topic: string): string;
  hidden(topic: string): boolean;
  /** FR-2: makes the collection's goal (a card from its map, no AI) when there is none. */
  ensureGoal(key: StudyKey, purpose: string, view: LevelView): Promise<void>;
  glance(
    key: StudyKey,
    query: StudyCoursePlanQuery,
    view: LevelView,
  ): Promise<CourseGlance | null>;
}

/** What the person sees, as the request decides it (BR-5). */
export interface CourseViewer {
  readonly person: string;
  readonly sees: (topic: string) => boolean;
  readonly viewOf: (topic: string) => LevelView;
  /** The collections the person sees, for linking. */
  readonly topics: () => readonly { slug: string; title: string }[];
}

/** The person's AI for reading a curriculum (D2): their model and their spend controls. */
export interface CourseAi {
  readonly llm: LlmPort;
  readonly spend: SpendService;
  readonly signal: AbortSignal;
}

interface Reading {
  readonly id: string;
  readonly text: string;
  readonly expires: number;
}

/** KBC-207: the person's course grid, reading it from a PDF, and the plan across goals. */
export class StudyCourseBook {
  /** One PDF's text per person, waiting for the AI step. */
  private readonly readings = new Map<string, Reading>();

  constructor(private readonly host: CourseHost) {}

  /** The grid with each link's state; collections the person no longer sees show no title. */
  course(viewer: CourseViewer): StudyCourse {
    const offered = viewer
      .topics()
      .filter((topic) => !this.host.hidden(topic.slug));
    const stored = this.host.store.course.course(viewer.person);
    if (!stored) return { course: null, topics: offered };
    const { course } = stored;
    return {
      course: {
        name: course.name,
        semester: course.semester,
        blocks: course.blocks,
        updatedAt: stored.updatedAt,
        disciplines: course.disciplines.map((one) => this.linked(viewer, one)),
      },
      topics: offered,
    };
  }

  private linked(viewer: CourseViewer, one: StudyDisciplineInput) {
    if (one.topic === null)
      return { ...one, topicTitle: null, access: null, goal: false };
    const sees = viewer.sees(one.topic);
    return {
      ...one,
      topicTitle: sees ? this.host.titleOf(one.topic) : null,
      access: sees ? ('ok' as const) : ('removed' as const),
      goal:
        sees &&
        this.host.store.goal({ person: viewer.person, topic: one.topic }) !==
          null,
    };
  }

  /** FR-1..FR-3: the confirmed grid; links only to what the person sees, no new past dates. */
  async save(
    viewer: CourseViewer,
    input: StudyCourseInput,
  ): Promise<StudyCourse> {
    const before = this.host.store.course.course(viewer.person)?.course;
    for (const one of input.disciplines)
      this.assertAllowed(viewer, one, before);
    this.host.store.course.saveCourse(viewer.person, input, this.host.now());
    for (const one of input.disciplines)
      if (one.topic !== null && viewer.sees(one.topic))
        await this.host.ensureGoal(
          { person: viewer.person, topic: one.topic },
          `Disciplina ${one.name}`,
          viewer.viewOf(one.topic),
        );
    return this.course(viewer);
  }

  /** BR-5 and BR-3; a link or a date kept from before is not refused again. */
  private assertAllowed(
    viewer: CourseViewer,
    one: StudyDisciplineInput,
    before: StudyCourseInput | undefined,
  ): void {
    const was = before?.disciplines.find((old) => old.key === one.key);
    const kept = was !== undefined && was.topic === one.topic;
    if (one.topic !== null && !kept && !viewer.sees(one.topic))
      throw new AppError('NOT_FOUND', 'Collection not found');
    const today = appDayOf(new Date(this.host.now()));
    for (const deadline of one.deadlines) {
      const old = was?.deadlines.some(
        (other) => other.kind === deadline.kind && other.date === deadline.date,
      );
      if (!old && deadline.date < today)
        throw new AppError('STUDY_DEADLINE_PAST', 'The date has passed');
    }
  }

  /** E1, E2: a PDF's text kept for the AI step, and what reading it would cost. */
  async read(
    person: string,
    pdf: Uint8Array,
    ai: Pick<CourseAi, 'llm' | 'spend'>,
  ): Promise<StudyCourseReading> {
    if (!ai.llm.configured())
      throw new AppError('LLM_NOT_CONFIGURED', 'No AI provider configured');
    const { pages, text } = await textOf(pdf);
    if (pages > COURSE_PDF_MAX_PAGES)
      throw new AppError('PAYLOAD_TOO_LARGE', 'Too many pages');
    if (text.replace(/\s+/gu, '').length < COURSE_TEXT_MIN)
      throw new AppError('STUDY_COURSE_UNREADABLE', 'No text to read');
    const id = randomUUID();
    this.readings.set(person, {
      id,
      text,
      expires: Date.now() + READING_TTL_MS,
    });
    const estimateUsd = await ai.spend.estimate(
      `${COURSE_SYSTEM}\n${courseQuestion(text)}`,
      COURSE_MAX_OUTPUT,
    );
    return { id, pages, estimateUsd };
  }

  /** AC-1: the person's AI reads the disciplines; nothing is saved until they confirm. */
  async propose(
    person: string,
    at: { readonly id: string; readonly semester: number },
    ai: CourseAi,
  ): Promise<StudyCourseProposal> {
    const reading = this.readings.get(person);
    if (!reading || reading.id !== at.id || reading.expires < Date.now())
      throw new AppError('NOT_FOUND', 'No such reading');
    if (!ai.llm.configured())
      throw new AppError('LLM_NOT_CONFIGURED', 'No AI provider configured');
    const answer = await this.ask(reading.text, ai);
    const disciplines = disciplinesOf(answer, at.semester);
    if (disciplines.length === 0)
      throw new AppError('STUDY_COURSE_UNREADABLE', 'Not a curriculum');
    this.readings.delete(person);
    return { disciplines };
  }

  /** One call to the person's model, inside their cap, recorded in their spend. */
  private async ask(text: string, ai: CourseAi): Promise<string> {
    const messages = [
      { role: 'system' as const, content: COURSE_SYSTEM },
      { role: 'user' as const, content: courseQuestion(text) },
    ];
    const prompt = messages.map((one) => one.content).join('\n');
    await ai.spend.guard(await ai.spend.estimate(prompt, COURSE_MAX_OUTPUT));
    let answer = '';
    let usage = null;
    for await (const chunk of ai.llm.stream(messages, {
      maxTokens: COURSE_MAX_OUTPUT,
      signal: ai.signal,
    }))
      if (chunk.type === 'token') answer += chunk.text;
      else usage = chunk.usage;
    const counted = usage ?? {
      inputTokens: tokensOf(prompt),
      outputTokens: tokensOf(answer),
      usd: null,
    };
    await ai.spend.record({
      inputTokens: counted.inputTokens,
      outputTokens: counted.outputTokens,
      usd: await ai.spend.costOf(counted),
      interrupted: ai.signal.aborted,
      ...(usage?.model ? { model: usage.model } : {}),
    });
    return answer;
  }

  /** FR-4: the activity for now across every goal, and the week split by weight. */
  async plan(
    viewer: CourseViewer,
    query: StudyCoursePlanQuery,
  ): Promise<StudyCoursePlan> {
    const course = this.host.store.course.course(viewer.person)?.course;
    if (!course) throw new AppError('NOT_FOUND', 'No course');
    const goals: CourseGoal[] = [];
    const activities = new Map<string, StudyPlanned | null>();
    for (const one of course.disciplines) {
      const { goal, activity } = await this.goalOf(viewer, one, query);
      goals.push(goal);
      activities.set(one.key, activity);
    }
    const input = { now: this.host.now(), blocks: course.blocks, goals };
    const chosen = chooseGoal(input);
    const activity = chosen ? activities.get(chosen.key) : null;
    const { available, goals: week } = courseWeek(input);
    return { activity: this.named(chosen, activity), available, goals: week };
  }

  private named(
    chosen: CourseGoal | null,
    activity: StudyPlanned | null | undefined,
  ): StudyCoursePlan['activity'] {
    if (!chosen?.topic || !activity) return null;
    return {
      ...activity,
      topic: chosen.topic,
      topicTitle: this.host.titleOf(chosen.topic),
      discipline: chosen.name,
    };
  }

  /** One discipline as the plan sees it: done ones only when chosen for review (BR-2). */
  private async goalOf(
    viewer: CourseViewer,
    one: StudyDisciplineInput,
    query: StudyCoursePlanQuery,
  ): Promise<{ goal: CourseGoal; activity: StudyPlanned | null }> {
    const base = {
      key: one.key,
      name: one.name,
      topic: one.topic,
      weight: one.weight,
      deadlines: one.deadlines,
    };
    const empty = { left: 0, due: 0, lesson: 15 };
    if (one.topic === null)
      return { goal: { ...base, ...empty, access: null }, activity: null };
    if (!viewer.sees(one.topic))
      return { goal: { ...base, ...empty, access: 'removed' }, activity: null };
    const glance = this.host.hidden(one.topic)
      ? null
      : await this.host.glance(
          { person: viewer.person, topic: one.topic },
          query,
          viewer.viewOf(one.topic),
        );
    if (!glance)
      return { goal: { ...base, ...empty, access: 'ok' }, activity: null };
    const { activity, ...rest } = glance;
    return { goal: { ...base, ...rest, access: 'ok' }, activity };
  }
}

/** The PDF's pages and text; a file pdf.js cannot open is unreadable (AC-5). */
async function textOf(
  pdf: Uint8Array,
): Promise<{ pages: number; text: string }> {
  try {
    const document = await getDocumentProxy(pdf);
    const { totalPages, text } = await extractText(document, {
      mergePages: true,
    });
    return { pages: totalPages, text };
  } catch {
    throw new AppError('STUDY_COURSE_UNREADABLE', 'Not a readable PDF');
  }
}
