import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { CreateDocumentUploadRequest } from '@kb-chat/contracts';
import { MemoryDocumentUploadStore } from '../../adapters/json-document-upload-store.js';
import type {
  DocumentUploadFilesPort,
  DocumentUploadRecord,
} from '../../ports/document-uploads.js';
import { DocIngestQueue } from './doc-ingest-queue.js';
import {
  DOCUMENT_UPLOAD_ABANDON_MS,
  DOCUMENT_UPLOAD_KEEP_MS,
  DocumentUploadService,
  type DocumentUploadServiceDeps,
  type UploadActor,
} from './document-upload-service.js';
import { UploadRecords } from './upload-records.js';

const SHA = 'a'.repeat(64);
const GB = 1024 ** 3;

const actor = (
  name: string,
  fields: Partial<UploadActor> = {},
): UploadActor => ({
  principal: name,
  email: `${name}@example.com`,
  isMaster: false,
  canUpload: true,
  quotaBytes: null,
  displayName: name,
  canSee: () => true,
  levelsIn: () => ['qs', 'ci'],
  seesDocument: () => true,
  ...fields,
});

const file = (
  fields: Partial<Extract<CreateDocumentUploadRequest, { kind: 'file' }>> = {},
): CreateDocumentUploadRequest => ({
  kind: 'file',
  name: 'a.pdf',
  bytes: 10,
  sha256: SHA,
  ...fields,
});

async function world(
  options: {
    records?: DocumentUploadRecord[];
    deps?: Partial<DocumentUploadServiceDeps>;
    free?: number;
  } = {},
) {
  const clock = { now: new Date('2026-11-25T12:00:00.000Z') };
  const gone: string[] = [];
  const files: DocumentUploadFilesPort = {
    offset: () => Promise.resolve(0),
    append: () => Promise.resolve(0),
    sha256: () => Promise.resolve(SHA),
    freeBytes: () => Promise.resolve(options.free ?? 100 * GB),
    find: () => Promise.resolve({ path: '/x', size: 1 }),
    remove: (id) => {
      gone.push(id);
      return Promise.resolve();
    },
  };
  const store = new MemoryDocumentUploadStore();
  store.records = options.records ?? [];
  const records = await UploadRecords.open(store);
  const now = () => clock.now;
  const service = new DocumentUploadService({
    records,
    files,
    hasTopic: () => true,
    scopeOf: (topic) => [topic, `${topic}/sub`],
    scaleOf: () => [],
    findExisting: () => null,
    inCatalog: () => false,
    now,
    ...options.deps,
  });
  const queue = new DocIngestQueue({
    records,
    files,
    budgetUsd: () => 0.5,
    now,
  });
  return { service, records, queue, clock, gone };
}

const ana = actor('ana');
const beto = actor('beto');
const master = actor('dono', { isMaster: true });

async function send(
  service: DocumentUploadService,
  who: UploadActor,
  request: CreateDocumentUploadRequest & { readonly topic?: string },
) {
  const { topic = 'hermetismo', ...body } = request;
  const answer = await service.create(who, topic, body);
  if (answer.outcome !== 'created') throw new Error('expected a new upload');
  return answer.upload;
}

const itemsOf = async (service: DocumentUploadService, who: UploadActor) =>
  (await service.list(who)).items;

const link = (
  url: string,
  fields: object = {},
): CreateDocumentUploadRequest => ({
  kind: 'url',
  url,
  ...fields,
});

const BATCH = { id: '99999999-9999-4999-8999-999999999999', capUsd: 0.5 };

describe('a file announced and not sent (review A, B7 and B8)', () => {
  it("another person's abandoned announcement blocks nobody", async () => {
    const { service } = await world();
    const first = await send(service, ana, file());
    const second = await send(service, beto, file());
    expect(second.id).not.toBe(first.id);
    expect(second.uploadUrl).not.toBeNull();
  });

  it('only its sender is told where to send the bytes', async () => {
    const { service } = await world();
    await send(service, ana, file());
    expect((await itemsOf(service, master))[0]?.uploadUrl).toBeNull();
    expect((await itemsOf(service, ana))[0]?.uploadUrl).not.toBeNull();
  });

  it('sent again by its owner it goes on, at the level and the inclusion chosen now', async () => {
    const { service, records } = await world({
      deps: {
        scaleOf: () => [
          { id: 'qs', code: 'QS' },
          { id: 'ci', code: 'CI' },
        ],
      },
    });
    const first = await send(service, ana, file({ level: 'qs' }));
    const again = await send(service, ana, file({ level: 'ci', batch: BATCH }));
    expect(again.id).toBe(first.id);
    expect(records.get(first.id)).toMatchObject({ level: 'ci', batch: BATCH });
  });

  it('to another collection it is another upload', async () => {
    const { service } = await world();
    const first = await send(service, ana, file());
    const other = await send(service, ana, {
      ...file(),
      topic: 'hermetismo/sub',
    });
    expect(other.id).not.toBe(first.id);
  });
});

