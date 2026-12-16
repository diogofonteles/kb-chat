import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  STUDY_MASTERY,
  studyProgressSchema,
  type StudyDiagnostic,
  type StudyMastery,
  type StudyProgress,
  type StudyProgressAdjust,
  type StudyProgressGoal,
  type StudyProgressSubject,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyProgressApi, progressUrl } from '@core/api/study-progress-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import { UiBanner, UiButton, UiPill, UiProgress } from '@ui/index.js';
import type { Observable } from 'rxjs';
import { studyPayer } from './study-payer.js';
import {
  KNOWN_LABELS,
  MASTERY_HINTS,
  MASTERY_LABELS,
  dayOf,
  evidenceText,
} from './study-progress-text.js';

/**
 * Mastery and progress (KBC-205 FR-3): per line of the goal card, how many of its subjects the
 * person does alone and what is missing (BR-4); per subject, its state and last evidence, set by
 * hand when the person says so (BR-5); a practice the AI does not watch takes a record (BR-6);
 * and the optional initial diagnostic (FR-2).
 */
@Component({
  selector: 'app-study-progress',
  imports: [UiBanner, UiButton, UiPill, UiProgress],
  templateUrl: './study-progress.html',
  styleUrl: './study-progress.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyProgressPanel {
  private readonly api = inject(StudyProgressApi);
  private readonly spend = inject(SpendStore);
  private readonly destroyRef = inject(DestroyRef);

  readonly topic = input.required<string>();
  /** The study state the page last read: a change reads the panel again. */
  readonly revision = input<unknown>(null);
  /** There is a path: the diagnostic has subjects to ask about. */
  readonly hasPath = input(false);
  /** The diagnostic marked subjects known: the page reads the path again. */
  readonly changed = output();

  protected readonly loaded = httpResource(() => progressUrl(this.topic()), {
    parse: (body) => studyProgressSchema.parse(body),
  });
  protected readonly progress = linkedSignal<StudyProgress | null>(() =>
    this.loaded.hasValue() ? this.loaded.value() : null,
  );
  protected readonly diagnostic = linkedSignal<StudyDiagnostic | null>(
    () => this.progress()?.diagnostic ?? null,
  );
  protected readonly open = computed(() => this.diagnostic()?.current ?? null);
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  protected readonly answer = signal('');
  protected readonly recording = signal<number | null>(null);
  protected readonly note = signal('');
  protected readonly payer = studyPayer();

  protected readonly states = STUDY_MASTERY;
  protected readonly masteryLabels = MASTERY_LABELS;
  protected readonly masteryHints = MASTERY_HINTS;
  protected readonly knownLabels = KNOWN_LABELS;
  protected readonly evidenceText = evidenceText;
  protected readonly dayOf = dayOf;

  constructor() {
    effect(() => {
      this.revision();
      untracked(() => {
        if (!this.loaded.isLoading()) this.loaded.reload();
      });
    });
  }

  protected subjectsOf(goal: StudyProgressGoal): StudyProgressSubject[] {
    const subjects = this.progress()?.subjects ?? [];
    return subjects.filter((one) => goal.subjects.includes(one.node));
  }

  /** BR-4: what is missing for the line, by name. */
  protected missing(goal: StudyProgressGoal): string[] {
    return this.subjectsOf(goal)
      .filter((one) => one.mastery === 'new' || one.mastery === 'building')
      .map((one) => one.name);
  }

  /** BR-5: a state chosen by hand; "" goes back to the evidence. */
  protected setMastery(node: string, event: Event): void {
    const value =
      event.target instanceof HTMLSelectElement ? event.target.value : '';
    const change: StudyProgressAdjust = this.isMastery(value)
      ? { kind: 'mastery', node, mastery: value }
      : { kind: 'clear', node };
    this.adjust(change);
  }

  protected startRecord(line: number): void {
    this.note.set('');
    this.recording.set(line);
  }

  protected typedNote(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement)
      this.note.set(event.target.value);
  }

  /** BR-6: the person's own record of a practice done outside. */
  protected record(line: number): void {
    const note = this.note().trim();
    if (!note) return;
    this.adjust({ kind: 'external', line, note }, () =>
      this.recording.set(null),
    );
  }

  protected typedAnswer(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement)
      this.answer.set(event.target.value);
  }

  /** FR-2: open (or resume) the diagnostic. */
  protected diagnose(): void {
    this.ask(this.api.diagnose(this.topic()));
  }

  protected send(): void {
    const answer = this.answer().trim();
    if (!answer) return;
    this.ask(this.api.answer(this.topic(), answer));
  }

  private isMastery(value: string): value is StudyMastery {
    return (STUDY_MASTERY as readonly string[]).includes(value);
  }

  private adjust(change: StudyProgressAdjust, after?: () => void): void {
    this.start();
    this.api
      .adjust(this.topic(), change)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (progress) => {
          this.progress.set(progress);
          this.busy.set(false);
          after?.();
        },
        error: (err: unknown) => this.failed(err),
      });
  }

  private ask(request: Observable<StudyDiagnostic>): void {
    this.start();
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (diagnostic) => {
        this.diagnostic.set(diagnostic);
        this.answer.set('');
        this.busy.set(false);
        this.spend.refresh(1000);
        if (diagnostic.current === null) this.changed.emit();
      },
      error: (err: unknown) => this.failed(err),
    });
  }

  private start(): void {
    this.busy.set(true);
    this.failure.set('');
  }

  private failed(err: unknown): void {
    this.failure.set(errorMessage(toUiErrorCode(err)));
    this.busy.set(false);
  }
}
