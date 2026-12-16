import { DatePipe } from '@angular/common';
import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  STUDY_SESSION_MINUTES,
  studyPlanSchema,
  type StudyAvailability,
  type StudyBlock,
  type StudyDevice,
  type StudyPlan,
  type StudyPlanned,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyPlanApi, planUrl } from '@core/api/study-plan-api.js';
import { UiBanner, UiButton } from '@ui/index.js';
import {
  DAY_LABELS,
  DEVICE_LABELS,
  PLAN_KIND_LABELS,
  PLAN_REASONS,
  detectedDevice,
} from './study-plan-text.js';

/** What the page opens when the person starts the planned activity. */
export interface PlanStart {
  readonly activity: StudyPlanned;
}

/**
 * The plan by time and device (KBC-206): how much time now and where (BR-2), the one activity
 * that fits with its estimate and reason (BR-3, BR-4), the week replanned (BR-5) and the week's
 * availability with the goal lines' weights (BR-1).
 */
@Component({
  selector: 'app-study-plan',
  imports: [DatePipe, UiBanner, UiButton],
  templateUrl: './study-plan.html',
  styleUrl: './study-plan.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyPlanPanel {
  private readonly api = inject(StudyPlanApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly topic = input.required<string>();
  /** The study state the page last read: a change reads the plan again. */
  readonly revision = input<unknown>(null);
  /** The goal card's lines, for their weights. */
  readonly goals = input<readonly string[]>([]);
  readonly begin = output<PlanStart>();

  protected readonly sessions = [...STUDY_SESSION_MINUTES, null] as const;
  protected readonly minutes = signal<number | null>(15);
  protected readonly device = signal<StudyDevice>(detectedDevice());
  protected readonly devices: readonly StudyDevice[] = ['phone', 'desktop'];
  protected readonly days = DAY_LABELS;
  protected readonly deviceLabels = DEVICE_LABELS;
  protected readonly kindLabels = PLAN_KIND_LABELS;
  protected readonly reasons = PLAN_REASONS;

  protected readonly loaded = httpResource(
    () => {
      this.revision();
      return { url: planUrl(this.topic(), this.minutes(), this.device()) };
    },
    { parse: (body) => studyPlanSchema.parse(body) },
  );
  /** The last plan stays while the next one is read (a change of time or of the page). */
  protected readonly plan = linkedSignal<
    { readonly topic: string; readonly read: StudyPlan | null },
    StudyPlan | null
  >({
    source: () => ({
      topic: this.topic(),
      read: this.loaded.hasValue() ? this.loaded.value() : null,
    }),
    computation: (now, before) =>
      now.read ??
      (before && before.source.topic === now.topic ? before.value : null),
  });

  protected readonly editing = signal(false);
  /** The week being edited (FR-1): copied when editing starts, so a plan read again keeps it. */
  protected readonly draft = signal<StudyAvailability>({
    blocks: [],
    weights: {},
  });
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly saved = signal(false);
  protected readonly hasBlocks = computed(
    () => (this.plan()?.availability.blocks.length ?? 0) > 0,
  );

  protected minutesLabel(minutes: number | null): string {
    return minutes === null
      ? $localize`:@@study.plan.free:Livre`
      : $localize`:@@study.plan.minutes:${minutes}:n: min`;
  }

  protected blockText(block: StudyBlock): string {
    const days = block.days.map((day) => this.days[day]).join(', ');
    return $localize`:@@study.plan.block:${days}:days:, ${block.minutes}:minutes: min no ${this.deviceLabels[block.device].toLowerCase()}:device:`;
  }

  protected toggleDay(index: number, day: number): void {
    this.updateBlock(index, (block) => {
      const days = block.days.includes(day)
        ? block.days.filter((one) => one !== day)
        : [...block.days, day].sort((a, b) => a - b);
      return { ...block, days };
    });
  }

  protected setBlockMinutes(index: number, event: Event): void {
    const value =
      event.target instanceof HTMLInputElement ? Number(event.target.value) : 0;
    this.updateBlock(index, (block) => ({ ...block, minutes: value }));
  }

  protected setBlockDevice(index: number, event: Event): void {
    const value =
      event.target instanceof HTMLSelectElement ? event.target.value : '';
    if (value === 'phone' || value === 'desktop')
      this.updateBlock(index, (block) => ({ ...block, device: value }));
  }

  protected addBlock(): void {
    this.draft.update((week) => ({
      ...week,
      blocks: [
        ...week.blocks,
        { days: [1, 2, 3, 4, 5], minutes: 30, device: 'phone' },
      ],
    }));
  }

  protected removeBlock(index: number): void {
    this.draft.update((week) => ({
      ...week,
      blocks: week.blocks.filter((_, at) => at !== index),
    }));
  }

  protected setWeight(line: number, event: Event): void {
    const value =
      event.target instanceof HTMLSelectElement
        ? Number(event.target.value)
        : 1;
    this.draft.update((week) => ({
      ...week,
      weights: { ...week.weights, [String(line)]: value },
    }));
  }

  protected weightOf(line: number): number {
    return this.draft().weights[String(line)] ?? 1;
  }

  /** A block needs a day and at least 5 minutes (the API's rule). */
  protected readonly valid = computed(() =>
    this.draft().blocks.every(
      (block) =>
        block.days.length > 0 && block.minutes >= 5 && block.minutes <= 600,
    ),
  );

  protected save(): void {
    if (!this.valid()) return;
    this.busy.set(true);
    this.failure.set('');
    this.api
      .saveAvailability(this.topic(), this.draft())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.editing.set(false);
          this.saved.set(true);
          this.loaded.reload();
          this.focusAfterRender('#plan-edit-week');
        },
        error: (err: unknown) => {
          this.busy.set(false);
          this.failure.set(errorMessage(toUiErrorCode(err)));
        },
      });
  }

  protected edit(): void {
    this.draft.set(this.plan()?.availability ?? { blocks: [], weights: {} });
    this.failure.set('');
    this.editing.set(true);
    this.focusAfterRender('#plan-editor-title');
  }

  protected cancel(): void {
    this.editing.set(false);
    this.focusAfterRender('#plan-edit-week');
  }

  /** Focus on `selector` once it renders (WCAG 2.4.3). */
  private focusAfterRender(selector: string): void {
    afterNextRender(
      () =>
        this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(),
      { injector: this.injector },
    );
  }

  private updateBlock(
    index: number,
    change: (block: StudyBlock) => StudyBlock,
  ): void {
    this.draft.update((week) => ({
      ...week,
      blocks: week.blocks.map((block, at) =>
        at === index ? change(block) : block,
      ),
    }));
  }
}
