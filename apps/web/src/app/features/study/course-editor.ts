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
  STUDY_DISCIPLINE_STATUSES,
  type StudyBlock,
  type StudyCourse,
  type StudyCourseInput,
  type StudyDeadline,
  type StudyDisciplineInput,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyCourseApi } from '@core/api/study-course-api.js';
import { UiButton } from '@ui/index.js';
import {
  DEADLINE_LABELS,
  STATUS_LABELS,
  WEIGHT_LABELS,
  keyFor,
  todayOnDevice,
  COURSE_LABELS,
} from './course-text.js';
import { DAY_LABELS, DEVICE_LABELS } from './study-plan-text.js';

type Discipline = StudyDisciplineInput;

/**
 * KBC-207 FR-1..FR-4: the grid as the person confirms it: each discipline's semester, status,
 * prerequisites, collection, weight, exams and deliveries, and the week's blocks.
 */
@Component({
  selector: 'app-course-editor',
  imports: [UiButton],
  templateUrl: './course-editor.html',
  styleUrl: './course-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CourseEditor {
  private readonly api = inject(StudyCourseApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  /** The grid to start from: the saved one, a proposal or an empty one. */
  readonly course = input.required<StudyCourseInput>();
  /** The collections the person sees (BR-5). */
  readonly topics = input<readonly { slug: string; title: string }[]>([]);
  /** The discipline to open first ("Revisar esta disciplina"). */
  readonly focus = input<string | null>(null);
  readonly saved = output<StudyCourse>();
  readonly cancelled = output();

  protected readonly draft = linkedSignal(() => this.course());
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  /** The disciplines added here: each opens to be filled in. */
  protected readonly added = signal<ReadonlySet<string>>(new Set());
  protected readonly statuses = STUDY_DISCIPLINE_STATUSES;
  protected readonly statusLabels = STATUS_LABELS;
  protected readonly deadlineLabels = DEADLINE_LABELS;
  protected readonly labels = COURSE_LABELS;
  protected readonly weights = WEIGHT_LABELS;
  protected readonly days = DAY_LABELS;
  protected readonly deviceLabels = DEVICE_LABELS;
  protected readonly today = todayOnDevice();

  /** A name for each discipline, and no date before today (AC-6, the API checks it too). */
  /** Each collection's discipline: one collection studies one discipline (ADR 0043 §14). */
  private readonly links = computed(
    () =>
      new Map(
        this.draft()
          .disciplines.filter((one) => one.topic !== null)
          .map((one) => [one.topic, one] as const),
      ),
  );

  protected readonly valid = computed(() => {
    const { disciplines } = this.draft();
    const linked = disciplines.filter((one) => one.topic !== null);
    return (
      this.links().size === linked.length &&
      disciplines.every(
        (one) =>
          one.name.trim().length > 0 &&
          one.deadlines.every((deadline) => deadline.date.length === 10),
      )
    );
  });

  /** The name of another discipline already linked to this collection, if any. */
  protected linkedTo(topic: string, key: string): string | null {
    const other = this.links().get(topic);
    return other && other.key !== key ? other.name || other.key : null;
  }

  constructor() {
    this.focusOn('#course-editor-title');
  }

  protected setCurrent(event: Event): void {
    const value = Number(valueOf(event)) || 1;
    this.draft.update((course) => ({
      ...course,
      semester: Math.min(20, Math.max(1, Math.round(value))),
    }));
  }

  protected setText(index: number, event: Event): void {
    this.update(index, (one) => ({ ...one, name: valueOf(event) }));
  }

  protected setSemester(index: number, event: Event): void {
    const value = Math.min(20, Math.max(1, Number(valueOf(event)) || 1));
    this.update(index, (one) => ({ ...one, semester: value }));
  }

  protected setStatus(index: number, event: Event): void {
    const value = valueOf(event);
    const status = this.statuses.find((one) => one === value);
    if (status) this.update(index, (one) => ({ ...one, status }));
  }

  protected setTopic(index: number, event: Event): void {
    const value = valueOf(event);
    this.update(index, (one) => ({ ...one, topic: value || null }));
  }

  protected setWeight(index: number, event: Event): void {
    const weight = Number(valueOf(event)) || 1;
    this.update(index, (one) => ({ ...one, weight }));
  }

  protected toggleRequire(index: number, key: string): void {
    this.update(index, (one) => ({
      ...one,
      requires: one.requires.includes(key)
        ? one.requires.filter((need) => need !== key)
        : [...one.requires, key],
    }));
  }

  protected addDeadline(index: number): void {
    this.update(index, (one) => ({
      ...one,
      deadlines: [
        ...one.deadlines,
        { kind: 'exam', date: this.today, title: '' },
      ],
    }));
  }

  protected setDeadline(
    index: number,
    at: { readonly deadline: number; readonly field: keyof StudyDeadline },
    event: Event,
  ): void {
    const value = valueOf(event);
    this.update(index, (one) => ({
      ...one,
      deadlines: one.deadlines.map((deadline, n) =>
        n !== at.deadline
          ? deadline
          : at.field === 'kind'
            ? { ...deadline, kind: value === 'delivery' ? 'delivery' : 'exam' }
            : { ...deadline, [at.field]: value },
      ),
    }));
  }

  protected removeDeadline(index: number, deadline: number): void {
    this.update(index, (one) => ({
      ...one,
      deadlines: one.deadlines.filter((_, n) => n !== deadline),
    }));
  }

  protected addDiscipline(): void {
    const course = this.draft();
    const name = $localize`:@@course.edit.newName:Nova disciplina`;
    const key = keyFor(name, new Set(course.disciplines.map((one) => one.key)));
    this.added.update((keys) => new Set([...keys, key]));
    this.draft.set({
      ...course,
      disciplines: [
        ...course.disciplines,
        {
          key,
          name,
          semester: course.semester,
          status: 'current',
          requires: [],
          topic: null,
          weight: 1,
          deadlines: [],
        },
      ],
    });
    this.focusOn(`#discipline-${key}-name`);
  }

  protected removeDiscipline(index: number): void {
    this.draft.update((course) => {
      const gone = course.disciplines[index]?.key;
      return {
        ...course,
        disciplines: course.disciplines
          .filter((_, n) => n !== index)
          .map((one) => ({
            ...one,
            requires: one.requires.filter((need) => need !== gone),
          })),
      };
    });
  }

  protected toggleDay(index: number, day: number): void {
    this.updateBlock(index, (block) => ({
      ...block,
      days: block.days.includes(day)
        ? block.days.filter((one) => one !== day)
        : [...block.days, day].sort((a, b) => a - b),
    }));
  }

  protected setBlockMinutes(index: number, event: Event): void {
    const minutes = Number(valueOf(event)) || 0;
    this.updateBlock(index, (block) => ({ ...block, minutes }));
  }

  protected setBlockDevice(index: number, event: Event): void {
    const device = valueOf(event) === 'phone' ? 'phone' : 'desktop';
    this.updateBlock(index, (block) => ({ ...block, device }));
  }

  protected addBlock(): void {
    this.draft.update((course) => ({
      ...course,
      blocks: [
        ...course.blocks,
        { days: [1, 2, 3, 4, 5], minutes: 60, device: 'desktop' },
      ],
    }));
  }

  protected removeBlock(index: number): void {
    this.draft.update((course) => ({
      ...course,
      blocks: course.blocks.filter((_, n) => n !== index),
    }));
  }

  protected hasTopic(slug: string): boolean {
    return this.topics().some((topic) => topic.slug === slug);
  }

  protected others(index: number): readonly Discipline[] {
    return this.draft().disciplines.filter((_, n) => n !== index);
  }

  protected save(): void {
    if (!this.valid()) return;
    this.busy.set(true);
    this.failure.set('');
    this.api
      .save(this.draft())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (course) => {
          this.busy.set(false);
          this.saved.emit(course);
        },
        error: (err: unknown) => {
          this.busy.set(false);
          this.failure.set(errorMessage(toUiErrorCode(err)));
          this.focusOn('#course-editor-failure');
        },
      });
  }

  private update(index: number, change: (one: Discipline) => Discipline) {
    this.draft.update((course) => ({
      ...course,
      disciplines: course.disciplines.map((one, n) =>
        n === index ? change(one) : one,
      ),
    }));
  }

  private updateBlock(
    index: number,
    change: (block: StudyBlock) => StudyBlock,
  ) {
    this.draft.update((course) => ({
      ...course,
      blocks: course.blocks.map((block, n) =>
        n === index ? change(block) : block,
      ),
    }));
  }

  /** Focus on `selector` once it renders (WCAG 2.4.3). */
  private focusOn(selector: string): void {
    afterNextRender(
      () =>
        this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(),
      { injector: this.injector },
    );
  }
}

const valueOf = (event: Event): string =>
  event.target instanceof HTMLInputElement ||
  event.target instanceof HTMLSelectElement
    ? event.target.value
    : '';