describe('what an item waits for (review A, B3 and I2)', () => {
  it("what the Mac holds for one item is not told as the inclusion's ceiling reached", async () => {
    const { service, queue } = await world();
    for (const n of [1, 2, 3])
      await send(
        service,
        ana,
        link(`https://a.example/${n}`, { batch: BATCH }),
      );
    expect(queue.lease('mac')?.budgetUsd).toBe(0.5);
    const held = (await itemsOf(service, ana)).map((one) => one.heldBy);
    expect(held).toEqual([null, null, null]);
  });

  it('a month with next to nothing left is said', async () => {
    const { service } = await world({ deps: { monthLeftUsd: () => 0.0001 } });
    await send(service, ana, link('https://a.example/1'));
    expect((await itemsOf(service, ana))[0]?.heldBy).toBe('month-cap');
  });

  it('an item taken off the list still counts in its inclusion, and is not offered again', async () => {
    const { service, records } = await world();
    const sent = await send(
      service,
      ana,
      link('https://a.example/1', { batch: BATCH }),
    );
    const other = await send(
      service,
      ana,
      link('https://a.example/2', { batch: BATCH }),
    );
    await records.update(sent.id, (one) => ({
      ...one,
      state: 'mapped',
      spentUsd: 0.4,
    }));
    await service.remove(ana, sent.id);
    const listed = await itemsOf(service, ana);
    expect(listed.map((one) => one.id)).toEqual([other.id]);
    expect(listed[0]?.batch?.spentUsd).toBeCloseTo(0.4);
    // What it became is in the collection: the same link is not judged twice.
    const again = await service.create(
      ana,
      'hermetismo',
      link('https://a.example/1'),
    );
    expect(again.outcome).toBe('duplicate');
  });
});

describe('the same thing under another name', () => {
  it('the same page with a campaign mark or a fragment is one link', async () => {
    const { service } = await world();
    await send(service, ana, link('https://a.example/x?id=1'));
    const again = await service.create(
      ana,
      'hermetismo',
      link('https://a.example/x?utm_source=z&id=1#parte'),
    );
    expect(again.outcome).toBe('duplicate');
    await send(service, ana, link('https://a.example/x?id=2'));
  });

  it.each(['failed', null] as const)(
    'a recording that %s does not block its link',
    async (progress) => {
      const { service, records } = await world({
        deps: {
          mediaProgressOf: () => progress && { state: progress, step: null },
        },
      });
      const sent = await send(service, ana, link('https://youtu.be/abc'));
      await records.update(sent.id, (one) => ({
        ...one,
        state: 'transcribing',
        mediaId: '11111111-1111-4111-8111-111111111111',
      }));
      const again = await send(service, ana, link('https://youtu.be/abc'));
      expect(again.id).not.toBe(sent.id);
    },
  );
});

describe('room for files (review A, I7)', () => {
  it("a person's waiting files are bounded; a master's, by the disk", async () => {
    const { service } = await world();
    const big = (n: number) =>
      file({ bytes: 300 * 1024 ** 2, sha256: String(n).padStart(64, '0') });
    for (let n = 0; n < 17; n += 1) await send(service, ana, big(n));
    await expect(service.create(ana, 'hermetismo', big(17))).rejects.toThrow(
      expect.objectContaining({ code: 'MEDIA_QUOTA_EXCEEDED' }),
    );
    await send(service, master, big(18));
  });

  it('the disk keeps its reserve, for anyone', async () => {
    const { service } = await world({ free: 5 * GB });
    await expect(service.create(master, 'hermetismo', file())).rejects.toThrow(
      expect.objectContaining({ code: 'STORAGE_FULL' }),
    );
  });
});

describe('what is old leaves (review A, I12)', () => {
  it('a week without bytes is given up; three months after it ended a record goes', async () => {
    const { service, records, clock, gone } = await world();
    const stopped = await send(service, ana, file());
    const done = await send(service, ana, link('https://a.example/1'));
    await records.update(done.id, (one) => ({ ...one, state: 'mapped' }));

    clock.now = new Date(clock.now.getTime() + DOCUMENT_UPLOAD_ABANDON_MS + 1);
    await service.sweep();
    expect(records.get(stopped.id)).toMatchObject({
      state: 'failed',
      failure: 'upload-abandoned',
    });
    expect(gone).toContain(stopped.id);
    expect(records.get(done.id)).toBeDefined();

    clock.now = new Date(clock.now.getTime() + DOCUMENT_UPLOAD_KEEP_MS + 1);
    await service.sweep();
    expect(records.all()).toEqual([]);
  });

  it('an item whose lease expired can be taken out; one the Mac has cannot', async () => {
    const { service, queue, clock } = await world();
    const sent = await send(service, ana, link('https://a.example/1'));
    queue.lease('mac');
    await expect(service.remove(ana, sent.id)).rejects.toThrow(
      expect.objectContaining({ code: 'MEDIA_CONFLICT' }),
    );
    clock.now = new Date(clock.now.getTime() + 60 * 60 * 1000);
    await service.remove(ana, sent.id);
    expect(await itemsOf(service, ana)).toEqual([]);
  });
});

