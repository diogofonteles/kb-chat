import { NgTemplateOutlet } from '@angular/common';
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
  model,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  studyTutorThreadSchema,
  type StudyTutorMessage,
  type StudyTutorMode,
  type StudyTutorThread,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyTutorApi, tutorUrl } from '@core/api/study-tutor-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import {
  citedAt,
  citedSource,
  pagesOf,
  renderAnswer,
} from '@features/answer/answer-format.js';
import { UiBanner, UiButton, UiIcon, UiPill, UiSheet } from '@ui/index.js';
import type { Observable } from 'rxjs';
import type { LessonOpening } from './study-lesson-opening.js';
import { studyPayer } from './study-payer.js';
import {
  MODE_LABELS,
  STRATEGY_LABELS,
  STUDY_TUTOR_MODE_OPTIONS,
} from './study-tutor-text.js';

/**
 * The tutor beside a lesson (KBC-204 FR-1): a conversation per subject where the person
 * switches between the tutor and plain research (BR-6), asks for the solution (BR-1) and
 * proves "Já sei isso" (BR-4). On a phone it is a full sheet over the lesson.
 */
@Component({
  selector: 'app-study-tutor',
  imports: [NgTemplateOutlet, UiBanner, UiButton, UiIcon, UiPill, UiSheet],
  templateUrl: './study-tutor.html',
  styleUrl: './study-tutor.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'cite($event)' },
})
export class StudyTutor {
  private readonly api = inject(StudyTutorApi);
  private readonly spend = inject(SpendStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly topic = input.required<string>();
  readonly node = input.required<string>();
  readonly name = input.required<string>();
  /** A phone: the panel is a sheet over the lesson. */
  readonly sheet = input(false);
  readonly opened = output<LessonOpening>();
  readonly closed = output();

  private readonly phoneSheet = viewChild(UiSheet);

  protected readonly loaded = httpResource(
    () => tutorUrl(this.topic(), this.node()),
    { parse: (body) => studyTutorThreadSchema.parse(body) },
  );
  /** The conversation as the server last sent it (the load, then each answer). */
  protected readonly thread = linkedSignal<StudyTutorThread | null>(() =>
    this.loaded.hasValue() ? this.loaded.value() : null,
  );
  protected readonly messages = computed(() => this.thread()?.messages ?? []);
  protected readonly mode = signal<StudyTutorMode>('tutor');
  /** Kept by the page, so opening a source from here loses nothing written. */
  readonly draft = model('');
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly announcement = signal('');
  protected readonly payer = studyPayer();

  protected readonly modes = STUDY_TUTOR_MODE_OPTIONS;
  protected readonly modeLabels = MODE_LABELS;
  protected readonly strategyLabels = STRATEGY_LABELS;

  constructor() {
    afterNextRender(() => {
      this.phoneSheet()?.open();
      this.heading()?.focus();
    });
  }

  protected html(message: StudyTutorMessage): string {
    return renderAnswer(message.text, message.sources);
  }

  protected chooseMode(mode: StudyTutorMode): void {
    this.mode.set(mode);
  }

  protected typed(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement) this.draft.set(target.value);
  }

  /** Ctrl or ⌘ + Enter sends, as a plain Enter writes a new line. */
  protected keydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    this.send();
  }

  protected send(solution = false): void {
    const text = this.draft().trim() || (solution ? this.solutionAsk : '');
    if (!text || this.busy()) return;
    // BR-6: an answer to an open check is the tutor's exercise.
    const tutor = solution || Boolean(this.thread()?.check);
    const mode = tutor ? 'tutor' : this.mode();
    this.run(
      this.api.ask(this.topic(), this.node(), { text, mode, solution }),
      true,
    );
  }

  /** BR-4: "Já sei isso" opens the check. */
  protected know(): void {
    if (this.busy()) return;
    this.run(this.api.know(this.topic(), this.node()), false);
  }

  /** A citation of a message opens its source at the page it names. */
  protected cite(event: MouseEvent): void {
    const n = citedSource(event.target);
    if (n === null || !(event.target instanceof Element)) return;
    // While the tutor answers, the panel stays: the answer is on its way here.
    if (this.busy()) {
      event.preventDefault();
      return;
    }
    const id = Number(
      event.target.closest('[data-message]')?.getAttribute('data-message'),
    );
    const message = this.messages().find((one) => one.id === id);
    const source = message?.sources.find((one) => one.n === n);
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
    const cited = pagesOf(source, citedAt(event.target)) ?? null;
    this.opened.emit({
      id: source.id,
      title: source.title,
      pages: cited && { kind: cited.kind, from: cited.from, to: cited.to },
    });
  }

  protected close(): void {
    this.phoneSheet()?.close();
    this.closed.emit();
  }

  private readonly solutionAsk = $localize`:@@study.tutor.solutionAsk:Mostre a solução.`;

  private run(request: Observable<StudyTutorThread>, clear: boolean): void {
    this.busy.set(true);
    this.failure.set('');
    this.announcement.set(
      $localize`:@@study.tutor.thinking:O tutor está pensando…`,
    );
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (thread) => {
        this.thread.set(thread);
        if (clear) this.draft.set('');
        this.done($localize`:@@study.tutor.replied:O tutor respondeu.`);
      },
      error: (err: unknown) => {
        const code = toUiErrorCode(err);
        this.failure.set(errorMessage(code));
        // Another tab moved the conversation: show it as it is now.
        if (code === 'STUDY_TUTOR_CHANGED') this.loaded.reload();
        this.done('');
      },
    });
  }

  private done(announcement: string): void {
    this.busy.set(false);
    this.announcement.set(announcement);
    this.spend.refresh(1000);
    afterNextRender(() => this.scrollToEnd(), { injector: this.injector });
  }

  /**
   * The reply in view. On a phone the reply takes the focus (the keyboard would cover it, and a
   * screen reader reads it); beside the lesson the focus goes back to the field.
   */
  private scrollToEnd(): void {
    const root = this.host.nativeElement;
    const last = root.querySelector<HTMLElement>('.messages > li:last-child');
    last?.scrollIntoView({ block: 'nearest' });
    if (this.sheet()) last?.focus();
    else root.querySelector<HTMLTextAreaElement>('#tutor-input')?.focus();
  }

  private heading(): HTMLElement | null {
    return this.host.nativeElement.querySelector('#tutor-title');
  }
}
