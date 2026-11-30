import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import {
  TRANSCRIBER_ONLINE_MS,
  type MediaJobKind,
  type PairedTranscriber,
  type Transcriber,
  type TranscriberPresence,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import {
  leaseNameOf,
  type TranscriberRecord,
  type TranscriberStorePort,
} from '../../ports/transcriber-store.js';

/** What a worker token may do: the job kinds it leases and the name its leases carry. */
export interface WorkerIdentity {
  /** Fixed by the token (a paired transcriber); null lets the VM worker name itself. */
  readonly leaseName: string | null;
  readonly kinds: readonly MediaJobKind[];
}

/** Whether a transcriber can pick a job up now (FR-1). */
export interface Presence {
  readonly transcriber: TranscriberPresence;
  readonly offSince: string | null;
}

export interface TranscriberServiceDeps {
  readonly store: TranscriberStorePort;
  /** Keys the token hash (KB_CHAT_SECRETS_KEY): a copied database alone checks nothing. */
  readonly tokenKey: Buffer;
  /** The VM media worker's token (KB_CHAT_MEDIA_WORKER_TOKEN): conversions only. */
  readonly vmToken: string;
  /**
   * The vault's writer on the server (KBC-198, KB_CHAT_VAULT_WORKER_TOKEN): when set, it is
   * the only transcriber that publishes into the vault (ADR 0042).
   */
  readonly serverToken?: string;
  readonly now?: () => Date;
}

/**
 * A transcriber pairs for transcriptions and track documents (ADR 0023 §2; KBC-114 BR-7:
 * "Publica no acervo" comes on, and the Mac asks for it only with a vault and kb); the VM
 * converts, measures silences (KBC-044) and cuts tracks (KBC-068).
 */
const TRANSCRIBER_KINDS: readonly MediaJobKind[] = ['transcribe', 'kb-publish'];
const VM_WORKER: WorkerIdentity = {
  leaseName: null,
  // `transcribe`: only the ones routed to Groq (KBC-037); the lease filters the rest.
  kinds: ['transcode', 'silences', 'waveform', 'cut', 'transcribe'],
};
const TOKEN_PREFIX = 'nat_';
/**
 * The server's own transcriber (KBC-198): a fixed id, so a new token replaces the old one; a
 * UUID like any transcriber's (the screen's contract, QA-1).
 */
export const SERVER_TRANSCRIBER_ID = '5e7e0000-0000-4000-8000-000000000198';
const SERVER_NAMES = ['Servidor', 'Servidor (acervo)'] as const;
const SERVER_KINDS: readonly MediaJobKind[] = ['kb-publish'];
const PUBLISHES = 'kb-publish';
/** At most one "seen" write per transcriber in this window. */
const TOUCH_EVERY_MS = 10_000;

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];
const sameName = (a: string, b: string): boolean =>
  a.toLocaleLowerCase('pt-BR') === b.toLocaleLowerCase('pt-BR');
const digest = (value: string) => createHash('sha256').update(value).digest();
const isSame = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

/**
 * "Transcritores" (KBC-036 FR-5, BR-1, BR-2): masters pair a worker and see its token once;
 * every worker request is identified by its token, the VM's or a paired transcriber's.
 */
export class TranscriberService {
  private readonly now: () => Date;
  private readonly lastTouch = new Map<string, number>();

