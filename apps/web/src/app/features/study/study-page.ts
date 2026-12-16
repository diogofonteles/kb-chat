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
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  STUDY_CARD_MAX,
  STUDY_CARD_MIN,
  STUDY_TIMING_MAX,
  STUDY_TIMING_MIN,
  studyStateSchema,
  type StudyAnswers,
  type StudyNext,
  type StudyPlanKind,
  type StudyPlanned,
  type StudyState,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { isOffline } from '@core/offline/offline-review-sync.js';
import { StudyApi, studyUrl } from '@core/api/study-api.js';
import { StudyPlanApi } from '@core/api/study-plan-api.js';
import { SessionStore } from '@core/auth/session-store.js';
import { ChatStore } from '@features/chat/chat-store.js';
import { CollectionHeading } from '@features/chat/collection-heading.js';
import { DocumentPanel } from '@features/document/document-panel.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { map, type Observable } from 'rxjs';
import { StudyPathPanel } from './study-path.js';
import { StudyInterleavedList } from './study-interleaved.js';
import { StudyCards } from './study-cards.js';
import { StudyLesson, type LessonOpening } from './study-lesson.js';
import { StudyReview } from './study-review.js';
import { StudyPlanPanel } from './study-plan.js';
import { StudyProgressPanel } from './study-progress.js';
import { StudyTutor } from './study-tutor.js';

/** Why this is the next activity (KBC-200 FR-3). */
const REASONS: Record<StudyNext['reason'], () => string> = {
  first: () => $localize`:@@study.reasonFirst:É o primeiro assunto a estudar.`,
  continue: () =>
    $localize`:@@study.reasonContinue:É o assunto seguinte ao que você estudou por último.`,
  unlocked: () =>
    $localize`:@@study.reasonUnlocked:Você já estudou ou já sabe o que ele pede antes.`,
  done: () =>
    $localize`:@@study.reasonDone:Você já passou por todos os assuntos; reveja o último.`,
};

const DESKTOP_QUERY = '(min-width: 1024px)';

const EMPTY_ANSWERS: StudyAnswers = {
  purpose: '',
  deadline: '',
  start: '',
  materials: '',
  examDate: '',
};

/**
 * "Estudar" (KBC-200): a collection turned into a study goal. Without a goal, the purpose
 * questions and an editable goal card (FR-2); with one, where the person stopped (FR-6), the
 * one next activity and the map's subjects (FR-3), and a lesson with its sources (FR-4).
 */
/** A planned activity under way (KBC-206 BR-6). */
interface PlanStarted {
  readonly kind: StudyPlanKind;
  readonly node: string | null;
  readonly at: number;
}

const minutesSince = (at: number): number => (Date.now() - at) / 60_000;

