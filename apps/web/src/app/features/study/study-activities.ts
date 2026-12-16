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
  STUDY_EXERCISE_KINDS,
  formatPages,
  type AnswerSource,
  type StudyActivity,
  type StudyActivityKind,
  type StudyCorrection,
  type StudyErrorKind,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyApi } from '@core/api/study-api.js';
import {
  citedAt,
  citedSource,
  pagesOf,
  renderAnswer,
} from '@features/answer/answer-format.js';
import { UiButton } from '@ui/index.js';
import type { LessonOpening } from './study-lesson-opening.js';

const KIND_LABELS: Record<StudyActivityKind, string> = {
  explanation: $localize`:@@study.kind.explanation:Explicação`,
  worked_example: $localize`:@@study.kind.worked:Exemplo resolvido`,
  faded_exercise: $localize`:@@study.kind.faded:Complete os passos`,
  open_exercise: $localize`:@@study.kind.open:Exercício`,
  multiple_choice: $localize`:@@study.kind.choice:Múltipla escolha`,
  case: $localize`:@@study.kind.case:Caso`,
  retrieval: $localize`:@@study.kind.retrieval:Sem consultar o material`,
};

const ERROR_LABELS: Record<StudyErrorKind, string> = {
  distraction: $localize`:@@study.error.distraction:Distração`,
  concept_gap: $localize`:@@study.error.conceptGap:Lacuna de conceito`,
  transfer_failure: $localize`:@@study.error.transfer:Não aplicou o que sabe a um caso novo`,
};

interface Shown {
  readonly activity: StudyActivity;
  readonly label: string;
  readonly html: string;
  readonly exercise: boolean;
  readonly correction: StudyCorrection | null;
}

/**
 * A lesson's activities, or the interleaved list's (KBC-202): each one's text, and for an
 * exercise a box for the answer the tutor corrects, with the grade, the kind of error and
 * the source with its page (BR-3, BR-4).
 */
@Component({
  selector: 'app-study-activities',
  imports: [UiButton],
  templateUrl: './study-activities.html',
  styleUrl: './study-activities.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(click)': 'cite($event)' },
})
export class StudyActivities {
  private readonly api = inject(StudyApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly topic = input.required<string>();
  /** The lesson's subject, or null for the interleaved list. */
  readonly node = input.required<string | null>();
  readonly activities = input.required<readonly StudyActivity[]>();
  readonly corrections = input.required<readonly StudyCorrection[]>();
  /** The sources the activities cite (the lesson's, or the list's). */
  readonly sources = input.required<readonly AnswerSource[]>();
  readonly opened = output<LessonOpening>();

  /** Corrections made on this page, over the ones the lesson came with. */
  private readonly made = signal<ReadonlyMap<number, StudyCorrection>>(
    new Map(),
  );
  protected readonly drafts = signal<ReadonlyMap<number, string>>(new Map());
  protected readonly correcting = signal<number | null>(null);
  /** Said once when a correction arrives (one live region, not one per correction). */
  protected readonly announcement = signal('');
  protected readonly failure = signal<{ id: number; text: string } | null>(
    null,
  );

  protected readonly shown = computed<Shown[]>(() => {
    const kept = new Map(this.corrections().map((c) => [c.activity, c]));
    const made = this.made();
    return this.activities().map((activity) => ({
      activity,
      label: KIND_LABELS[activity.kind],
      html: renderAnswer(activity.body, this.sources()),
      exercise: STUDY_EXERCISE_KINDS.includes(activity.kind),
      correction: made.get(activity.id) ?? kept.get(activity.id) ?? null,
    }));
  });

  protected errorLabel(kind: StudyErrorKind | null): string {
    return kind
      ? ERROR_LABELS[kind]
      : $localize`:@@study.error.none:Nenhum erro`;
  }

  protected grade(score: number): string {
    return $localize`:@@study.grade:Nota ${Math.round(score * 10)}:grade: de 10`;
  }

  protected commentHtml(correction: StudyCorrection): string {
    return renderAnswer(correction.comment, correction.sources);
  }

  protected pagesLabel(source: AnswerSource): string {
    const first = source.pages?.[0];
    return first ? formatPages(first) : '';
  }

  protected draftOf(id: number): string {
    return this.drafts().get(id) ?? '';
  }

  protected typed(id: number, event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement)) return;
    this.drafts.update((all) => new Map(all).set(id, target.value));
  }

  /** "Corrigir": the tutor reads the answer against the key and the collection (FR-2). */
  protected correct(id: number): void {
    const answer = this.draftOf(id).trim();
    if (!answer || this.correcting() !== null) return;
    this.correcting.set(id);
    this.failure.set(null);
    this.api
      .answer(this.topic(), this.node(), { activity: id, answer })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (correction) => {
          this.correcting.set(null);
          this.made.update((all) => new Map(all).set(id, correction));
          this.announcement.set(
            $localize`:@@study.correctionReady:Correção pronta: ${this.grade(correction.score)}:grade:.`,
          );
          // The answer now shows in the correction; the box is ready for another.
          this.drafts.update((all) => new Map(all).set(id, ''));
        },
        error: (err: unknown) => {
          this.correcting.set(null);
          this.failure.set({ id, text: errorMessage(toUiErrorCode(err)) });
        },
      });
  }

  /** A citation in a correction opens the correction's source; others, the lesson's. */
  protected cite(event: MouseEvent): void {
    const n = citedSource(event.target);
    if (n === null || !(event.target instanceof Element)) return;
    const holder = event.target.closest<HTMLElement>('[data-correction]');
    const sources = holder
      ? (this.shown().find(
          (one) => String(one.activity.id) === holder.dataset['correction'],
        )?.correction?.sources ?? [])
      : this.sources();
    const source = sources.find((s) => s.n === n);
    if (!source) return;
    event.preventDefault();
    event.stopPropagation();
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
}
