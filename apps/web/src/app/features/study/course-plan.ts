import type { StudyCoursePlan } from '@kb-chat/contracts';
import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  input,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  STUDY_SESSION_MINUTES,
  studyCoursePlanSchema,
  type StudyDevice,
} from '@kb-chat/contracts';
import { coursePlanUrl } from '@core/api/study-course-api.js';
import { UiBanner, UiButton } from '@ui/index.js';
import { DEADLINE_LABELS } from './course-text.js';
import {
  DEVICE_LABELS,
  PLAN_KIND_LABELS,
  PLAN_REASONS,
  detectedDevice,
} from './study-plan-text.js';

/**
 * KBC-207 FR-4: "Estudar agora" across every goal: the activity that fits the time now in the
 * goal the plan chose (KBC-206 inside it), and the week split by weight with each deadline
 * covered or how much is missing (BR-4, AC-4).
 */
@Component({
  selector: 'app-course-plan',
  imports: [DatePipe, RouterLink, UiBanner, UiButton],
  templateUrl: './course-plan.html',
  styleUrl: './course-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CoursePlan {
  /** The grid the page last saved: a change reads the plan again. */
  readonly revision = input<unknown>(null);

  protected readonly sessions = [...STUDY_SESSION_MINUTES, null] as const;
  protected readonly minutes = signal<number | null>(30);
  protected readonly device = signal<StudyDevice>(detectedDevice());
  protected readonly devices: readonly StudyDevice[] = ['phone', 'desktop'];
  protected readonly deviceLabels = DEVICE_LABELS;
  protected readonly kindLabels = PLAN_KIND_LABELS;
  protected readonly reasons = PLAN_REASONS;
  protected readonly deadlineLabels = DEADLINE_LABELS;

  protected readonly plan = httpResource(
    () => {
      this.revision();
      return { url: coursePlanUrl(this.minutes(), this.device()) };
    },
    { parse: (body) => studyCoursePlanSchema.parse(body) },
  );

  protected minutesLabel(minutes: number | null): string {
    return minutes === null
      ? $localize`:@@study.plan.free:Livre`
      : $localize`:@@study.plan.minutes:${minutes}:n: min`;
  }

  /** A goal with a collection the person sees: then an empty plan is about the time chosen. */
  protected hasLinked(plan: StudyCoursePlan): boolean {
    return plan.goals.some(
      (goal) => goal.topic !== null && goal.access === 'ok',
    );
  }
}
