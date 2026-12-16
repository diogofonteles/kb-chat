import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { StudyLessonAudio } from '@kb-chat/contracts';
import { fireEvent, render, screen } from '@testing-library/angular';
import { MediaEngine } from '@core/media/media-engine.js';
import { OfflineReviewSync } from '@core/offline/offline-review-sync.js';
import { LessonAudio } from './lesson-audio.js';

const URL = '/api/v1/topics/bio/study/lessons/glicolise/audio';
const FILE = `${URL}/file`;

async function open(state: StudyLessonAudio) {
  const engine = {
    source: signal<{ id: string } | null>(null),
    playing: signal(false),
    load: vi.fn((source: { id: string }) => engine.source.set(source)),
    play: vi.fn(),
    toggle: vi.fn(),
    positionNowMs: () => 0,
  };
  const rendered = await render(LessonAudio, {
    inputs: { topic: 'bio', node: 'glicolise', name: 'Glicólise' },
    providers: [
      provideZonelessChangeDetection(),
      provideHttpClient(),
      provideHttpClientTesting(),
      provideRouter([]),
      { provide: MediaEngine, useValue: engine },
      {
        provide: OfflineReviewSync,
        useValue: { person: signal('ana@example.com') },
      },
    ],
  });
  const http = TestBed.inject(HttpTestingController);
  TestBed.tick();
  http.expectOne(URL).flush(state);
  await rendered.fixture.whenStable();
  return { ...rendered, http, engine };
}

describe('LessonAudio (KBC-208 FR-3)', () => {
  it('AC-3: the cost first; made, it plays in the app player; ready, it plays with no new call', async () => {
    const { fixture, http, engine } = await open({
      ready: false,
      url: null,
      voice: 'openai',
      chars: 2000,
      estimateUsd: 0.03,
    });
    expect(
      screen.getByText(
        'Gerar o áudio desta aula custa até US$ 0,03. Depois, ouvir de novo não custa nada.',
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', { name: 'Gerar o áudio e ouvir' }),
    );
    const made = http.expectOne({ url: URL, method: 'POST' });
    made.flush({
      ready: true,
      url: FILE,
      voice: 'openai',
      chars: 2000,
      estimateUsd: 0.03,
    });
    await fixture.whenStable();
    expect(engine.load).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'lesson:bio:glicolise',
        src: FILE,
        title: 'Glicólise',
        lesson: { link: ['/acervos', 'bio', 'estudar'] },
      }),
      0,
    );
    expect(engine.play).toHaveBeenCalled();
    http.verify();
  });

  it('AC-7: a provider with no voice says so, points to Configurações and offers nothing to pay', async () => {
    await open({
      ready: false,
      url: null,
      voice: null,
      chars: 2000,
      estimateUsd: null,
    });
    expect(screen.getByText(/A IA que você usa não tem voz/u)).toBeTruthy();
    expect(screen.getByRole('link', { name: '⚙ Configurações' })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Gerar o áudio e ouvir' }),
    ).toBeNull();
  });

  it("AC-8: today's cap reached shows the limit and nothing plays", async () => {
    const { fixture, http, engine } = await open({
      ready: false,
      url: null,
      voice: 'openai',
      chars: 2000,
      estimateUsd: 0.03,
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Gerar o áudio e ouvir' }),
    );
    http
      .expectOne({ url: URL, method: 'POST' })
      .flush(
        { error: { code: 'DAILY_CAP_REACHED', message: 'x' } },
        { status: 429, statusText: 'Too Many Requests' },
      );
    await fixture.whenStable();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(engine.load).not.toHaveBeenCalled();
  });
});
