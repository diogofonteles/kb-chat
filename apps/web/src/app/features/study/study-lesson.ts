import { httpResource, HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  formatPages,
  studyLessonSchema,
  type AnswerSource,
  type StudyActivity,
  type StudyActivityKind,
  type StudyPlanKind,
  type StudyMoreKind,
  type ResearchEvent,
  type StudyClose,
} from '@kb-chat/contracts';
import { toUiErrorCode, errorMessage } from '@core/api/api-error.js';
import { StudyApi, lessonUrl } from '@core/api/study-api.js';
import {
  citedAt,
  citedSource,
  pagesOf,
  renderAnswer,
} from '@features/answer/answer-format.js';
import {
  aiErrorMessage,
  toResearchErrorCode,
} from '@features/research/research-errors.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { studyPayer } from './study-payer.js';
import { LessonAudio } from './lesson-audio.js';
import { StudyActivities } from './study-activities.js';
import type { LessonOpening } from './study-lesson-opening.js';
import { PLAN_KIND_LABELS } from './study-plan-text.js';

/**
 * KBC-206 BR-4: what each planned kind opens of a lesson. A quick question never asks for a
 * long answer; the full lesson, an interleaved list or a case show everything.
 */
const PLAN_SHOWS: Partial<Record<StudyPlanKind, readonly StudyActivityKind[]>> =
  {
    quick: ['multiple_choice', 'retrieval'],
    short_lesson: [
      'explanation',
      'worked_example',
      'multiple_choice',
      'retrieval',
    ],
    exercise: [
      'worked_example',
      'faded_exercise',
      'open_exercise',
      'multiple_choice',
    ],
  };

export type { LessonOpening } from './study-lesson-opening.js';

interface Segment {
  readonly segment: number;
  readonly text: string;
}

/**
 * A lesson of study mode (KBC-200 FR-4, FR-5): kept once written (BR-6), otherwise written by
 * the person's AI as it streams; citations open the source at its page; closing it asks for
 * the person's summary and keeps where they stopped.
 */
