import { DOCUMENT } from '@angular/common';
import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import {
  STUDY_CARD_MAX,
  STUDY_CARD_MIN,
  studyStateSchema,
  type StudyAnswers,
  type StudyNext,
  type StudyState,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyApi, studyUrl } from '@core/api/study-api.js';
import { ChatStore } from '@features/chat/chat-store.js';
import { CollectionHeading } from '@features/chat/collection-heading.js';
import { DocumentPanel } from '@features/document/document-panel.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { map, type Observable } from 'rxjs';
import { StudyLesson, type LessonOpening } from './study-lesson.js';

/** Why this is the next activity (KBC-200 FR-3). */
const REASONS: Record<StudyNext['reason'], () => string> = {
  first: () =>
    $localize`:@@study.reasonFirst:É o primeiro assunto do mapa do acervo.`,
  continue: () =>
    $localize`:@@study.reasonContinue:É o assunto seguinte ao que você estudou por último.`,
  done: () =>
    $localize`:@@study.reasonDone:Você já passou por todos os assuntos; reveja o último.`,
};

const DESKTOP_QUERY = '(min-width: 1024px)';

const EMPTY_ANSWERS: StudyAnswers = {
  purpose: '',
  deadline: '',
  start: '',
  materials: '',
};

/**
 * "Estudar" (KBC-200): a collection turned into a study goal. Without a goal, the purpose
 * questions and an editable goal card (FR-2); with one, where the person stopped (FR-6), the
 * one next activity and the map's subjects (FR-3), and a lesson with its sources (FR-4).
 */
@Component({
  selector: 'app-study-page',
  imports: [RouterLink, StudyLesson, DocumentPanel, UiBanner, UiButton, UiIcon],
  templateUrl: './study-page.html',
  styleUrl: './study-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyPage {
  private readonly api = inject(StudyApi);
  private readonly chat = inject(ChatStore);
  private readonly destroyRef = inject(DestroyRef);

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
  private readonly written = signal<StudyState | null>(null);
  protected readonly state = computed<StudyState | null>(
    () =>
      this.written() ?? (this.loaded.hasValue() ? this.loaded.value() : null),
  );
  protected readonly title = computed(
    () =>
      this.chat.topicList().find((one) => one.slug === this.slug())?.title ??
      this.slug(),
  );

  protected readonly answers = signal<StudyAnswers>(EMPTY_ANSWERS);
  /** The card being written or edited; null when the goal is shown as kept. */
  protected readonly card = signal<string[] | null>(null);
  protected readonly editing = signal(false);
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly cardMin = STUDY_CARD_MIN;
  protected readonly cardMax = STUDY_CARD_MAX;
  protected readonly cardValid = computed(() => {
    const lines = (this.card() ?? [])
      .map((line) => line.trim())
      .filter(Boolean);
    return lines.length >= STUDY_CARD_MIN && lines.length <= STUDY_CARD_MAX;
  });

  /** The subject whose lesson is open. */
  protected readonly lesson = signal<{ node: string; name: string } | null>(
    null,
  );
  protected readonly opened = signal<LessonOpening | null>(null);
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
    this.written.set(null);
    this.loaded.reload();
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
