import { httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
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

  /** Read again whenever the page's state changes, even while a read is on its way. */
  protected readonly loaded = httpResource(
    () => {
      this.revision();
      return { url: progressUrl(this.topic()) };
    },
    { parse: (body) => studyProgressSchema.parse(body) },
  );
  /** The last panel read for this collection stays on screen while it is read again. */
  protected readonly progress = linkedSignal<
    { readonly topic: string; readonly read: StudyProgress | null },
    StudyProgress | null
  >({
    source: () => ({
      topic: this.topic(),
      read: this.loaded.hasValue() ? this.loaded.value() : null,
    }),
    computation: (now, before) =>
      now.read ??
      (before && before.source.topic === now.topic ? before.value : null),
  });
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

  /** Each picker and its button name their subject (one page lists several). */
  protected adjustLabel(name: string): string {
    return $localize`:@@study.progress.adjustOf:Ajustar o estado de ${name}:name:`;
  }

  protected saveLabel(name: string): string {
    return $localize`:@@study.progress.saveStateOf:Salvar estado de ${name}:name:`;
  }

  /** The state picked for a subject, not saved yet. */
  protected readonly picked = signal<Readonly<Record<string, string>>>({});

  protected pick(node: string, event: Event): void {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const value = event.target.value;
    this.picked.update((all) => ({ ...all, [node]: value }));
  }

  /** What the picker shows: the pick, else the hand-set state, else "by the evidence". */
  protected choiceOf(subject: StudyProgressSubject): string {
    return (
      this.picked()[subject.node] ?? (subject.adjusted ? subject.mastery : '')
    );
  }

  protected unsaved(subject: StudyProgressSubject): boolean {
    const pick = this.picked()[subject.node];
    return (
      pick !== undefined && pick !== (subject.adjusted ? subject.mastery : '')
    );
  }

  /** BR-5: the state chosen by hand, saved by its button; "" goes back to the evidence. */
  protected saveMastery(node: string): void {
    const value = this.picked()[node] ?? '';
    const change: StudyProgressAdjust = this.isMastery(value)
      ? { kind: 'mastery', node, mastery: value }
      : { kind: 'clear', node };
    this.adjust(change, () =>
      this.picked.update((all) =>
        Object.fromEntries(Object.entries(all).filter(([one]) => one !== node)),
      ),
    );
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
    const question = this.open();
    if (!answer || question === null) return;
    this.ask(this.api.answer(this.topic(), { question, answer }));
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
    const code = toUiErrorCode(err);
    this.failure.set(errorMessage(code));
    this.busy.set(false);
    // Answered in another tab: show the question the diagnostic is on.
    if (code === 'STUDY_DIAGNOSTIC_MOVED') this.loaded.reload();
  }
}
