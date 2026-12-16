import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type {
  StudyCourseReading,
  StudyDisciplineInput,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { StudyCourseApi } from '@core/api/study-course-api.js';
import { UiButton } from '@ui/index.js';

/** The disciplines the AI read, for the person to confirm (AC-1). */
export interface CourseProposed {
  readonly semester: number;
  readonly disciplines: readonly StudyDisciplineInput[];
}

/** The most bytes of a curriculum PDF (the API's limit). */
const PDF_MAX_BYTES = 5 * 1024 * 1024;

/**
 * KBC-207 FR-1: a curriculum PDF read in two steps: its pages and what reading it costs
 * first (D2), the person's AI only when they send it. Typing the grid is always there (AC-5,
 * AC-8).
 */
@Component({
  selector: 'app-course-import',
  imports: [UiButton],
  templateUrl: './course-import.html',
  styleUrl: './course-page.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CourseImport {
  private readonly api = inject(StudyCourseApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly proposed = output<CourseProposed>();
  readonly typeInstead = output<number>();

  protected readonly semester = signal(1);
  protected readonly reading = signal<StudyCourseReading | null>(null);
  protected readonly busy = signal(false);
  protected readonly failure = signal('');

  protected setSemester(event: Event): void {
    const value =
      event.target instanceof HTMLInputElement ? Number(event.target.value) : 1;
    this.semester.set(Math.min(20, Math.max(1, Math.round(value) || 1)));
  }

  protected choose(event: Event): void {
    const file =
      event.target instanceof HTMLInputElement
        ? event.target.files?.[0]
        : undefined;
    this.reading.set(null);
    this.failure.set('');
    if (!file) return;
    if (file.size > PDF_MAX_BYTES) {
      this.failure.set(
        $localize`:@@course.import.tooLarge:O PDF passa de 5 MB. Envie um arquivo menor ou digite a grade.`,
      );
      return;
    }
    this.busy.set(true);
    this.api
      .read(file)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (reading) => {
          this.busy.set(false);
          this.reading.set(reading);
        },
        error: (err: unknown) => this.failed(err),
      });
  }

  protected readIt(): void {
    const reading = this.reading();
    if (!reading) return;
    const semester = this.semester();
    this.busy.set(true);
    this.failure.set('');
    this.api
      .propose(reading.id, semester)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ disciplines }) => {
          this.busy.set(false);
          this.proposed.emit({ semester, disciplines });
        },
        error: (err: unknown) => this.failed(err),
      });
  }

  protected cost(reading: StudyCourseReading): string {
    if (reading.estimateUsd === 0)
      return $localize`:@@course.import.free:Ler este PDF não tem custo por uso na sua IA.`;
    const usd = reading.estimateUsd.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
    return $localize`:@@course.import.cost:Ler este PDF com a sua IA custa até US$ ${usd}:usd:.`;
  }

  private failed(err: unknown): void {
    this.busy.set(false);
    const code = toUiErrorCode(err);
    this.failure.set(
      code === 'LLM_NOT_CONFIGURED'
        ? $localize`:@@course.import.noAi:Ler o PDF precisa de uma IA configurada em ⚙ Configurações. Você pode digitar a grade.`
        : errorMessage(code),
    );
  }
}
