import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TUS_UPLOAD } from '@core/media/tus-upload.js';
import { FakeTus } from '../../testing/fake-tus.js';
import { DocumentUploadsApi, type SendEvent } from './document-uploads-api.js';

const URL = '/api/v1/document-uploads/d1/upload';

function setup() {
  const tus = new FakeTus();
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: TUS_UPLOAD, useValue: tus.factory },
    ],
  });
  return { api: TestBed.inject(DocumentUploadsApi), tus };
}

describe('DocumentUploadsApi.send', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the file over tus to its address and says when it is done', () => {
    const { api, tus } = setup();
    const events: SendEvent[] = [];
    api.send(URL, new Blob(['abc'])).subscribe((event) => events.push(event));
    expect(tus.last.options.uploadUrl).toBe(URL);
    tus.last.progress(3, 3);
    tus.last.succeed();
    expect(events).toEqual([
      { kind: 'progress', loaded: 3, total: 3 },
      { kind: 'done' },
    ]);
  });

  it('starts again from where the server stopped when nothing moved for 90 s (KBC-193 AC-2)', async () => {
    const { api, tus } = setup();
    const failed = vi.fn();
    api.send(URL, new Blob(['abc'])).subscribe({ error: failed });
    tus.last.progress(1, 3);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(tus.sessions).toHaveLength(1);
    expect(tus.last.starts).toBe(2);
    expect(failed).not.toHaveBeenCalled();
  });

  it('starts nothing again once taken off the list (KBC-193 AC-5)', async () => {
    const { api, tus } = setup();
    const sending = api.send(URL, new Blob(['abc'])).subscribe();
    sending.unsubscribe();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(tus.last.aborted).toBe(true);
    expect(tus.last.starts).toBe(1);
  });
});