@Component({
  selector: 'app-study-page',
  imports: [
    RouterLink,
    StudyLesson,
    StudyPathPanel,
    DocumentPanel,
    UiBanner,
    UiButton,
    UiIcon,
    StudyInterleavedList,
    StudyReview,
    StudyCards,
    StudyTutor,
    StudyProgressPanel,
    StudyPlanPanel,
  ],
  templateUrl: './study-page.html',
  styleUrl: './study-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyPage {
  private readonly api = inject(StudyApi);
  private readonly planApi = inject(StudyPlanApi);
  private readonly chat = inject(ChatStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly session = inject(SessionStore);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The collection, from the route (`/acervos/:slug/estudar`). */
  protected readonly slug = toSignal(
    inject(ActivatedRoute).paramMap.pipe(
      map((params) => params.get('slug') ?? ''),
    ),
    { requireSync: true },
  );
  protected readonly loaded = httpResource(() => studyUrl(this.slug()), {
    parse: (body) => studyStateSchema.parse(body),
  });
  /** The latest answer of a write, over what was loaded. */
  private readonly written = linkedSignal<string, StudyState | null>({
    source: this.slug,
    computation: () => null,
  });
  /**
   * KBC-208 FR-1: with no network the page cannot read the study state, but today's review
   * kept on the device still opens (the review reads its own kept queue).
   */
  protected readonly offlineReview = computed(
    () => !this.state() && isOffline(this.loaded.error()),
  );
  protected readonly state = computed<StudyState | null>(
    () =>
      this.written() ?? (this.loaded.hasValue() ? this.loaded.value() : null),
  );
  protected readonly title = computed(
    () =>
      this.chat.topicList().find((one) => one.slug === this.slug())?.title ??
      this.slug(),
  );

  // What the page holds for one collection starts over with another (the route reuses it).
  protected readonly answers = linkedSignal<string, StudyAnswers>({
    source: this.slug,
    computation: () => EMPTY_ANSWERS,
  });
  /** The card being written or edited; null when the goal is shown as kept. */
  protected readonly card = linkedSignal<string, string[] | null>({
    source: this.slug,
    computation: () => null,
  });
  protected readonly editing = linkedSignal({
    source: this.slug,
    computation: () => false,
  });
  protected readonly busy = signal(false);
  protected readonly failure = linkedSignal({
    source: this.slug,
    computation: () => '',
  });
  protected readonly cardMin = STUDY_CARD_MIN;
  protected readonly cardMax = STUDY_CARD_MAX;
  protected readonly cardValid = computed(() => {
    const lines = (this.card() ?? [])
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.length >= STUDY_CARD_MIN && lines.length <= STUDY_CARD_MAX;
  });

  /** The subject whose lesson is open. */
  protected readonly lesson = linkedSignal<
    string,
    { node: string; name: string } | null
  >({ source: this.slug, computation: () => null });
  /** Today's review or the card list, over the page (KBC-203). */
  protected readonly view = linkedSignal<string, 'review' | 'cards' | null>({
    source: this.slug,
    computation: () => null,
  });
  /** The tutor beside the open lesson (KBC-204); another lesson closes it. */
  protected readonly tutor = linkedSignal<
    { node: string; name: string } | null,
    boolean
  >({ source: () => this.lesson(), computation: () => false });
  /** What the person was writing to the tutor, kept while a source takes the panel. */
  protected readonly tutorDraft = linkedSignal<
    { node: string; name: string } | null,
    string
  >({ source: () => this.lesson(), computation: () => '' });
  protected readonly opened = linkedSignal<string, LessonOpening | null>({
    source: this.slug,
    computation: () => null,
  });
  /** Masters may hide study mode from the collection (D2). */
  protected readonly master = computed(
    () => this.session.me()?.role === 'master',
  );
  /** On a phone the source covers the page as a sheet, as it does beside an answer. */
  protected readonly phone = signal(
    !(
      inject(DOCUMENT).defaultView?.matchMedia?.(DESKTOP_QUERY).matches ?? true
    ),
  );

  constructor() {
    inject(CollectionHeading).follow(
      computed(() => ({ kind: 'topic' as const, slug: this.slug() })),
    );
  }

  protected answer(field: keyof StudyAnswers, event: Event): void {
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    )
      this.answers.update((all) => ({ ...all, [field]: target.value }));
  }

  /** "Propor metas": the person's AI drafts the card (FR-2). */
  protected draft(): void {
    if (!this.answers().purpose.trim()) return;
    this.run(this.api.draft(this.slug(), this.answers()), (card) =>
      this.card.set(card),
    );
  }

  protected editLine(index: number, event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) return;
    this.card.update((lines) =>
      (lines ?? []).map((line, at) => (at === index ? target.value : line)),
    );
  }

  protected addLine(): void {
    this.card.update((lines) => [...(lines ?? []), 'Vou conseguir ']);
  }

  protected removeLine(index: number): void {
    this.card.update((lines) => (lines ?? []).filter((_, at) => at !== index));
  }

  /** "Confirmar metas": the goal is kept (FR-2). */
  protected confirm(): void {
    const card = (this.card() ?? []).map((line) => line.trim()).filter(Boolean);
    this.run(
      this.api.saveGoal(this.slug(), { answers: this.answers(), card }),
      (state) => {
        this.written.set(state);
        this.card.set(null);
        this.editing.set(false);
      },
    );
  }

  /** "Editar metas": the kept goal back in the form. */
  protected edit(state: StudyState): void {
    if (!state.goal) return;
    this.answers.set(state.goal.answers);
    this.card.set([...state.goal.card]);
    this.editing.set(true);
  }

  protected study(node: string, name: string): void {
    this.opened.set(null);
    this.lesson.set({ node, name });
    this.focusAfterRender('#lesson-title');
  }

  /** The tutor closed: focus goes back to the button that opened it (WCAG 2.4.3). */
  protected closeTutor(): void {
    this.tutor.set(false);
    this.focusAfterRender('#lesson-tutor', '#lesson-title');
  }

  /** "Revisar agora" or "Cartões" (KBC-203). */
  protected openView(view: 'review' | 'cards'): void {
    this.started.set(null);
    this.cutOf.set(null);
    this.opened.set(null);
    this.view.set(view);
    this.focusAfterRender(view === 'review' ? '#review-title' : '#cards-title');
  }

  /** Back from the review: the count is read again (BR-5); `answered` cards were graded. */
  protected closeView(answered = 0): void {
    this.measuredCards(answered);
    this.view.set(null);
    this.opened.set(null);
    this.refresh();
    this.focusAfterRender('#review-today-title', '#study-title');
  }

  /** The path changed on the server: read the state again. */
  protected refresh(): void {
    this.written.set(null);
    this.loaded.reload();
  }

  /** Back from a lesson: to the subject list, focus on its heading (WCAG 2.4.3). */
  protected backToSubjects(): void {
    // A planned lesson left without closing it measures nothing (BR-6).
    this.started.set(null);
    this.cutOf.set(null);
    this.lesson.set(null);
    this.opened.set(null);
    this.focusAfterRender(
      '#path-title',
      '#subjects-title',
      '#next-title',
      '#study-title',
    );
  }

  /** "Esconder/Mostrar o modo de estudo" (D2): masters only. */
  protected setHidden(hidden: boolean): void {
    this.run(this.api.setHidden(this.slug(), hidden), () => {
      this.chat.topics.reload();
      this.written.set(null);
      this.loaded.reload();
    });
  }

  /** Focus on the first of `selectors` the page shows, once it renders. */
  private focusAfterRender(...selectors: string[]): void {
    afterNextRender(
      () => {
        const root = this.host.nativeElement;
        const target = selectors
          .map((one) => root.querySelector<HTMLElement>(one))
          .find((one) => one !== null);
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  protected goalLabel(index: number): string {
    return $localize`:@@study.goalLabel:Meta ${index + 1}:n:`;
  }

  protected removeLabel(index: number): string {
    return $localize`:@@study.removeGoal:Remover meta ${index + 1}:n:`;
  }

  protected reason(next: StudyNext): string {
    return REASONS[next.reason]();
  }

  /** A lesson was closed: the state is read again, with where the person stopped (FR-6). */
  protected lessonClosed(): void {
    const started = this.started();
    this.started.set(null);
    if (
      started &&
      started.kind !== 'cards' &&
      started.node === this.lesson()?.node
    )
      this.sendTiming(started.kind, minutesSince(started.at));
    this.written.set(null);
    this.loaded.reload();
  }

  /**
   * KBC-206: the planned activity, started from the plan; its time is measured until that
   * very activity ends (BR-6), and the lesson shows only what its kind promised (BR-4).
   */
  private readonly started = signal<PlanStarted | null>(null);
  /** The cut the lesson shows; it stays after the lesson is closed (R2-04). */
  private readonly cutOf = signal<{ node: string; kind: StudyPlanKind } | null>(
    null,
  );
  protected readonly planKind = computed(() => {
    const cut = this.cutOf();
    return cut && cut.node === this.lesson()?.node ? cut.kind : null;
  });

  /** "Ver a aula inteira": the time from now on is a full lesson's (R2-02). */
  protected widened(): void {
    this.started.update((one) => one && { ...one, kind: 'lesson' });
    this.cutOf.set(null);
  }

  protected startPlanned(activity: StudyPlanned): void {
    if (activity.kind === 'cards') this.openView('review');
    else if (activity.node && activity.name)
      this.study(activity.node, activity.name);
    else return;
    this.started.set({
      kind: activity.kind,
      node: activity.node,
      at: Date.now(),
    });
    if (activity.node)
      this.cutOf.set({ node: activity.node, kind: activity.kind });
  }

  /** Cards are measured per card: the planner multiplies by how many are due. */
  private measuredCards(answered: number): void {
    const started = this.started();
    this.started.set(null);
    if (started?.kind !== 'cards' || answered < 1) return;
    this.sendTiming('cards', minutesSince(started.at) / answered);
  }

  /** BR-6: one measured activity; outside the contract's bounds it is not sent. */
  private sendTiming(kind: StudyPlanKind, minutes: number): void {
    // R2-03: 3 s is a card's floor; any other activity takes at least 15 s.
    const floor = kind === 'cards' ? STUDY_TIMING_MIN : 0.25;
    if (minutes < floor || minutes > STUDY_TIMING_MAX) return;
    this.planApi
      .timing(this.slug(), { kind, minutes: Math.round(minutes * 100) / 100 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ error: () => undefined });
  }

  private run<T>(call: Observable<T>, done: (value: T) => void): void {
    this.busy.set(true);
    this.failure.set('');
    call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (value) => {
        this.busy.set(false);
        done(value);
      },
      error: (err: unknown) => {
        this.busy.set(false);
        this.failure.set(errorMessage(toUiErrorCode(err)));
      },
    });
  }
}
