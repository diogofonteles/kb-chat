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
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  STUDY_DEPTHS,
  type ResearchEvent,
  type StudyDepth,
  type StudyPath,
  type StudyPathEdit,
  type StudyPathEntry,
  type StudyPathOrigin,
} from '@kb-chat/contracts';
import {
  errorDetailsOf,
  errorMessage,
  toUiErrorCode,
} from '@core/api/api-error.js';
import { StudyApi } from '@core/api/study-api.js';
import { SpendStore } from '@core/spend/spend-store.js';
import {
  aiErrorMessage,
  toResearchErrorCode,
} from '@features/research/research-errors.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { studyPayer } from './study-payer.js';

const ORIGINS: Record<StudyPathOrigin, () => string> = {
  syllabus: () =>
    $localize`:@@study.pathFromSyllabus:Baseado na ementa enviada`,
  map: () => $localize`:@@study.pathFromMap:Baseado no mapa do acervo`,
  ai: () => $localize`:@@study.pathFromAi:Proposto pela IA a partir das fontes`,
};

const DEPTHS: Record<StudyDepth, () => string> = {
  essential: () => $localize`:@@study.depthEssential:essencial`,
  intermediate: () => $localize`:@@study.depthIntermediate:intermediária`,
  deep: () => $localize`:@@study.depthDeep:aprofundamento`,
  optional: () => $localize`:@@study.depthOptional:opcional`,
};

/** The explanation of a refused cycle (`details.explanation`, KBC-201 BR-4), if any. */
function explanationOf(err: unknown): string | null {
  const details = errorDetailsOf(err);
  return typeof details === 'object' &&
    details !== null &&
    'explanation' in details &&
    typeof details.explanation === 'string'
    ? details.explanation
    : null;
}

/**
 * The study path (KBC-201): its subjects in order with their needs and depth, edited by the
 * person one change at a time; made by the person's AI on "Montar percurso".
 */
@Component({
  selector: 'app-study-path',
  imports: [UiBanner, UiButton, UiIcon],
  templateUrl: './study-path.html',
  styleUrl: './study-path.css',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StudyPathPanel {
  private readonly api = inject(StudyApi);
  private readonly spend = inject(SpendStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly topic = input.required<string>();
  readonly path = input<StudyPath | null>(null);
  /** The path changed on the server: the page reads its state again. */
  readonly changed = output();
  readonly study = output<{ node: string; name: string }>();

  protected readonly payer = studyPayer();
  protected readonly building = signal(false);
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  /** The subject whose actions are open. */
  protected readonly editing = signal<string | null>(null);
  protected readonly depths = STUDY_DEPTHS;

  protected readonly originLabel = computed(() => {
    const path = this.path();
    return path ? ORIGINS[path.origin]() : '';
  });

  protected depthLabel(depth: StudyDepth): string {
    return DEPTHS[depth]();
  }

  /** "precisa de: A, B" with the names of the path's subjects. */
  protected needs(entry: StudyPathEntry): string {
    const items = this.path()?.items ?? [];
    return entry.requires
      .map((node) => items.find((one) => one.node === node)?.name ?? node)
      .join(', ');
  }

  protected others(entry: StudyPathEntry): StudyPathEntry[] {
    return (this.path()?.items ?? []).filter((one) => one.node !== entry.node);
  }

  protected toggle(node: string): void {
    this.editing.update((open) => (open === node ? null : node));
  }

  /** "Montar percurso" / "Gerar de novo": the AI's turn, streamed; the edits stay (BR-5). */
  protected build(): void {
    this.building.set(true);
    this.failure.set('');
    this.api
      .buildPath(this.topic())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (event) => this.take(event),
        error: (err: unknown) => this.fail(errorMessage(toUiErrorCode(err))),
        complete: () => {
          this.building.set(false);
          this.spend.refresh(1000);
          this.changed.emit();
        },
      });
  }

  protected edit(edit: StudyPathEdit): void {
    this.write(this.api.editPath(this.topic(), edit));
  }

  /** Whether the subject can go up or down a place: never past what it needs (B3). */
  protected canMove(entry: StudyPathEntry, by: -1 | 1): boolean {
    const items = this.path()?.items ?? [];
    const at = items.findIndex((one) => one.node === entry.node);
    const other = items[at + by];
    if (!other) return false;
    return by < 0
      ? !entry.requires.includes(other.node)
      : !other.requires.includes(entry.node);
  }

  /** Remove or merge: the subject's row is gone, so focus goes back to the heading (M3). */
  protected drop(edit: StudyPathEdit): void {
    this.write(this.api.editPath(this.topic(), edit), undefined, () => {
      this.editing.set(null);
      this.focusTitle();
    });
  }

  protected move(entry: StudyPathEntry, by: number): void {
    const at = (this.path()?.items ?? []).findIndex(
      (one) => one.node === entry.node,
    );
    this.edit({ kind: 'move', node: entry.node, to: Math.max(0, at + by) });
  }

  protected depth(entry: StudyPathEntry, event: Event): void {
    const value = (event.target as HTMLSelectElement | null)?.value;
    const depth = STUDY_DEPTHS.find((one) => one === value);
    if (depth) this.edit({ kind: 'depth', node: entry.node, depth });
  }

  /** A need ticked or unticked: the whole list is sent (FR-3); a refusal unticks it again. */
  protected need(entry: StudyPathEntry, other: string, event: Event): void {
    const box = event.target as HTMLInputElement | null;
    const on = box?.checked === true;
    const requires = on
      ? [...entry.requires, other]
      : entry.requires.filter((one) => one !== other);
    this.write(
      this.api.editPath(this.topic(), {
        kind: 'requires',
        node: entry.node,
        requires,
      }),
      () => {
        if (box) box.checked = !on;
      },
    );
  }

  protected merge(entry: StudyPathEntry, event: Event): void {
    const into = (event.target as HTMLSelectElement | null)?.value;
    if (into) this.drop({ kind: 'merge', node: entry.node, into });
  }

  protected settle(action: 'accept' | 'ignore'): void {
    this.write(this.api.settlePath(this.topic(), action));
  }

  private write(
    call: ReturnType<StudyApi['editPath']>,
    undo: () => void = () => undefined,
    after: () => void = () => undefined,
  ): void {
    this.busy.set(true);
    this.failure.set('');
    call.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.changed.emit();
        after();
      },
      error: (err: unknown) => {
        this.busy.set(false);
        undo();
        this.failure.set(
          explanationOf(err) ?? errorMessage(toUiErrorCode(err)),
        );
      },
    });
  }

  private focusTitle(): void {
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>('#path-title')
          ?.focus(),
      { injector: this.injector },
    );
  }

  private take(event: ResearchEvent): void {
    if (event.type !== 'error') return;
    this.fail(
      event.code === 'STUDY_PATH_EMPTY'
        ? $localize`:@@study.pathEmpty:A IA não devolveu nenhum assunto. Tente de novo.`
        : aiErrorMessage(toResearchErrorCode(event.code), event.limit ?? null),
    );
  }

  private fail(message: string): void {
    this.building.set(false);
    this.failure.set(message);
  }
}
