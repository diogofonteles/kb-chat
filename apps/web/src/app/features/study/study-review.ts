import { DOCUMENT } from '@angular/common';
import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  STUDY_GRADES,
  studyReviewSchema,
  type StudyCardCheck,
  type StudyGrade,
  type StudyReview as Review,
  type StudyReviewCard,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyReviewApi, reviewUrl } from '@core/api/study-review-api.js';
import {
  OfflineReviewSync,
  isOffline,
} from '@core/offline/offline-review-sync.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import type { Observable } from 'rxjs';
import {
  GRADE_LABELS,
  KIND_LABELS,
  cardHtml,
  isOpen,
  sourceLabel,
} from './study-card-text.js';
import type { LessonOpening } from './study-lesson-opening.js';

/**
 * "Revisar" (KBC-203 FR-2): today's cards one at a time. A card the person grades shows its
 * answer on asking; an open one is read by the tutor first, who suggests the grade (BR-3).
 * "Parar por hoje" leaves the rest due: tomorrow they come first (BR-5).
 */
@Component({
  selector: 'app-study-review',
  imports: [UiBanner, UiButton, UiIcon],
  templateUrl: './study-review.html',
  styleUrl: './study-review.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyReview {
  private readonly api = inject(StudyReviewApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly offline = inject(OfflineReviewSync);
  private readonly window = inject(DOCUMENT).defaultView;

  readonly topic = input.required<string>();
  readonly opened = output<LessonOpening>();
  /** Back to the study page, with how many cards were graded (KBC-206 BR-6). */
  readonly back = output<number>();

  protected readonly loaded = httpResource(() => reviewUrl(this.topic()), {
    parse: (body) => studyReviewSchema.parse(body),
  });
  /** KBC-208: today's queue kept on the device, opened when there is no network. */
  protected readonly kept = signal<Review | null>(null);
  /** The queue as it was opened: grading a card moves on, it does not reload. */
  private readonly queue = linkedSignal<readonly StudyReviewCard[]>(() =>
    this.loaded.hasValue()
      ? this.loaded.value().cards
      : (this.kept()?.cards ?? []),
  );
  /** Opened from the device: grades wait for the network. */
  protected readonly fromDevice = computed(
    () => !this.loaded.hasValue() && this.kept() !== null,
  );
  protected readonly done = signal(0);
  protected readonly card = computed(() => this.queue()[this.done()] ?? null);
  protected readonly left = computed(() => this.queue().length - this.done());
  protected readonly revealed = linkedSignal({
    source: this.card,
    computation: () => false,
  });
  protected readonly draft = linkedSignal({
    source: this.card,
    computation: () => '',
  });
  protected readonly check = linkedSignal<
    StudyReviewCard | null,
    StudyCardCheck | null
  >({ source: this.card, computation: () => null });
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly announcement = signal('');

  protected readonly grades = STUDY_GRADES;
  protected readonly gradeLabels = GRADE_LABELS;
  protected readonly kindLabels = KIND_LABELS;
  protected readonly html = cardHtml;
  protected readonly isOpen = isOpen;
  protected readonly sourceLabel = sourceLabel;

  constructor() {
    effect(() => {
      const topic = this.topic();
      if (this.loaded.hasValue())
        void this.offline.keepQueue(topic, this.loaded.value());
      else if (isOffline(this.loaded.error()))
        this.offline.keptQueue(topic).then(
          (one) => this.kept.set(one),
          // The device's storage failed: say so instead of an endless "sem rede".
          () => this.failure.set(errorMessage('OFFLINE')),
        );
    });
  }

  protected typed(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement)
      this.draft.set(event.target.value);
  }

  /** "Corrigir": the tutor reads the answer and suggests a grade (BR-3). */
  protected correct(card: StudyReviewCard): void {
    const answer = this.draft().trim();
    if (!answer) return;
    this.run(this.api.check(this.topic(), card.id, answer), (check) => {
      this.check.set(check);
      this.revealed.set(true);
      this.focusAfterRender('#review-back');
      this.announcement.set(
        $localize`:@@review.checked:Correção pronta: sugestão ${GRADE_LABELS[check.suggested]}:grade:.`,
      );
    });
  }

  /** The answer, with focus on it: the button pressed is gone (WCAG 2.4.3). */
  protected reveal(): void {
    this.revealed.set(true);
    this.focusAfterRender('#review-back');
  }

  /** A grade: FSRS sets the next day, and the next card comes. */
  protected grade(card: StudyReviewCard, grade: StudyGrade): void {
    if (this.fromDevice() || this.window?.navigator.onLine === false) {
      void this.keepOffline(card, grade);
      return;
    }
    this.run(
      this.api.grade(this.topic(), card.id, grade),
      () => {
        // Graded with the network, it leaves the queue kept on the device too (BR-2).
        void this.offline.answered(this.topic(), card.id);
        this.next();
      },
      (err) =>
        isOffline(err) ? (void this.keepOffline(card, grade), true) : false,
    );
  }

  /** KBC-208 FR-2: the grade waits on the device; the next card comes all the same. */
  private async keepOffline(
    card: StudyReviewCard,
    grade: StudyGrade,
  ): Promise<void> {
    if (await this.offline.keep(this.topic(), card.id, grade)) this.next();
    else this.failure.set(errorMessage('OFFLINE'));
  }

  private next(): void {
    this.done.update((n) => n + 1);
    this.focusAfterRender('#review-front', '#review-title');
    this.announcement.set(
      this.left() > 0
        ? $localize`:@@review.next:Próximo cartão. Faltam ${this.left()}:left:.`
        : $localize`:@@review.finished:Revisão de hoje concluída.`,
    );
  }

  protected openSource(card: StudyReviewCard): void {
    if (card.source) this.opened.emit(card.source);
  }

  /** Focus on the first of `selectors` shown, once it renders. */
  private focusAfterRender(...selectors: string[]): void {
    afterNextRender(
      () =>
        selectors
          .map((one) => this.host.nativeElement.querySelector<HTMLElement>(one))
          .find((one) => one !== null)
          ?.focus(),
      { injector: this.injector },
    );
  }

  /** `handled`: a failure the caller took care of (true), so no message is shown. */
  private run<T>(
    call: Observable<T>,
    done: (value: T) => void,
    handled: (err: unknown) => boolean = () => false,
  ): void {
    this.busy.set(true);
    this.failure.set('');
    call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (value) => {
        this.busy.set(false);
        done(value);
      },
      error: (err: unknown) => {
        this.busy.set(false);
        if (!handled(err)) this.failure.set(errorMessage(toUiErrorCode(err)));
      },
    });
  }
}
