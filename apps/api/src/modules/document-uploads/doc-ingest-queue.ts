import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type {
  DocIngestEntriesRequest,
  DocIngestJob,
  DocIngestResultRequest,
  DocIngestSource,
  DocIngestStateRequest,
  KbCollection,
} from '@kb-chat/contracts';
import { AppError } from '../../app-error.js';
import type {
  DocumentUploadFilesPort,
  DocumentUploadRecord,
} from '../../ports/document-uploads.js';
import type { LeaseOwner } from '../../ports/media-store.js';
import {
  BatchLedger,
  MIN_LEASE_USD,
  WORKING_STATES,
  isWorking,
  DOC_INGEST_LEASE_MS,
  isStalled,
} from './upload-batches.js';
import { inLineOrder } from './mac-line.js';
import type { UploadRecords } from './upload-records.js';

/** Crashes and lost leases a document survives before it is given up. */
export const DOC_INGEST_MAX_ATTEMPTS = 3;

export interface DocIngestQueueDeps {
  readonly records: UploadRecords;
  readonly files: DocumentUploadFilesPort;
  /** What kb may spend now (the media month's ceiling, ADR 0035 §11); zero waits. */
  readonly budgetUsd: () => number;
  /** What `kb topic new` needs for a collection created on the screen (KBC-114). */
  readonly collectionOf?: (topic: string) => KbCollection | null;
  /** The document is born at the upload's level (ADR 0036 §5): placed before it arrives. */
  readonly placeLevel?: (
    record: DocumentUploadRecord,
    documentId: string,
  ) => Promise<void>;
  /** kb's spend, booked on the media month like kb-publish's (ADR 0035 §11). */
  readonly book?: (record: DocumentUploadRecord, usd: number) => void;
  /** A recording link's audio becomes a media item of the sender (KBC-142 BR-5). */
  readonly adoptAudio?: (
    record: DocumentUploadRecord,
    audio: {
      readonly body: Readable;
      readonly bytes: number;
      readonly name: string;
    },
  ) => Promise<string>;
  /** The Mac wrote a document in the vault: an API that reads the same vault looks again. */
  readonly written?: (topic: string) => void;
  readonly onError?: (err: unknown, message: string) => void;
  readonly now?: () => Date;
}

/**
 * Which sent items a lease may take (KBC-198, ADR 0042): `documents` (files and pages, which
 * the vault's writer converts and ingests), `links` (recordings and lists, whose sound or
 * entries a transcriber downloads without touching the vault) or `all` (one Mac does both).
 */
export type DocLeaseScope = 'all' | 'documents' | 'links';

const LINK_KINDS: ReadonlySet<DocumentUploadRecord['kind']> = new Set([
  'recording',
  'list',
]);

/** A refused item accepted by a master is kb's work again, whatever it was sent as. */
function inScope(record: DocumentUploadRecord, scope: DocLeaseScope): boolean {
  if (scope === 'all') return true;
  const link = LINK_KINDS.has(record.kind) && !record.refused?.accepted;
  return scope === 'links' ? link : !link;
}

/** What the Mac's routes and the waker ask of it. */
export type DocIngestWork = Pick<
  DocIngestQueue,
  | 'adopt'
  | 'complete'
  | 'fail'
  | 'fileOf'
  | 'heartbeat'
  | 'isHeldBy'
  | 'isJob'
  | 'leasableJobs'
  | 'lease'
  | 'list'
  | 'step'
>;

const leaseLost = () =>
  new AppError('MEDIA_CONFLICT', 'This lease is no longer yours');

/**
 * The Mac's side of sent documents (KBC-149 FR-2, ADR 0040): the oldest received document
 * is leased with its source, the Mac says each step, and its result (or failure, with why)
 * ends the job. Kept apart from the media `jobs` (no media item), as kb-publish is.
 */
export class DocIngestQueue {
  private readonly now: () => Date;