  constructor(private readonly deps: TranscriberServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Whether the server writes the vault (KBC-198): then only it publishes. */
  get serverOwnsVault(): boolean {
    return (this.deps.serverToken ?? '').length > 0;
  }

  /**
   * At start (KBC-198): the server's transcriber is saved with the token of the environment,
   * and no other may publish any more: the vault on the server is the original (ADR 0042).
   */
  ensureServer(): Transcriber | null {
    const token = this.deps.serverToken ?? '';
    if (token.length === 0) {
      // Going back (runbook 7d): without the token the server publishes no more, and a master
      // marks a Mac "Publica no acervo" again.
      this.deps.store.revoke({ id: SERVER_TRANSCRIBER_ID, now: this.now() });
      return null;
    }
    const others = this.deps.store
      .list()
      .filter((one) => one.id !== SERVER_TRANSCRIBER_ID);
    for (const other of others.filter((one) => one.kinds.includes(PUBLISHES)))
      this.deps.store.setKinds({
        id: other.id,
        kinds: other.kinds.filter((kind) => kind !== PUBLISHES),
      });
    const name =
      SERVER_NAMES.find(
        (candidate) => !others.some((one) => sameName(one.name, candidate)),
      ) ?? `Servidor ${SERVER_TRANSCRIBER_ID.slice(-4)}`;
    const record = this.deps.store.ensure({
      id: SERVER_TRANSCRIBER_ID,
      name,
      kinds: SERVER_KINDS,
      tokenHash: this.hashOf(token),
      createdBy: 'server',
      now: this.now(),
    });
    return this.toTranscriber(record);
  }

  pair(input: { name: string; pairedBy: string }): PairedTranscriber {
    const taken = this.deps.store
      .list()
      .some((one) => sameName(one.name, input.name));
    if (taken)
      throw new AppError('MEDIA_CONFLICT', 'A transcriber has this name', {
        details: { field: 'name' },
      });
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const record = this.deps.store.pair({
      id: randomUUID(),
      name: input.name,
      kinds: TRANSCRIBER_KINDS,
      tokenHash: this.hashOf(token),
      createdBy: input.pairedBy,
      now: this.now(),
    });
    return { transcriber: this.toTranscriber(record), token };
  }

  list(): Transcriber[] {
    return this.deps.store.list().map((record) => this.toTranscriber(record));
  }

  /**
   * What a paired transcriber may lease (KBC-064 FR-6): transcriptions, voice separations or
   * both, from the next call on. A job of a kind it no longer has cannot be finished by it:
   * its calls get 404, the lease expires and the job goes back to the queue.
   */
  setKinds(id: string, kinds: readonly MediaJobKind[]): Transcriber {
    this.assertNotServers(id);
    if (this.serverOwnsVault && kinds.includes(PUBLISHES))
      throw new AppError(
        'MEDIA_CONFLICT',
        'The server publishes into the vault: no other transcriber may',
        { details: { field: 'kinds' } },
      );
    const record = this.deps.store.setKinds({ id, kinds: unique(kinds) });
    if (!record) throw new AppError('NOT_FOUND', 'Unknown transcriber');
    return this.toTranscriber(record);
  }

  revoke(id: string): void {
    this.assertNotServers(id);
    if (!this.deps.store.revoke({ id, now: this.now() }))
      throw new AppError('NOT_FOUND', 'Unknown transcriber');
  }

  /** Who a bearer token is; null for an unknown or revoked one (401, FR-6). */
  identify(token: string): WorkerIdentity | null {
    if (token.length === 0) return null;
    if (isSame(token, this.deps.vmToken)) return VM_WORKER;
    const server = this.deps.serverToken ?? '';
    if (!token.startsWith(TOKEN_PREFIX) && !(server && isSame(token, server)))
      return null;
    const record = this.deps.store.byTokenHash(this.hashOf(token));
    if (!record) return null;
    this.seen(record.id);
    return { leaseName: leaseNameOf(record.id), kinds: this.kindsOf(record) };
  }

  /**
   * For the transcribers that lease `kind` (KBC-064 AC-9: one that does not separate voices
   * never says a separation will start): "on" when one was seen within the hour; otherwise
   * "off" since the last time any was seen (or, when none ever was, since the newest was
   * paired); "none" when none is paired for it.
   */
  presence(kind: MediaJobKind = 'transcribe'): Presence {
    const records = this.deps.store
      .list()
      .filter((record) => record.kinds.includes(kind));
    if (records.length === 0) return { transcriber: 'none', offSince: null };
    if (records.some((record) => this.isOnline(record)))
      return { transcriber: 'on', offSince: null };
    const seen = records.flatMap((record) =>
      record.lastSeenAt ? [record.lastSeenAt] : [],
    );
    const times = seen.length > 0 ? seen : records.map((one) => one.createdAt);
    return { transcriber: 'off', offSince: [...times].sort().at(-1) ?? null };
  }

  /** When a transcriber that leases `kind` was last heard from; null when none ever was. */
  lastSeenAt(kind: MediaJobKind): string | null {
    const seen = this.deps.store
      .list()
      .filter((record) => record.kinds.includes(kind))
      .flatMap((record) => (record.lastSeenAt ? [record.lastSeenAt] : []));
    return seen.sort().at(-1) ?? null;
  }

  private seen(id: string): void {
    const now = this.now();
    if (now.getTime() - (this.lastTouch.get(id) ?? 0) < TOUCH_EVERY_MS) return;
    this.lastTouch.set(id, now.getTime());
    this.deps.store.touch({ id, now });
  }

  /**
   * KBC-198 (ADR 0042): with the server writing the vault, a transcriber that transcribes also
   * downloads the sound of recording links for it, which the video sites refuse to the server.
   */
  private kindsOf(record: TranscriberRecord): readonly MediaJobKind[] {
    const links =
      this.serverOwnsVault &&
      record.id !== SERVER_TRANSCRIBER_ID &&
      record.kinds.includes('transcribe');
    return links ? [...record.kinds, 'link-audio'] : record.kinds;
  }

  /** The server's transcriber comes from the environment: the screen changes nothing of it. */
  private assertNotServers(id: string): void {
    if (this.serverOwnsVault && id === SERVER_TRANSCRIBER_ID)
      throw new AppError(
        'MEDIA_CONFLICT',
        "The server's transcriber is set by its environment",
      );
  }

  private hashOf(token: string): string {
    return createHmac('sha256', this.deps.tokenKey)
      .update(`transcriber-token:${token}`)
      .digest('base64url');
  }

  private isOnline(record: TranscriberRecord): boolean {
    if (!record.lastSeenAt) return false;
    const age = this.now().getTime() - Date.parse(record.lastSeenAt);
    return age <= TRANSCRIBER_ONLINE_MS;
  }

  private toTranscriber(record: TranscriberRecord): Transcriber {
    return {
      ...record,
      kinds: [...record.kinds],
      online: this.isOnline(record),
    };
  }
}