@Component({
  selector: 'app-study-lesson',
  imports: [UiBanner, UiButton, UiIcon, StudyActivities, LessonAudio],
  templateUrl: './study-lesson.html',
  styleUrl: './study-lesson.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'cite($event)' },
})
export class StudyLesson {
  private readonly api = inject(StudyApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly spend = inject(SpendStore);

  readonly topic = input.required<string>();
  readonly node = input.required<string>();
  readonly name = input.required<string>();
  /** The plan's kind when the lesson was started from the plan (KBC-206). */
  readonly only = input<StudyPlanKind | null>(null);
  /** "Ver a aula inteira": the person dropped the plan's cut. */
  protected readonly whole = signal(false);
  /** The plan's cut was dropped: from here the page measures a full lesson (KBC-206 BR-6). */
  readonly widened = output();

  protected widen(): void {
    this.whole.set(true);
    this.widened.emit();
  }
  protected readonly cut = computed(() => {
    const kind = this.only();
    return !this.whole() && kind ? (PLAN_SHOWS[kind] ?? null) : null;
  });
  protected readonly cutLabel = computed(() => {
    const kind = this.only();
    return kind ? PLAN_KIND_LABELS[kind] : '';
  });

  protected shown(
    activities: readonly StudyActivity[],
  ): readonly StudyActivity[] {
    const cut = this.cut();
    return cut
      ? activities.filter((one) => cut.includes(one.kind))
      : activities;
  }
  readonly opened = output<LessonOpening>();
  /** The lesson was closed: the page reads the state again (FR-6). */
  readonly closedLesson = output<StudyClose>();
  readonly back = output();
  /** "Conversar com o tutor" (KBC-204): the page opens the tutor beside the lesson. */
  readonly tutor = output();

  protected readonly lesson = httpResource(
    () => lessonUrl(this.topic(), this.node()),
    { parse: (body) => studyLessonSchema.parse(body) },
  );
  /** 404: nothing kept yet, so the lesson can be generated. */
  protected readonly missing = computed(() => {
    const error = this.lesson.error();
    return error instanceof HttpErrorResponse && error.status === 404;
  });
  protected readonly writing = signal(false);
  private readonly segments = signal<readonly Segment[]>([]);
  private readonly liveSources = signal<readonly AnswerSource[]>([]);
  protected readonly failure = signal('');
  protected readonly liveHtml = computed(() =>
    renderAnswer(
      this.segments()
        .map((s) => s.text)
        .join(''),
      this.liveSources(),
    ),
  );
  protected readonly html = computed(() => {
    const lesson = this.lesson.hasValue() ? this.lesson.value() : null;
    return lesson ? renderAnswer(lesson.body, lesson.sources) : '';
  });
  protected readonly sources = computed(() =>
    this.lesson.hasValue() ? this.lesson.value().sources : [],
  );

  /** Said when the lesson is ready (the streamed text is not read out token by token). */
  protected readonly announcement = signal('');

  /** Who pays for the lesson and how much is left today (BR-4), before "Gerar aula". */
  protected readonly payer = studyPayer();

  /** A lesson holds at most this many activities (the contract's cap). */
  protected readonly maxActivities = 40;
  /** "Explique de outro jeito", "Mais um exemplo", "Mais difícil" (BR-5), streamed below. */
  protected readonly adding = signal<StudyMoreKind | null>(null);

  protected readonly summary = signal('');
  protected readonly closing = signal(false);
  protected readonly closed = signal<StudyClose | null>(null);

  protected pagesLabel(source: AnswerSource): string {
    const first = source.pages?.[0];
    return first ? formatPages(first) : '';
  }

  /** "Gerar aula": the person's AI writes it, streamed (NFR-1), then it is read back as kept. */
  protected generate(): void {
    this.writing.set(true);
    this.failure.set('');
    this.segments.set([]);
    this.liveSources.set([]);
    this.api
      .generate(this.topic(), this.node())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (event) => this.take(event),
        error: (err: unknown) => this.fail(errorMessage(toUiErrorCode(err))),
        complete: () => {
          this.writing.set(false);
          this.spend.refresh(1000);
          if (!this.failure())
            this.announcement.set($localize`:@@study.lessonReady:Aula pronta.`);
          this.lesson.reload();
        },
      });
  }

  /** BR-5: one more activity of the kind asked, kept with the lesson. */
  protected more(kind: StudyMoreKind): void {
    if (this.adding()) return;
    this.adding.set(kind);
    this.failure.set('');
    this.segments.set([]);
    this.liveSources.set([]);
    this.api
      .more(this.topic(), this.node(), kind)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (event) => this.take(event),
        error: (err: unknown) => this.fail(errorMessage(toUiErrorCode(err))),
        complete: () => {
          this.adding.set(null);
          this.spend.refresh(1000);
          if (!this.failure())
            this.announcement.set(
              $localize`:@@study.moreReady:Nova atividade no fim da aula, depois das que já estavam.`,
            );
          this.lesson.reload();
        },
      });
  }

  /** A citation of the lesson opens its source at the page it names. */
  protected cite(event: MouseEvent): void {
    const n = citedSource(event.target);
    if (n === null) return;
    const live = this.writing() || this.adding() !== null;
    const sources = live ? this.liveSources() : this.sources();
    const source = sources.find((s) => s.n === n);
    if (!source) return;
    event.preventDefault();
    this.open(source, citedAt(event.target));
  }

  protected open(source: AnswerSource, at = ''): void {
    const cited = pagesOf(source, at) ?? source.pages?.[0] ?? null;
    this.opened.emit({
      id: source.id,
      title: source.title,
      pages: cited && { kind: cited.kind, from: cited.from, to: cited.to },
    });
  }

  /** "Concluir": the summary, the tutor's comment and the next step (FR-5). */
  protected close(): void {
    const summary = this.summary().trim();
    if (!summary) return;
    this.closing.set(true);
    this.failure.set('');
    this.api
      .close(this.topic(), this.node(), summary)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.closing.set(false);
          this.closed.set(result);
          this.closedLesson.emit(result);
        },
        error: (err: unknown) => {
          this.closing.set(false);
          this.failure.set(errorMessage(toUiErrorCode(err)));
        },
      });
  }

  protected typed(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement) this.summary.set(target.value);
  }

  private take(event: ResearchEvent): void {
    if (event.type === 'token')
      this.segments.update((all) => {
        const last = all.at(-1);
        return last?.segment === event.segment
          ? [...all.slice(0, -1), { ...last, text: last.text + event.text }]
          : [...all, { segment: event.segment, text: event.text }];
      });
    if (event.type === 'retract')
      this.segments.update((all) =>
        all.filter((s) => s.segment !== event.segment),
      );
    if (event.type === 'sources') this.liveSources.set(event.sources);
    if (event.type === 'error')
      this.fail(
        aiErrorMessage(toResearchErrorCode(event.code), event.limit ?? null),
      );
  }

  private fail(message: string): void {
    this.writing.set(false);
    this.adding.set(null);
    this.failure.set(message);
  }
}