  constructor(private readonly deps: DocIngestQueueDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** Documents a Mac could lease now (for the waker); none with the ceiling spent. */
  leasableJobs(): number {
    if (this.deps.budgetUsd() < MIN_LEASE_USD) return 0;
    const ledger = this.ledger();
    return this.deps.records
      .all()
      .filter((one) => this.isLeasable(one, ledger, null)).length;
  }

  private ledger(): BatchLedger {
    return new BatchLedger(this.deps.records.all(), this.now());
  }

  /**
   * Waiting (or its lease expired, or the Mac that asks went silent on it), with something
   * left of its inclusion's ceiling. `worker` null: whoever asks.
   */
  private isLeasable(
    record: DocumentUploadRecord,
    ledger: BatchLedger,
    worker: string | null,
  ): boolean {
    const now = this.now();
    const { lease } = record;
    // A Mac takes one at a time: asking for another, it is not at the one it went silent on.
    const dropped =
      lease !== null &&
      (!isWorking(record, now) ||
        (isStalled(record, now) &&
          (worker === null || lease.worker === worker)));
    const waiting =
      record.state === 'received' ||
      (WORKING_STATES.has(record.state) && dropped);
    // Taken off the list: cancelled, whatever its attempts already spent.
    if (record.dismissed) return false;
    return waiting && ledger.leftFor(record) >= MIN_LEASE_USD;
  }

  isJob(jobId: string): boolean {
    return this.deps.records.get(jobId) !== undefined;
  }

  isHeldBy(worker: string): boolean {
    const now = this.now();
    return this.deps.records
      .all()
      .some(
        (one) =>
          one.lease?.worker === worker &&
          isWorking(one, now) &&
          !isStalled(one, now),
      );
  }

  /**
   * The oldest leasable document; a lease that expired counts as an attempt spent. In the
   * map at once (one writer), saved in the background: a lease lost to a crash is leased again.
   */
  lease(
    worker: string,
    topic?: string,
    scope: DocLeaseScope = 'all',
  ): DocIngestJob | null {
    const monthUsd = this.deps.budgetUsd();
    if (monthUsd < MIN_LEASE_USD) return null;
    for (const record of this.waiting(worker, topic, scope)) {
      const attempts = record.attempts + (record.lease ? 1 : 0);
      if (attempts >= DOC_INGEST_MAX_ATTEMPTS) {
        this.later(this.giveUp(record, 'the Mac lost the job too many times'));
        continue;
      }
      const leased = this.leasedTo(worker, { record, attempts, monthUsd });
      this.later(this.deps.records.put(leased));
      return this.jobOf(leased);
    }
    return null;
  }

  /** The record as leased now, with what it may spend: the month's or its inclusion's left. */
  private leasedTo(
    worker: string,
    input: {
      record: DocumentUploadRecord;
      attempts: number;
      monthUsd: number;
    },
  ): DocumentUploadRecord {
    const { record, attempts, monthUsd } = input;
    const now = this.now();
    return {
      ...record,
      attempts,
      state: 'converting',
      lease: {
        leaseId: randomUUID(),
        worker,
        until: new Date(now.getTime() + DOC_INGEST_LEASE_MS).toISOString(),
        since: now.toISOString(),
        budgetUsd: Math.min(monthUsd, this.ledger().leftFor(record)),
      },
      updatedAt: now.toISOString(),
    };
  }

  /** Oldest first; `topic` keeps to one collection (the E2E fake Mac, as kb-publish's). */
  private waiting(
    worker: string | null,
    topic?: string,
    scope: DocLeaseScope = 'all',
  ): DocumentUploadRecord[] {
    const ledger = this.ledger();
    return this.deps.records
      .all()
      .filter((one) => topic === undefined || one.topic === topic)
      .filter((one) => inScope(one, scope))
      .filter((one) => this.isLeasable(one, ledger, worker))
      .sort(inLineOrder);
  }

  private jobOf(record: DocumentUploadRecord): DocIngestJob {
    const collection = this.deps.collectionOf?.(record.topic) ?? null;
    return {
      ...(collection && { collection }),
      id: record.id,
      leaseId: record.lease?.leaseId ?? '',
      kind: 'doc-ingest',
      topic: record.topic,
      attempt: record.attempts + 1,
      leaseMs: DOC_INGEST_LEASE_MS,
      budgetUsd: record.lease?.budgetUsd ?? 0,
      source: sourceOf(record),
      mayBringBack: record.owner.isMaster,
    };
  }

  /** The record this lease holds, still live; else 409 (the Mac drops its work). */
  private held(owner: LeaseOwner): DocumentUploadRecord {
    const record = this.deps.records.get(owner.jobId);
    if (
      !record ||
      !record.lease ||
      record.lease.leaseId !== owner.leaseId ||
      record.lease.worker !== owner.worker ||
      !WORKING_STATES.has(record.state)
    )
      throw leaseLost();
    return record;
  }

  heartbeat(owner: LeaseOwner): void {
    const record = this.held(owner);
    const until = new Date(this.now().getTime() + DOC_INGEST_LEASE_MS);
    this.later(
      this.deps.records.put({
        ...record,
        lease: {
          leaseId: owner.leaseId,
          worker: owner.worker,
          until: until.toISOString(),
          since: record.lease?.since ?? '',
          budgetUsd: record.lease?.budgetUsd ?? 0,
        },
      }),
    );
  }

  /** A save that the caller does not wait for: a failure is logged, never lost silently. */
  private later(saving: Promise<void>): void {
    saving.catch((err: unknown) =>
      this.deps.onError?.(err, 'document uploads: a change was not saved'),
    );
  }

  /** FR-2: the step the Mac is on now. */
  async step(owner: LeaseOwner, request: DocIngestStateRequest): Promise<void> {
    const record = this.held(owner);
    await this.deps.records.put({
      ...record,
      state: request.state,
      updatedAt: this.now().toISOString(),
    });
  }

  /** The file as sent, for the Mac (only while it holds the job). */
  async fileOf(owner: LeaseOwner): Promise<{ path: string; size: number }> {
    const record = this.held(owner);
    const file =
      record.kind === 'file' ? await this.deps.files.find(record.id) : null;
    if (!file) throw new AppError('NOT_FOUND', 'No such file for this job');
    return file;
  }

  /**
   * How it ended (FR-2, FR-3, AC-4): ready (on its way to the app with the next sync), the
   * document it repeats, or failed with why; the file is kept only until then.
   */
  async complete(
    owner: LeaseOwner,
    result: DocIngestResultRequest,
  ): Promise<void> {
    const record = this.held(owner);
    const { outcome } = result;
    // A level placed before the document arrives: it is never "Sem nível" (ADR 0036 §5).
    if (outcome.state === 'ready' && record.level)
      await this.deps.placeLevel?.(record, outcome.document.id);
    await this.deps.records.update(record.id, (current) => ({
      ...current,
      ...endOf(outcome, current),
      workMs: this.workedOn(record),
      lease: null,
      spentUsd: current.spentUsd + result.spendUsd,
      updatedAt: this.now().toISOString(),
    }));
    if (result.spendUsd > 0) this.deps.book?.(record, result.spendUsd);
    // A failed one keeps its file for a while: the person may send it again as it is.
    if (outcome.state !== 'failed') await this.deps.files.remove(record.id);
    if (outcome.state === 'ready') this.deps.written?.(record.topic);
  }

  /** From the lease to now; null for a lease from before this was measured. */
  private workedOn(record: DocumentUploadRecord): number | null {
    const since = Date.parse(record.lease?.since ?? '');
    return Number.isNaN(since) ? null : this.now().getTime() - since;
  }

  /**
   * A crash, or the Mac's own setup (KBC-117: no kb key). A setup failure waits without
   * spending an attempt; a crash is retried until the attempts run out.
   */
  async fail(
    owner: LeaseOwner,
    failure: {
      readonly detail: string;
      readonly configuration?: boolean;
      readonly spendUsd?: number;
    },
  ): Promise<void> {
    const record = this.held(owner);
    const attempts = record.attempts + (failure.configuration ? 0 : 1);
    const spend = failure.spendUsd ?? 0;
    if (spend > 0) this.deps.book?.(record, spend);
    // What a failed attempt spent counts against its inclusion's ceiling too (R3).
    const spentUsd = record.spentUsd + spend;
    if (attempts >= DOC_INGEST_MAX_ATTEMPTS) {
      await this.giveUp({ ...record, attempts, spentUsd }, failure.detail);
      return;
    }
    await this.deps.records.put({
      ...record,
      attempts,
      spentUsd,
      state: 'received',
      detail: failure.detail,
      lease: null,
      updatedAt: this.now().toISOString(),
    });
  }

  /** A recording link's audio, downloaded on the Mac, goes to the library as the sender's. */
  async adopt(
    owner: LeaseOwner,
    audio: {
      readonly body: Readable;
      readonly bytes: number;
      readonly name: string;
    },
  ): Promise<string | null> {
    const record = this.held(owner);
    if (record.kind !== 'recording' || !this.deps.adoptAudio)
      throw new AppError('NOT_FOUND', 'No such audio for this job');
    try {
      const mediaId = await this.deps.adoptAudio(record, audio);
      const workMs = this.workedOn(record);
      await this.ended(record.id, { state: 'transcribing', mediaId, workMs });
      return mediaId;
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      // Refused for good (the sender's quota, level or rights): trying again changes nothing.
      const failure = { failure: 'not-allowed', detail: err.message } as const;
      await this.ended(record.id, { state: 'failed', ...failure });
      return null;
    }
  }

  /** What publishing a recording spent counts in its inclusion, as a page's does (R3). */
  async bookRecording(mediaId: string, usd: number): Promise<void> {
    const record = this.deps.records
      .all()
      .find((one) => one.mediaId === mediaId);
    if (!record) return;
    await this.deps.records.update(record.id, (one) => ({
      ...one,
      spentUsd: one.spentUsd + usd,
    }));
  }

  private async ended(
    id: string,
    end: Partial<DocumentUploadRecord>,
  ): Promise<void> {
    await this.deps.records.update(id, (current) => ({
      ...current,
      ...end,
      lease: null,
      updatedAt: this.now().toISOString(),
    }));
  }

  /** A list read on the Mac: it waits for the person to choose (KBC-186 R7). */
  async list(
    owner: LeaseOwner,
    request: DocIngestEntriesRequest,
  ): Promise<void> {
    const record = this.held(owner);
    if (record.kind !== 'list')
      throw new AppError('NOT_FOUND', 'No such list for this job');
    const none = request.entries.length === 0;
    await this.deps.records.put({
      ...record,
      state: none ? 'failed' : 'choosing',
      failure: none ? 'empty' : null,
      detail: none ? 'the list has no recordings' : null,
      entries: request.entries,
      lease: null,
      updatedAt: this.now().toISOString(),
    });
  }

  private async giveUp(
    record: DocumentUploadRecord,
    detail: string,
  ): Promise<void> {
    await this.deps.records.put({
      ...record,
      state: 'failed',
      failure: 'gave-up',
      detail,
      lease: null,
      updatedAt: this.now().toISOString(),
    });
  }
}

/** A decision the Mac could not carry out is still one: it is said as such. */
const decidedOf = (
  refused: DocumentUploadRecord['refused'],
): DocumentUploadRecord['refused'] => (refused?.accepted ? refused : null);

/** What a result leaves on the record: failed with why, or done on the Mac ("no mapa"). */
function endOf(
  outcome: DocIngestResultRequest['outcome'],
  { refused }: Pick<DocumentUploadRecord, 'refused'>,
): Pick<
  DocumentUploadRecord,
  'state' | 'failure' | 'detail' | 'document' | 'review' | 'refused'
> {
  if (outcome.state === 'failed')
    return {
      state: 'failed',
      failure: outcome.failure,
      detail: outcome.detail,
      document: null,
      review: false,
      refused: outcome.refused
        ? { ...outcome.refused, accepted: false }
        : decidedOf(refused),
    };
  if (outcome.state === 'moved')
    throw new AppError('VALIDATION_FAILED', 'Not an outcome of a document');
  const repeated = outcome.state === 'duplicate';
  return {
    state: 'mapped',
    failure: null,
    detail: repeated ? 'already in the collection' : null,
    document: outcome.document,
    review: outcome.state === 'ready' && outcome.review,
    refused: null,
  };
}

const jobPath = (id: string, what: string) =>
  `/api/v1/media-worker/jobs/${id}/${what}`;

function sourceOf(record: DocumentUploadRecord): DocIngestSource {
  if (record.refused?.accepted)
    return { kind: 'accept', document: record.refused.document };
  if (record.kind === 'file')
    return {
      kind: 'file',
      name: record.name,
      bytes: record.bytes ?? 0,
      sha256: record.sha256 ?? '',
      filePath: jobPath(record.id, 'document'),
    };
  if (record.kind === 'recording')
    return {
      kind: 'recording',
      url: record.url ?? '',
      audioPath: jobPath(record.id, 'recording-audio'),
    };
  if (record.kind === 'list')
    return {
      kind: 'list',
      url: record.url ?? '',
      entriesPath: jobPath(record.id, 'doc-entries'),
    };
  return { kind: 'url', url: record.url ?? '' };
}
