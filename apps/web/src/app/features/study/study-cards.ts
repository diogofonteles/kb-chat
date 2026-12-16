import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  STUDY_REVIEW_KINDS,
  studyCardsSchema,
  studyReviewKindSchema,
  type StudyReviewCard,
  type StudyReviewKind,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyReviewApi, cardsUrl } from '@core/api/study-review-api.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import type { Observable } from 'rxjs';
import { KIND_LABELS, cardHtml, sourceLabel } from './study-card-text.js';
import type { LessonOpening } from './study-lesson-opening.js';

interface Draft {
  readonly kind: StudyReviewKind;
  readonly front: string;
  readonly back: string;
}

const EMPTY: Draft = { kind: 'short', front: '', back: '' };

/**
 * "Cartões" (KBC-203 FR-3): every review card, to edit, suspend or delete (for good: AC-5),
 * and a card of the person's own.
 */
@Component({
  selector: 'app-study-cards',
  imports: [UiBanner, UiButton, UiIcon],
  templateUrl: './study-cards.html',
  styleUrl: './study-cards.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyCards {
  private readonly api = inject(StudyReviewApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly topic = input.required<string>();
  readonly opened = output<LessonOpening>();
  readonly back = output();
  /** A card was added, changed or deleted: the queue's count changes. */
  readonly changed = output();

  protected readonly loaded = httpResource(() => cardsUrl(this.topic()), {
    parse: (body) => studyCardsSchema.parse(body),
  });
  /** The card being edited, with its new text. */
  protected readonly editing = signal<{ id: number; draft: Draft } | null>(
    null,
  );
  protected readonly confirming = signal<number | null>(null);
  protected readonly adding = signal<Draft | null>(null);
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly announcement = signal('');

  protected readonly kinds = STUDY_REVIEW_KINDS;
  protected readonly kindLabels = KIND_LABELS;
  protected readonly html = cardHtml;
  protected readonly sourceLabel = sourceLabel;

  protected edit(card: StudyReviewCard): void {
    this.confirming.set(null);
    this.editing.set({
      id: card.id,
      draft: { kind: card.kind, front: card.front, back: card.back },
    });
  }

  protected typedEdit(field: 'front' | 'back', event: Event): void {
    const value = textOf(event);
    this.editing.update(
      (one) => one && { ...one, draft: { ...one.draft, [field]: value } },
    );
  }

  protected save(): void {
    const one = this.editing();
    if (!one || !filled(one.draft)) return;
    const { front, back } = one.draft;
    this.run(this.api.patch(this.topic(), one.id, { front, back }), () => {
      this.editing.set(null);
      this.announce($localize`:@@cards.saved:Cartão salvo.`);
    });
  }

  protected suspend(card: StudyReviewCard): void {
    this.run(
      this.api.patch(this.topic(), card.id, { suspended: !card.suspended }),
      () =>
        this.announce(
          card.suspended
            ? $localize`:@@cards.resumed:Cartão volta à revisão.`
            : $localize`:@@cards.suspended:Cartão suspenso.`,
        ),
    );
  }

  /** "Apagar" asks once; the card is then gone for good (AC-5). */
  protected remove(card: StudyReviewCard): void {
    if (this.confirming() !== card.id) {
      this.confirming.set(card.id);
      return;
    }
    this.run(this.api.remove(this.topic(), card.id), () => {
      this.confirming.set(null);
      this.announce($localize`:@@cards.deleted:Cartão apagado.`);
    });
  }

  protected startAdding(): void {
    this.editing.set(null);
    this.adding.set(EMPTY);
  }

  protected typedNew(field: keyof Draft, event: Event): void {
    const value = textOf(event);
    const parsed =
      field === 'kind' ? studyReviewKindSchema.safeParse(value) : null;
    if (parsed && !parsed.success) return;
    this.adding.update((draft) => draft && { ...draft, [field]: value });
  }

  protected create(): void {
    const draft = this.adding();
    if (!draft || !filled(draft)) return;
    this.run(this.api.create(this.topic(), draft), () => {
      this.adding.set(null);
      this.announce($localize`:@@cards.created:Cartão criado.`);
    });
  }

  protected filled = filled;

  protected openSource(card: StudyReviewCard): void {
    if (card.source) this.opened.emit(card.source);
  }

  private announce(text: string): void {
    this.announcement.set(text);
    this.loaded.reload();
    this.changed.emit();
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

function textOf(event: Event): string {
  const target = event.target;
  return target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
    ? target.value
    : '';
}

function filled(draft: Draft): boolean {
  return draft.front.trim() !== '' && draft.back.trim() !== '';
}