describe('the Mac, its line and how far each item is', () => {
  const MAC = {
    state: 'on',
    lastSeenAt: '2026-11-25T12:00:00.000Z',
    doing: null,
  } as const;

  it('says the place and the time of each, counting everyone’s without naming them', async () => {
    const { service, queue, clock } = await world({ deps: { mac: () => MAC } });
    const at = async (who: UploadActor, n: number) => {
      clock.now = new Date(clock.now.getTime() + 1_000);
      await send(service, who, link(`https://a.example/${n}`));
    };
    await at(ana, 1);
    await at(beto, 2);
    await at(ana, 3);
    expect(queue.lease('mac')?.source).toMatchObject({
      url: 'https://a.example/1',
    });
    clock.now = new Date(clock.now.getTime() + 10_000);

    const { items, work } = await service.list(ana);
    expect(work).toEqual({ mac: MAC, busy: true, waiting: 2 });
    expect(JSON.stringify(items)).not.toContain('example/2');
    const [third, first] = items;
    // A page takes about 40 s here: 30 s left of the first, then Beto's, then hers.
    expect(first?.progress).toMatchObject({
      startedAt: expect.any(String),
      position: null,
      takesSeconds: 30,
    });
    expect(third?.progress).toEqual({
      startedAt: null,
      stalledSince: null,
      position: 2,
      startsInSeconds: 70,
      takesSeconds: 40,
      media: null,
    });
  });

  it('with the Mac off the place is known and the time is not', async () => {
    const off = { state: 'off', lastSeenAt: null, doing: null } as const;
    const { service } = await world({ deps: { mac: () => off } });
    await send(service, ana, link('https://a.example/1'));
    const { items, work } = await service.list(ana);
    expect(work?.mac.state).toBe('off');
    expect(items[0]?.progress).toMatchObject({
      position: 1,
      startsInSeconds: null,
      takesSeconds: 40,
    });
  });

  it('with none paired, that is what is said', async () => {
    const { service } = await world();
    const { work } = await service.list(ana);
    expect(work?.mac).toEqual({ state: 'none', lastSeenAt: null, doing: null });
  });

  it('an item behind a ceiling has no place in the line', async () => {
    const { service } = await world({ deps: { monthLeftUsd: () => 0 } });
    await send(service, ana, link('https://a.example/1'));
    const { items, work } = await service.list(ana);
    expect(items[0]?.heldBy).toBe('month-cap');
    expect(items[0]?.progress.position).toBeNull();
    expect(work?.waiting).toBe(0);
  });

  it('one the Mac dropped waits again, instead of "convertendo" for ever', async () => {
    const { service, queue, clock } = await world();
    await send(service, ana, link('https://a.example/1'));
    queue.lease('mac');
    clock.now = new Date(clock.now.getTime() + 60 * 60 * 1000);
    const { items, work } = await service.list(ana);
    expect(items[0]?.state).toBe('received');
    expect(items[0]?.progress).toMatchObject({ startedAt: null, position: 1 });
    expect(work?.busy).toBe(false);
  });

  it('a recording in the library says its step and how far', async () => {
    const step = { step: 'transcribing', percent: 40 } as const;
    const { service, records } = await world({
      deps: { mediaProgressOf: () => ({ state: 'transcribing', step }) },
    });
    const sent = await send(service, ana, link('https://youtu.be/abc'));
    await records.update(sent.id, (one) => ({
      ...one,
      state: 'transcribing',
      mediaId: '11111111-1111-4111-8111-111111111111',
    }));
    const [item] = await itemsOf(service, ana);
    expect(item?.state).toBe('transcribing');
    expect(item?.progress.media).toEqual(step);
  });

  it('what is ready leaves the list together, of one collection, and nothing else', async () => {
    const { service, records } = await world({
      deps: { inCatalog: () => true },
    });
    const done = async (url: string, topic = 'hermetismo') => {
      const sent = await send(service, ana, { ...link(url), topic });
      await records.update(sent.id, (one) => ({
        ...one,
        state: 'mapped',
        document: { id: 'raw/a.md', title: 'A' },
      }));
      return sent.id;
    };
    const gone = await done('https://a.example/1');
    const elsewhere = await done('https://a.example/2', 'hermetismo/sub');
    const waiting = await send(service, ana, link('https://a.example/3'));
    const ids = [gone, waiting.id];
    expect(await service.clearReady(beto, ids)).toBe(0);
    // A master sees everyone's, and clears only their own: Ana must see hers ready.
    expect(await service.clearReady(master, ids)).toBe(0);
    expect(await service.clearReady(ana, ids)).toBe(1);
    const left = (await itemsOf(service, ana)).map((one) => one.id);
    expect(left.sort()).toEqual([elsewhere, waiting.id].sort());
    expect(records.get(gone)?.dismissed).toBe(true);
  });
});

