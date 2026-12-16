import type {
  StudyAvailability,
  StudyPath,
  StudyPlan,
  StudyPlanQuery,
  StudySubject,
  StudyTiming,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import { appDayOf } from '../../app-calendar.js';
import type { LevelView } from '../../ports/level-view.js';
import type { StudyKey, StudyStorePort } from '../../ports/study-store.js';
import type { CourseGlance } from './study-course-book.js';
import {
  DEFAULT_ESTIMATES,
  estimatesOf,
  nextPlanned,
  weekOf,
  type PlanSubject,
} from './study-planner.js';

/** What the plan reads from the rest of study mode. */
export interface PlanHost {
  readonly store: StudyStorePort;
  readonly now: () => string;
  /** The path with only what the person sees today; `null` without one. */
  path(key: StudyKey, view: LevelView): Promise<StudyPath | null>;
  /** The map's subjects the person sees, for a goal with no path yet. */
  subjects(
    key: StudyKey,
    view: LevelView,
  ): Promise<readonly Pick<StudySubject, 'node' | 'name'>[]>;
  /** How many review cards are due now (KBC-203). */
  due(key: StudyKey, view: LevelView): Promise<number>;
}

const NO_AVAILABILITY: StudyAvailability = { blocks: [], weights: {} };

/** KBC-206: the plan by time and device, the week's availability and measured activities. */
export class StudyPlanBook {
  constructor(private readonly host: PlanHost) {}

  /** FR-2, FR-3: the activity for now and this week replanned; no AI (NFR). */
  async plan(
    key: StudyKey,
    query: StudyPlanQuery,
    view: LevelView,
  ): Promise<StudyPlan> {
    const { common, availability, since, closedAt } = await this.facts(
      key,
      view,
    );
    const { estimates } = common;
    const activity = nextPlanned({
      ...common,
      minutes: query.minutes ?? null,
      device: query.device,
      due: await this.host.due(key, view),
      weights: availability.weights,
    });
    const week = weekOf({
      ...common,
      blocks: availability.blocks,
      closedAt,
      since,
    });
    return { activity, week, availability, estimates };
  }

  /** KBC-207: the collection as the plan across goals sees it; null without a goal. */
  async glance(
    key: StudyKey,
    query: StudyPlanQuery,
    view: LevelView,
  ): Promise<CourseGlance | null> {
    if (!this.host.store.goal(key)) return null;
    const { common, availability } = await this.facts(key, view);
    const due = await this.host.due(key, view);
    return {
      left: common.subjects.filter((one) => !one.done).length,
      due,
      lesson: common.estimates.lesson ?? DEFAULT_ESTIMATES.lesson,
      activity: nextPlanned({
        ...common,
        minutes: query.minutes ?? null,
        device: query.device,
        due,
        weights: availability.weights,
      }),
    };
  }

  /** What the plan and the week are computed from, read once. */
  private async facts(key: StudyKey, view: LevelView) {
    const goal = this.host.store.goal(key);
    if (!goal) throw new AppError('NOT_FOUND', 'No study goal');
    const { availability, since, estimates, closedAt } = this.stored(
      key,
      goal.card.length,
    );
    const common = {
      now: this.host.now(),
      subjects: await this.subjectsOf(key, view, closedAt),
      examDate: this.examOf(key, goal.answers.examDate),
      estimates,
    };
    return { common, availability, since, closedAt };
  }

  /**
   * KBC-207 E5: the nearest exam from today on, the goal's own or one of a discipline of the
   * person's course linked to this collection; a past one stays only as the goal's own.
   */
  private examOf(key: StudyKey, own: string): string | null {
    const today = appDayOf(new Date(this.host.now()));
    const course = this.host.store.course.course(key.person)?.course;
    const exams = (course?.disciplines ?? [])
      .filter((one) => one.topic === key.topic)
      .flatMap((one) => one.deadlines)
      .filter((one) => one.kind === 'exam' && one.date >= today)
      .map((one) => one.date)
      .sort();
    const nearest = [own, exams[0] ?? '']
      .filter((date) => date >= today)
      .sort()[0];
    return nearest || own || null;
  }

  /** What is kept; a weight of a goal line that no longer exists is dropped (the card shrank). */
  private stored(key: StudyKey, lines: number) {
    const { plan } = this.host.store;
    const saved = plan.availability(key);
    const kept = saved?.availability ?? NO_AVAILABILITY;
    return {
      availability: {
        ...kept,
        weights: Object.fromEntries(
          Object.entries(kept.weights).filter(
            ([line]) => Number(line) <= lines,
          ),
        ),
      },
      since: saved?.since ?? null,
      estimates: estimatesOf(plan.timings(key)),
      closedAt: plan.closedAt(key),
    };
  }

  /** FR-1: the week's blocks and the goal lines' weights, for lines of the goal card only. */
  saveAvailability(key: StudyKey, availability: StudyAvailability): void {
    const lines = this.host.store.goal(key)?.card.length ?? 0;
    if (
      Object.keys(availability.weights).some(
        (line) => Number(line) > lines || Number(line) < 1,
      )
    )
      throw new AppError('NOT_FOUND', 'No such goal line');
    const at = this.host.now();
    if (!this.host.store.plan.saveAvailability(key, { availability, at }))
      throw new AppError('NOT_FOUND', 'No study goal');
  }

  /** FR-4: one measured activity. */
  addTiming(key: StudyKey, timing: StudyTiming): void {
    const kept = this.host.store.plan.addTiming(key, {
      ...timing,
      at: this.host.now(),
    });
    if (!kept) throw new AppError('NOT_FOUND', 'No study goal');
  }

  /** The path's subjects in order, or the map's when there is no path yet. */
  private async subjectsOf(
    key: StudyKey,
    view: LevelView,
    closedAt: ReadonlyMap<string, string>,
  ): Promise<PlanSubject[]> {
    const path = await this.host.path(key, view);
    if (path)
      return path.items.map((item) => ({
        node: item.node,
        name: item.name,
        goals: item.goals,
        unlocked: item.unlocked,
        done: item.known || closedAt.has(item.node),
      }));
    return (await this.host.subjects(key, view)).map((one) => ({
      node: one.node,
      name: one.name,
      goals: [],
      unlocked: true,
      done: closedAt.has(one.node),
    }));
  }
}
