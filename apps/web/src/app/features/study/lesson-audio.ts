import { HttpClient, httpResource } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import {
  studyLessonAudioSchema,
  type StudyLessonAudio,
} from '@kb-chat/contracts';
import { errorMessage, toUiErrorCode } from '@core/api/api-error.js';
import { lessonUrl } from '@core/api/study-api.js';
import { MediaEngine } from '@core/media/media-engine.js';
import { UiBanner, UiButton, UiIcon } from '@ui/index.js';
import { map } from 'rxjs';

const audioUrl = (topic: string, node: string): string =>
  `${lessonUrl(topic, node)}/audio`;

/** Where the person stopped in a lesson's audio, on this device (BR-3, "retomar"). */
const positionKey = (id: string): string => `kb-chat.lesson-audio.${id}`;

/**
 * "Ouvir esta aula" (KBC-208 FR-3): the cost first; once made, the lesson plays in the app's
 * player (speed, seeking, the mini-player) and opening it again costs nothing (BR-4). With a
 * provider that has no voice it says so and points to Configurações (AC-7).
 */
@Component({
  selector: 'app-lesson-audio',
  imports: [RouterLink, UiBanner, UiButton, UiIcon],
  template: `
    @if (state.hasValue()) {
      @let audio = state.value();
      <div
        class="lesson-audio"
        role="group"
        aria-labelledby="lesson-audio-title"
      >
        <h3 id="lesson-audio-title" i18n="@@lessonAudio.title">
          Ouvir esta aula
        </h3>
        @if (audio.ready) {
          <button uiButton="outline" type="button" (click)="play(audio)">
            <ui-icon name="play" [size]="18" />
            <span>{{ playing() ? labels.playingNow : labels.listen }}</span>
          </button>
        } @else if (audio.voice === null) {
          <p class="note" i18n="@@lessonAudio.noVoice">
            A IA que você usa não tem voz. Para ouvir as aulas, escolha OpenAI
            ou Gemini em <a routerLink="/configuracoes">⚙ Configurações</a>.
            Nada é cobrado.
          </p>
        } @else {
          <p class="note">{{ costOf(audio) }}</p>
          <button
            uiButton="outline"
            type="button"
            [disabled]="busy()"
            (click)="make()"
            i18n="@@lessonAudio.make"
          >
            Gerar o áudio e ouvir
          </button>
        }
        @if (failure()) {
          <ui-banner tone="err" role="alert" [title]="failure()" />
        }
        @if (busy()) {
          <p class="note" role="status" i18n="@@lessonAudio.making">
            Gerando o áudio com a voz da sua IA…
          </p>
        }
      </div>
    }
  `,
  styles: `
    .lesson-audio {
      display: grid;
      gap: var(--space-2);
      justify-items: start;
    }
    h3 {
      margin: 0;
      font-size: var(--text-sm);
      color: var(--color-text-muted);
    }
    .note {
      margin: 0;
      color: var(--color-text-muted);
      font-size: var(--text-sm);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LessonAudio {
  private readonly http = inject(HttpClient);
  private readonly engine = inject(MediaEngine);
  private readonly destroyRef = inject(DestroyRef);

  readonly topic = input.required<string>();
  readonly node = input.required<string>();
  readonly name = input.required<string>();

  protected readonly state = httpResource(
    () => audioUrl(this.topic(), this.node()),
    { parse: (body) => studyLessonAudioSchema.parse(body) },
  );
  protected readonly busy = signal(false);
  protected readonly failure = signal('');
  private readonly id = computed(() => `lesson:${this.topic()}:${this.node()}`);
  protected readonly playing = computed(
    () => this.engine.source()?.id === this.id() && this.engine.playing(),
  );
  protected readonly labels = {
    listen: $localize`:@@lessonAudio.listen:Ouvir`,
    playingNow: $localize`:@@lessonAudio.playing:Tocando no player`,
  };

  constructor() {
    // Paused (or left), the place is kept on this device: opening it again resumes there.
    effect(() => {
      const mine = this.engine.source()?.id === this.id();
      if (mine && !this.engine.playing()) untracked(() => this.keepPosition());
    });
  }

  protected costOf(audio: StudyLessonAudio): string {
    const usd = audio.estimateUsd ?? 0;
    if (usd === 0)
      return $localize`:@@lessonAudio.free:Gerar o áudio desta aula não tem custo com a sua IA.`;
    const shown = usd.toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    });
    return $localize`:@@lessonAudio.cost:Gerar o áudio desta aula custa até US$ ${shown}:usd:. Depois, ouvir de novo não custa nada.`;
  }

  protected make(): void {
    this.busy.set(true);
    this.failure.set('');
    this.http
      .post(audioUrl(this.topic(), this.node()), null)
      .pipe(
        map((body) => studyLessonAudioSchema.parse(body)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (audio) => {
          this.busy.set(false);
          this.state.set(audio);
          this.play(audio);
        },
        error: (err: unknown) => {
          this.busy.set(false);
          this.failure.set(errorMessage(toUiErrorCode(err)));
        },
      });
  }

  protected play(audio: StudyLessonAudio): void {
    if (!audio.url) return;
    if (this.engine.source()?.id === this.id()) {
      this.engine.toggle();
      return;
    }
    this.engine.load(
      {
        id: this.id(),
        title: this.name(),
        src: audio.url,
        artist: $localize`:@@lessonAudio.artist:Aula`,
        lesson: { link: ['/acervos', this.topic(), 'estudar'] },
      },
      this.keptPosition(),
    );
    this.engine.play();
  }

  private keepPosition(): void {
    try {
      localStorage.setItem(
        positionKey(this.id()),
        String(Math.round(this.engine.positionNowMs())),
      );
    } catch {
      // Storage refused: the audio starts from the beginning next time.
    }
  }

  private keptPosition(): number {
    try {
      return Number(localStorage.getItem(positionKey(this.id())) ?? 0) || 0;
    } catch {
      return 0;
    }
  }
}