describe('the second review (review B)', () => {
  it('an item taken off the list after an attempt that spent is cancelled (B1)', async () => {
    const { service, queue, records } = await world();
    const sent = await send(service, ana, link('https://a.example/1'));
    const job = queue.lease('mac');
    await queue.fail(
      { jobId: sent.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
      { detail: 'kb classify: 502', spendUsd: 0.01 },
    );
    expect(queue.leasableJobs()).toBe(1);
    await service.remove(ana, sent.id);
    expect(queue.leasableJobs()).toBe(0);
    expect(queue.lease('mac')).toBeNull();
    // Its spend is kept, and the same link is another upload.
    expect(records.get(sent.id)?.spentUsd).toBeCloseTo(0.01);
    const again = await send(service, ana, link('https://a.example/1'));
    expect(again.id).not.toBe(sent.id);
  });

  it('what several announce at once adds up: the quota and the disk hold (I8)', async () => {
    const big = (n: number) =>
      file({ bytes: 300 * 1024 ** 2, sha256: String(n).padStart(64, '0') });
    const accepted = async (who: UploadActor, free: number, many: number) => {
      const { service } = await world({ free });
      const answers = await Promise.allSettled(
        Array.from({ length: many }, (_, n) =>
          service.create(who, 'hermetismo', big(n)),
        ),
      );
      return answers.filter(({ status }) => status === 'fulfilled').length;
    };
    expect(await accepted(ana, 100 * GB, 40)).toBe(17);
    // 6 GB free, 5 of reserve: three of 300 MB, whoever asks.
    expect(await accepted(master, 6 * GB, 40)).toBe(3);
  });

  it('a recording that failed, or left the library, can go again (QA BUG-11)', async () => {
    for (const progress of [{ state: 'failed', step: null }, null] as const) {
      const { service, records, queue } = await world({
        deps: { mediaProgressOf: () => progress },
      });
      const sent = await send(service, ana, link('https://youtu.be/abc'));
      await records.update(sent.id, (one) => ({
        ...one,
        state: 'transcribing',
        mediaId: '11111111-1111-4111-8111-111111111111',
      }));
      const [seen] = await service.list(ana).then(({ items }) => items);
      expect(seen).toMatchObject({ state: 'failed', retriable: true });
      expect((await service.retry(ana, sent.id)).state).toBe('received');
      expect(queue.leasableJobs()).toBe(1);
    }
  });

  it('a recording in the library is remembered, whatever the days: it is not sent twice (I4)', async () => {
    const { service, records, clock } = await world({
      deps: { mediaProgressOf: () => ({ state: 'ready', step: null }) },
    });
    const sent = await send(service, ana, link('https://youtu.be/abc'));
    await records.update(sent.id, (one) => ({
      ...one,
      state: 'transcribing',
      mediaId: '11111111-1111-4111-8111-111111111111',
    }));
    await service.remove(ana, sent.id);
    clock.now = new Date(clock.now.getTime() + DOCUMENT_UPLOAD_KEEP_MS * 2);
    await service.sweep();
    const again = await service.create(
      ana,
      'hermetismo',
      link('https://m.youtube.com/watch?v=abc'),
    );
    expect(records.get(sent.id)).toBeDefined();
    expect(again.outcome).toBe('created');
    const same = await service.create(
      ana,
      'hermetismo',
      link('https://youtu.be/abc'),
    );
    expect(same.outcome).toBe('duplicate');
  });

  it('what has not ended is never cut from the list (I15)', async () => {
    const old = { createdAt: '2026-01-01T00:00:00.000Z' };
    const { service, records } = await world();
    const waiting = await send(service, ana, link('https://a.example/espera'));
    await records.update(waiting.id, (one) => ({ ...one, ...old }));
    const template = records.get(waiting.id);
    if (!template) throw new Error('no record');
    await records.put(
      ...Array.from({ length: 1_200 }, (_, n) => ({
        ...template,
        id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
        state: 'mapped' as const,
        createdAt: '2026-11-25T12:00:00.000Z',
      })),
    );
    const { items } = await service.list(ana);
    expect(items.some((one) => one.id === waiting.id)).toBe(true);
  });

  it('what publishing a recording spent is its inclusion’s, and the estimate’s (I7)', async () => {
    const { service, records, queue } = await world({
      deps: { mediaProgressOf: () => ({ state: 'ready', step: null }) },
    });
    for (let n = 0; n < 6; n += 1) {
      const sent = await send(
        service,
        ana,
        link(`https://youtu.be/v${n}`, { batch: BATCH }),
      );
      const mediaId = `11111111-1111-4111-8111-11111111111${n}`;
      await records.update(sent.id, (one) => ({
        ...one,
        state: 'transcribing',
        mediaId,
      }));
      await queue.bookRecording(mediaId, 0.1);
    }
    const waits = await send(
      service,
      ana,
      link('https://a.example/1', { batch: BATCH }),
    );
    expect(waits.heldBy).toBe('batch-cap');
    expect(service.costs().recording).toMatchObject({ samples: 6, usd: 0.1 });
  });

  it('an inclusion that reached the old maximum can be raised (I9)', async () => {
    const { service } = await world();
    const sent = await send(
      service,
      ana,
      link('https://a.example/1', { batch: { ...BATCH, capUsd: 5 } }),
    );
    const raised = await service.changeBatch(ana, BATCH.id, 20);
    expect(raised.capUsd).toBe(20);
    expect(sent.batch?.capUsd).toBe(5);
  });
});

describe('the third review (review C)', () => {
  it('cancelled after its lease ran out, a Mac that wakes later brings nothing in (I12)', async () => {
    const { service, queue, records, clock } = await world();
    const sent = await send(service, ana, link('https://a.example/1'));
    await records.update(sent.id, (one) => ({ ...one, spentUsd: 0.01 }));
    const job = queue.lease('mac');
    clock.now = new Date(clock.now.getTime() + 11 * 60_000);
    await service.remove(ana, sent.id);
    const late = queue.complete(
      { jobId: sent.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
      {
        worker: 'mac',
        leaseId: job?.leaseId ?? '',
        outcome: {
          state: 'ready',
          document: { id: 'raw/a.md', title: 'A' },
          review: false,
        },
        spendUsd: 0.02,
      },
    );
    await expect(late).rejects.toMatchObject({ code: 'MEDIA_CONFLICT' });
    expect(records.get(sent.id)).toMatchObject({
      state: expect.not.stringMatching('mapped'),
      spentUsd: 0.01,
    });
  });

  it('choosing thousands from a list answers quickly, and its entries come apart (I6)', async () => {
    const { service, records } = await world();
    const channel = await send(
      service,
      ana,
      link('https://www.youtube.com/@canal'),
    );
    const entries = Array.from({ length: 3_000 }, (_, n) => ({
      url: `https://www.youtube.com/watch?v=${String(n).padStart(11, '0')}`,
      title: `Aula ${n}`,
      durationS: 60,
    }));
    await records.update(channel.id, (one) => ({
      ...one,
      state: 'choosing',
      entries,
    }));
    const [listed] = await itemsOf(service, ana);
    expect(listed).toMatchObject({ entryCount: 3_000, mine: true });
    expect(JSON.stringify(listed).length).toBeLessThan(2_000);
    expect(service.entriesOf(ana, channel.id).entries).toHaveLength(3_000);
    expect(() => service.entriesOf(beto, channel.id)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    const before = performance.now();
    const chosen = await service.choose(ana, channel.id, {
      urls: entries.map((one) => one.url),
    });
    expect(performance.now() - before).toBeLessThan(1_000);
    expect(chosen).toEqual({ created: 3_000, already: 0 });
  });

  it('a recording whose publication failed goes again from the queue, not from its link (I5)', async () => {
    const { service, records } = await world({
      deps: {
        mediaProgressOf: () => ({
          state: 'transcribing',
          step: { step: 'attention', percent: null },
        }),
      },
    });
    const sent = await send(service, ana, link('https://youtu.be/abc'));
    await records.update(sent.id, (one) => ({
      ...one,
      state: 'transcribing',
      mediaId: '11111111-1111-4111-8111-111111111111',
    }));
    const [seen] = await itemsOf(service, ana);
    expect(seen).toMatchObject({ state: 'transcribing', retriable: false });
    await expect(service.retry(ana, sent.id)).rejects.toMatchObject({
      code: 'MEDIA_CONFLICT',
    });
  });

  it("what kb's account has left is the masters' to know (KBC-009 BR-3)", async () => {
    const { service } = await world({
      deps: {
        mac: () => ({
          state: 'on',
          lastSeenAt: null,
          doing: null,
          lowBalanceUsd: 0.4,
        }),
      },
    });
    expect((await service.list(master)).work?.mac.lowBalanceUsd).toBe(0.4);
    expect((await service.list(ana)).work?.mac).not.toHaveProperty(
      'lowBalanceUsd',
    );
  });

  it('nobody knows when the next starts while the Mac is at something else (I8)', async () => {
    const { service } = await world({
      deps: {
        mac: () => ({ state: 'on', lastSeenAt: null, doing: 'recording' }),
      },
    });
    await send(service, ana, link('https://a.example/1'));
    const { items, work } = await service.list(ana);
    expect(work?.mac.doing).toBe('recording');
    expect(items[0]?.progress).toMatchObject({
      position: 1,
      startsInSeconds: null,
    });
  });
});

describe('what kb refused, decided by a person (KBC-009)', () => {
  const refused = {
    document: 'raw/_quarantine/articles/rasa.md',
    reason: 'thin',
    excerpt: '# Entrar no site',
  };

  async function refusedPage(
    url = 'https://a.example/1',
    deps: Partial<DocumentUploadServiceDeps> = {},
  ) {
    const made = await world({ deps });
    const sent = await send(made.service, ana, link(url));
    const job = made.queue.lease('mac');
    await made.queue.complete(
      { jobId: sent.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
      {
        worker: 'mac',
        leaseId: job?.leaseId ?? '',
        outcome: {
          state: 'failed',
          failure: 'not-accepted',
          detail: 'kb triage: quarantined',
          refused,
        },
        spendUsd: 0.001,
      },
    );
    return { ...made, sent };
  }

  it('says why and how it begins to who sent it, and only masters may accept', async () => {
    const { service, sent } = await refusedPage();
    const [hers] = await itemsOf(service, ana);
    expect(hers).toMatchObject({
      state: 'failed',
      refused: { why: 'thin', excerpt: '# Entrar no site', acceptable: false },
    });
    const [masters] = await itemsOf(service, master);
    expect(masters?.refused?.acceptable).toBe(true);
    expect(await itemsOf(service, beto)).toEqual([]);
    await expect(service.accept(ana, sent.id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(service.accept(beto, sent.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('accepted, the Mac is asked to take it out of the quarantine, and it ends ready', async () => {
    const { service, queue, records, sent } = await refusedPage();
    const view = await service.accept(master, sent.id);
    expect(view).toMatchObject({ state: 'received', refused: null });
    await expect(service.accept(master, sent.id)).rejects.toMatchObject({
      code: 'MEDIA_CONFLICT',
    });
    const job = queue.lease('mac');
    expect(job?.source).toEqual({ kind: 'accept', document: refused.document });
    await queue.complete(
      { jobId: sent.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
      {
        worker: 'mac',
        leaseId: job?.leaseId ?? '',
        outcome: {
          state: 'ready',
          document: { id: 'raw/articles/rasa.md', title: 'Rasa' },
          review: false,
        },
        spendUsd: 0,
      },
    );
    expect(records.get(sent.id)).toMatchObject({
      state: 'mapped',
      refused: null,
      spentUsd: 0.001,
    });
  });

  it('accepted and not done by the Mac, it says so, and may be decided again', async () => {
    const { service, queue, records, sent } = await refusedPage();
    await service.accept(master, sent.id);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const job = queue.lease('mac');
      await queue.fail(
        { jobId: sent.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
        { detail: 'kb review: no' },
      );
    }
    const [view] = await itemsOf(service, master);
    expect(view).toMatchObject({
      state: 'failed',
      failure: 'gave-up',
      detail: 'kb review: no',
      refused: { accepted: true, acceptable: true },
    });
    const again = await service.accept(master, sent.id);
    expect(again).toMatchObject({ state: 'received', refused: null });
    expect(records.get(sent.id)?.attempts).toBe(0);
    // Refused at once by the Mac (decided elsewhere): it is still a decision not done.
    const job = queue.lease('mac');
    await queue.complete(
      { jobId: sent.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
      {
        worker: 'mac',
        leaseId: job?.leaseId ?? '',
        outcome: {
          state: 'failed',
          failure: 'conversion-failed',
          detail: 'not in the quarantine any more',
        },
        spendUsd: 0,
      },
    );
    const [ended] = await itemsOf(service, master);
    expect(ended).toMatchObject({
      state: 'failed',
      failure: 'conversion-failed',
      refused: { accepted: true },
    });
  });

  it('the same link refused for two people is accepted once', async () => {
    const { service, queue, sent } = await refusedPage();
    const other = await send(service, master, link('https://a.example/1/'));
    const job = queue.lease('mac');
    await queue.complete(
      { jobId: other.id, worker: 'mac', leaseId: job?.leaseId ?? '' },
      {
        worker: 'mac',
        leaseId: job?.leaseId ?? '',
        outcome: {
          state: 'failed',
          failure: 'not-accepted',
          detail: '',
          refused: { ...refused, document: 'raw/_quarantine/rasa-2.md' },
        },
        spendUsd: 0,
      },
    );
    await service.accept(master, sent.id);
    await expect(service.accept(master, other.id)).rejects.toMatchObject({
      code: 'DOCUMENT_DUPLICATE',
    });
  });

  it('its own document, out of the quarantine and failed after, is not a repeat (T-1)', async () => {
    const found = {
      topic: 'hermetismo',
      document: { id: 'raw/articles/rasa.md', title: 'Rasa' },
    };
    const there = { own: false };
    const { service, sent, records } = await refusedPage(undefined, {
      findExisting: () => (there.own ? found : null),
    });
    await records.update(sent.id, (one) => ({
      ...one,
      refused: one.refused && { ...one.refused, accepted: true },
    }));
    there.own = true;
    expect(await service.accept(master, sent.id)).toMatchObject({
      state: 'received',
    });
  });

  it('how it begins is not read by who may no longer see its level', async () => {
    const { service, records, sent } = await refusedPage();
    await records.update(sent.id, (one) => ({ ...one, level: 'alto' }));
    const lowered = { ...ana, levelsIn: () => ['baixo'] };
    const [hers] = await itemsOf(service, lowered);
    expect(hers?.refused).toMatchObject({ why: 'thin', excerpt: null });
    const same = { ...ana, levelsIn: () => ['baixo', 'alto'] };
    const [before] = await itemsOf(service, same);
    expect(before?.refused?.excerpt).toBe('# Entrar no site');
  });

  it('read again, what was refused is forgotten; a video page goes as a recording', async () => {
    const page = await refusedPage();
    await page.service.accept(master, page.sent.id);
    await page.records.update(page.sent.id, (one) => ({
      ...one,
      state: 'failed',
      failure: 'gave-up',
    }));
    await page.service.retry(ana, page.sent.id);
    expect(page.records.get(page.sent.id)?.refused).toBeNull();
    expect(page.queue.lease('mac')?.source).toMatchObject({ kind: 'url' });
    const url = 'https://www.facebook.com/pessoa/videos/1849272622730358/';
    const video = await world();
    const sent = await send(video.service, ana, link(url, { as: 'page' }));
    await video.records.update(sent.id, (one) => ({
      ...one,
      state: 'failed',
      failure: 'not-accepted',
    }));
    await video.service.retry(ana, sent.id);
    expect(video.queue.lease('mac')?.source).toMatchObject({
      kind: 'recording',
      url,
    });
  });
});

describe('a Mac that went silent in the middle of an item (KBC-184)', () => {
  const MINUTE = 60_000;

  async function silentFor(minutes: number) {
    const made = await world({
      deps: {
        mac: () => ({ state: 'on', lastSeenAt: null, doing: null }),
      },
    });
    const sent = await send(made.service, ana, link('https://a.example/1'));
    const job = made.queue.lease('mac');
    const next = await send(made.service, ana, link('https://a.example/2'));
    made.clock.now = new Date(made.clock.now.getTime() + minutes * MINUTE);
    const owner = {
      jobId: sent.id,
      worker: 'mac',
      leaseId: job?.leaseId ?? '',
    };
    return { ...made, sent, next, owner };
  }

  it('a minute of silence is nothing; past two it is said, since its last word', async () => {
    const quiet = await silentFor(1);
    const [working] = await itemsOf(quiet.service, ana);
    expect(working?.progress).toMatchObject({
      startedAt: expect.any(String),
      stalledSince: null,
    });
    const { service, clock, sent } = await silentFor(4);
    const { items, work } = await service.list(ana);
    const stalled = items.find((one) => one.id === sent.id);
    expect(stalled).toMatchObject({
      state: 'converting',
      progress: {
        startedAt: null,
        stalledSince: new Date(clock.now.getTime() - 4 * MINUTE).toISOString(),
      },
    });
    // The Mac is at nothing, and what waits is not behind what nobody does.
    expect(work?.busy).toBe(false);
    expect(items.find((one) => one.id !== sent.id)?.progress).toMatchObject({
      position: 1,
      startsInSeconds: 0,
    });
  });

  it('a word from the Mac, and it is at work again', async () => {
    const { service, queue, owner, sent } = await silentFor(4);
    queue.heartbeat(owner);
    const items = await itemsOf(service, ana);
    expect(
      items.find((one) => one.id === sent.id)?.progress.stalledSince,
    ).toBeNull();
    await expect(service.resumeStalled(ana, sent.id)).rejects.toMatchObject({
      code: 'MEDIA_CONFLICT',
    });
  });

  it('resumed by a person, any Mac takes it at once, and the old one finds it gone', async () => {
    const { service, queue, owner, sent, records } = await silentFor(4);
    expect(queue.lease('another')?.id).not.toBe(sent.id);
    await expect(service.resumeStalled(beto, sent.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await service.resumeStalled(ana, sent.id)).state).toBe('received');
    expect(queue.lease('another')?.id).toBe(sent.id);
    expect(() => queue.heartbeat(owner)).toThrow(
      expect.objectContaining({ code: 'MEDIA_CONFLICT' }),
    );
    // A person's press spends none of its attempts.
    expect(records.get(sent.id)?.attempts).toBe(0);
  });

  it('started again, the same Mac takes it back by itself, before the rest of the line', async () => {
    const { queue, sent, records } = await silentFor(4);
    expect(queue.isHeldBy('mac')).toBe(false);
    expect(queue.leasableJobs()).toBe(2);
    expect(queue.lease('mac')?.id).toBe(sent.id);
    expect(records.get(sent.id)?.attempts).toBe(1);
  });

  it('another Mac takes nothing from one that may only be away', async () => {
    const { queue, sent, next } = await silentFor(4);
    expect(queue.lease('another')?.id).toBe(next.id);
    expect(queue.lease('another')).toBeNull();
    expect(sent.id).not.toBe(next.id);
  });
});

describe('an upload whose last answer was lost (KBC-193)', () => {
  it('a HEAD after every byte arrived answers a whole file, so the client finishes', async () => {
    const { service, records } = await world();
    const sent = await send(service, ana, file({ bytes: 10 }));
    for (const state of [
      'received',
      'converting',
      'mapped',
      'failed',
    ] as const) {
      await records.update(sent.id, (one) => ({ ...one, state }));
      await expect(service.uploadStatus(ana, sent.id)).resolves.toEqual({
        offset: 10,
        length: 10,
      });
    }
  });

  it('one given up after a week says it expired, as a recording does', async () => {
    const { service, records } = await world();
    const sent = await send(service, ana, file({ bytes: 10 }));
    await records.update(sent.id, (one) => ({
      ...one,
      state: 'failed',
      failure: 'upload-abandoned',
    }));
    await expect(service.uploadStatus(ana, sent.id)).rejects.toMatchObject({
      code: 'MEDIA_UPLOAD_EXPIRED',
    });
  });

  it('while receiving, still answers how much arrived', async () => {
    const { service } = await world({
      deps: {
        files: {
          offset: () => Promise.resolve(4),
          append: () => Promise.resolve(0),
          sha256: () => Promise.resolve(SHA),
          freeBytes: () => Promise.resolve(100 * GB),
          find: () => Promise.resolve({ path: '/x', size: 1 }),
          remove: () => Promise.resolve(),
        },
      },
    });
    const sent = await send(service, ana, file({ bytes: 10 }));
    await expect(service.uploadStatus(ana, sent.id)).resolves.toEqual({
      offset: 4,
      length: 10,
    });
  });

  it('says busy while a part is still being received, and the client asks again', async () => {
    let arrive: (offset: number) => void = () => undefined;
    const { service } = await world({
      deps: {
        files: {
          offset: () => Promise.resolve(0),
          append: () => new Promise<number>((resolve) => (arrive = resolve)),
          sha256: () => Promise.resolve(SHA),
          freeBytes: () => Promise.resolve(100 * GB),
          find: () => Promise.resolve({ path: '/x', size: 1 }),
          remove: () => Promise.resolve(),
        },
      },
    });
    const sent = await send(service, ana, file({ bytes: 10 }));
    const part = service.receivePart(ana, sent.id, {
      body: Readable.from([]),
      offset: 0,
    });
    await new Promise((resolve) => setImmediate(resolve));
    await expect(service.uploadStatus(ana, sent.id)).rejects.toMatchObject({
      code: 'MEDIA_CONFLICT',
    });
    arrive(10);
    await expect(part).resolves.toBe(10);
    await expect(service.uploadStatus(ana, sent.id)).resolves.toEqual({
      offset: 10,
      length: 10,
    });
  });

  it("is still nobody else's to ask, and a link has nothing to send", async () => {
    const { service } = await world();
    const sent = await send(service, ana, file());
    await expect(service.uploadStatus(beto, sent.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const sentLink = await send(service, ana, link('https://a.example/2'));
    await expect(service.uploadStatus(ana, sentLink.id)).rejects.toMatchObject({
      code: 'MEDIA_CONFLICT',
    });
  });
});
