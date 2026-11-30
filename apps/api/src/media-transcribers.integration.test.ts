import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openMediaDatabase } from './adapters/sqlite/media-database.js';
import { MEDIA_MIGRATIONS } from './adapters/sqlite/media-migrations.js';
import { SqliteTranscriberStore } from './adapters/sqlite/sqlite-transcriber-store.js';
import { TranscriberService } from './modules/media/index.js';
import { SERVER_TRANSCRIBER_ID } from './modules/media/transcriber-service.js';

const T0 = new Date('2026-11-03T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const VM_TOKEN = 'the-vm-worker-token-of-at-least-32-chars';
let clock: Date;
let store: SqliteTranscriberStore;
let service: TranscriberService;

const later = (ms: number) => (clock = new Date(clock.getTime() + ms));

beforeEach(() => {
  clock = T0;
  store = new SqliteTranscriberStore(
    openMediaDatabase(':memory:', MEDIA_MIGRATIONS),
  );
  service = new TranscriberService({
    store,
    tokenKey: Buffer.alloc(32, 3),
    vmToken: VM_TOKEN,
    now: () => clock,
  });
});
afterEach(() => (clock = T0));

describe('TranscriberService (KBC-036)', () => {
  it('names the VM worker by its token, for conversions, measures, cuts and Groq transcriptions', () => {
    // KBC-037: `transcribe` too, but the lease gives the VM only the jobs routed to Groq.
    expect(service.identify(VM_TOKEN)).toEqual({
      leaseName: null,
      kinds: ['transcode', 'silences', 'waveform', 'cut', 'transcribe'],
    });
    expect(service.identify('')).toBeNull();
    expect(service.identify('not-a-paired-token')).toBeNull();
  });

  it('names a paired transcriber by its token, for transcriptions and track documents (KBC-114 AC-7)', () => {
    const { token, transcriber } = service.pair({
      name: 'Mac',
      pairedBy: 'owner',
    });
    expect(service.identify(token)).toEqual({
      leaseName: `transcriber:${transcriber.id}`,
      kinds: ['transcribe', 'kb-publish'],
    });
    expect(service.identify(`${token}x`)).toBeNull();
  });

  it('a token hashed with another key opens nothing', () => {
    const { token } = service.pair({ name: 'Mac', pairedBy: 'owner' });
    const other = new TranscriberService({
      store,
      tokenKey: Buffer.alloc(32, 4),
      vmToken: VM_TOKEN,
    });
    expect(other.identify(token)).toBeNull();
  });

  it('is on while a transcriber was seen within the hour, then off since then (FR-1)', () => {
    expect(service.presence()).toEqual({ transcriber: 'none', offSince: null });
    const { token } = service.pair({ name: 'Mac', pairedBy: 'owner' });
    expect(service.presence()).toEqual({
      transcriber: 'off',
      offSince: T0.toISOString(),
    });
    later(5_000);
    service.identify(token);
    const seenAt = clock.toISOString();
    expect(service.presence()).toEqual({ transcriber: 'on', offSince: null });
    later(2 * HOUR);
    service.pair({ name: 'Mac novo', pairedBy: 'owner' });
    // Off since the last time one was seen, not since the newest pairing.
    expect(service.presence()).toEqual({
      transcriber: 'off',
      offSince: seenAt,
    });
  });

  it('records a visit at most every 10 s', () => {
    const { token, transcriber } = service.pair({
      name: 'Mac',
      pairedBy: 'owner',
    });
    service.identify(token);
    later(3_000);
    service.identify(token);
    expect(service.list()[0]?.lastSeenAt).toBe(T0.toISOString());
    later(10_000);
    service.identify(token);
    expect(service.list()).toMatchObject([
      { id: transcriber.id, lastSeenAt: clock.toISOString(), online: true },
    ]);
  });

  it('refuses to revoke an unknown transcriber', () => {
    expect(() =>
      service.revoke('cccccccc-cccc-4ccc-8ccc-cccccccccccc'),
    ).toThrow(/Unknown transcriber/);
  });
});

describe('The server writes the vault (KBC-198, ADR 0042)', () => {
  const SERVER_TOKEN = 'the-vault-worker-token-of-32-chars-or-more';
  const serverOf = (token = SERVER_TOKEN) =>
    new TranscriberService({
      store,
      tokenKey: Buffer.alloc(32, 3),
      vmToken: VM_TOKEN,
      serverToken: token,
      now: () => clock,
    });

  it('AC-1: saves the server transcriber, which publishes and only publishes, named by its token', () => {
    const server = serverOf();
    expect(server.ensureServer()).toMatchObject({
      id: SERVER_TRANSCRIBER_ID,
      name: 'Servidor',
      kinds: ['kb-publish'],
    });
    expect(server.identify(SERVER_TOKEN)).toEqual({
      leaseName: `transcriber:${SERVER_TRANSCRIBER_ID}`,
      kinds: ['kb-publish'],
    });
    expect(server.serverOwnsVault).toBe(true);
  });

  it('AC-1: a new token replaces the old one, and the server is never saved twice', () => {
    serverOf().ensureServer();
    const next = serverOf(`${SERVER_TOKEN}-new`);
    next.ensureServer();
    expect(next.identify(SERVER_TOKEN)).toBeNull();
    expect(next.identify(`${SERVER_TOKEN}-new`)?.leaseName).toBe(
      `transcriber:${SERVER_TRANSCRIBER_ID}`,
    );
    expect(
      next.list().filter((one) => one.id === SERVER_TRANSCRIBER_ID),
    ).toHaveLength(1);
  });

  it('AC-2: no paired transcriber keeps publishing once the server writes the vault', () => {
    const { token, transcriber } = service.pair({
      name: 'Mac',
      pairedBy: 'owner',
    });
    const server = serverOf();
    server.ensureServer();
    // It downloads recording links for the server instead (AC-3).
    expect(server.identify(token)?.kinds).toEqual(['transcribe', 'link-audio']);
    expect(service.identify(token)?.kinds).toEqual(['transcribe']);
    expect(() => server.setKinds(transcriber.id, ['kb-publish'])).toThrow(
      expect.objectContaining({ code: 'MEDIA_CONFLICT' }),
    );
    expect(
      server.setKinds(transcriber.id, ['transcribe', 'diarize']).kinds,
    ).toEqual(['transcribe', 'diarize']);
  });

  it('AC-2: the screen neither changes nor revokes the server transcriber', () => {
    const server = serverOf();
    server.ensureServer();
    expect(() =>
      server.setKinds(SERVER_TRANSCRIBER_ID, ['transcribe']),
    ).toThrow(expect.objectContaining({ code: 'MEDIA_CONFLICT' }));
    expect(() => server.revoke(SERVER_TRANSCRIBER_ID)).toThrow(
      expect.objectContaining({ code: 'MEDIA_CONFLICT' }),
    );
  });

  it('takes another name when a paired one is called Servidor', () => {
    service.pair({ name: 'servidor', pairedBy: 'owner' });
    expect(serverOf().ensureServer()?.name).toBe('Servidor (acervo)');
  });

  it('going back: without the token the server transcriber is revoked and a Mac may publish again', () => {
    serverOf().ensureServer();
    expect(service.ensureServer()).toBeNull();
    expect(service.list().some((one) => one.id === SERVER_TRANSCRIBER_ID)).toBe(
      false,
    );
    const { transcriber } = service.pair({ name: 'Mac', pairedBy: 'owner' });
    expect(service.setKinds(transcriber.id, ['kb-publish']).kinds).toEqual([
      'kb-publish',
    ]);
  });

  it('AC-4: without the token nothing changes: no server, and a Mac may publish', () => {
    const { transcriber } = service.pair({ name: 'Mac', pairedBy: 'owner' });
    expect(service.ensureServer()).toBeNull();
    expect(service.serverOwnsVault).toBe(false);
    expect(service.setKinds(transcriber.id, ['kb-publish']).kinds).toEqual([
      'kb-publish',
    ]);
  });
});
