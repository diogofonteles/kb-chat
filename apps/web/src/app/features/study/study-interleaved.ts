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
import type { ResearchEvent, StudyInterleaved } from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyApi } from '@core/api/study-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import {
  aiErrorMessage,
  toResearchErrorCode,
} from '@features/research/research-errors.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { StudyActivities } from './study-activities.js';
import type { LessonOpening } from './study-lesson-opening.js';
import { studyPayer } from './study-payer.js';

/**
 * The interleaved list (KBC-202 FR-4): exercises from the related subjects the person studied,
 * mixed; shown only once two related subjects were studied (BR-6).
 */
@Component({
  selector: 'app-study-interleaved',
  imports: [UiBanner, UiButton, UiIcon, StudyActivities],
  templateUrl: './study-interleaved.html',
  styleUrl: './study-interleaved.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyInterleavedList {
  private readonly api = inject(StudyApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly spend = inject(SpendStore);

  readonly topic = input.required<string>();
  readonly list = input.required<StudyInterleaved>();
  readonly opened = output<LessonOpening>();
  /** A new list was kept: the page reads the state again. */
  readonly changed = output();

  protected readonly payer = studyPayer();
  protected readonly making = signal(false);
  protected readonly failure = signal('');
  protected readonly announcement = signal('');

  /** "Montar lista": the person's AI writes it (the key never reaches the page). */
  protected make(): void {
    if (this.making()) return;
    this.making.set(true);
    this.failure.set('');
    this.api
      .interleave(this.topic())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (event) => this.take(event),
        error: (err: unknown) => this.fail(errorMessage(toUiErrorCode(err))),
        complete: () => {
          this.making.set(false);
          this.spend.refresh(1000);
          if (this.failure()) return;
          this.announcement.set(
            $localize`:@@study.listReady:Lista intercalada pronta.`,
          );
          this.changed.emit();
        },
      });
  }

  private take(event: ResearchEvent): void {
    if (event.type === 'error')
      this.fail(
        aiErrorMessage(toResearchErrorCode(event.code), event.limit ?? null),
      );
  }

  private fail(message: string): void {
    this.making.set(false);
    this.failure.set(message);
  }
}
