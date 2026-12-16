import { InjectionToken } from '@angular/core';
import type {
  StudyGrade,
  StudyOfflineAnswer,
  StudyReview,
} from '@kb-chat/contracts';

/** A grade given with no network, kept on the device until the server takes it (KBC-208 D2). */
export interface PendingAnswer extends StudyOfflineAnswer {
  /** Whose answer it is: only this person's session sends it (AC-9). */
  readonly person: string;
  readonly topic: string;
}

/**
 * What the phone keeps for review with no network: today's queue per collection and the
 * answers waiting for the network, both under the signed-in person (BR-5).
 */
export interface OfflineReviewStore {
  saveQueue(person: string, topic: string, review: StudyReview): Promise<void>;
  queue(person: string, topic: string): Promise<StudyReview | null>;
  add(answer: PendingAnswer): Promise<void>;
  /** The person's answers waiting, oldest first; of one collection when given. */
  pending(person: string, topic?: string): Promise<PendingAnswer[]>;
  remove(ids: readonly string[]): Promise<void>;
  /** Everything of the person on this device (sign-out). */
  clear(person: string): Promise<void>;
}

export const newAnswer = (
  who: { readonly person: string; readonly topic: string },
  card: number,
  grade: StudyGrade,
): PendingAnswer => ({
  ...who,
  id: crypto.randomUUID(),
  card,
  grade,
  at: new Date().toISOString(),
});

const DB = 'kbchat-study';
const QUEUES = 'queues';
const PENDING = 'pending';

/** IndexedDB `kbchat-study` (version 1): `queues` by [person, topic], `pending` by id. */
export class IndexedDbReviewStore implements OfflineReviewStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly idb: IDBFactory) {}

  async saveQueue(person: string, topic: string, review: StudyReview) {
    await this.write(QUEUES, (store) => store.put({ person, topic, review }));
  }

  async queue(person: string, topic: string): Promise<StudyReview | null> {
    const row = await this.read<{ review: StudyReview } | undefined>(
      QUEUES,
      (store) => store.get([person, topic]),
    );
    return row?.review ?? null;
  }

  async add(answer: PendingAnswer): Promise<void> {
    await this.write(PENDING, (store) => store.put(answer));
  }

  async pending(person: string, topic?: string): Promise<PendingAnswer[]> {
    const all = await this.read<PendingAnswer[]>(PENDING, (store) =>
      store.getAll(),
    );
    return all
      .filter((one) => one.person === person && (!topic || one.topic === topic))
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  async remove(ids: readonly string[]): Promise<void> {
    await this.write(PENDING, (store) => ids.forEach((id) => store.delete(id)));
  }

  async clear(person: string): Promise<void> {
    const mine = await this.pending(person);
    await this.remove(mine.map((one) => one.id));
    const queues = await this.read<{ person: string; topic: string }[]>(
      QUEUES,
      (store) => store.getAll(),
    );
    await this.write(QUEUES, (store) =>
      queues
        .filter((one) => one.person === person)
        .forEach((one) => store.delete([one.person, one.topic])),
    );
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const request = this.idb.open(DB, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(QUEUES, {
          keyPath: ['person', 'topic'],
        });
        request.result.createObjectStore(PENDING, { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.db;
  }

  private async read<T>(
    name: string,
    ask: (store: IDBObjectStore) => IDBRequest,
  ): Promise<T> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = ask(db.transaction(name, 'readonly').objectStore(name));
      request.onsuccess = () => resolve(request.result as T);
      request.onerror = () => reject(request.error);
    });
  }

  private async write(
    name: string,
    change: (store: IDBObjectStore) => unknown,
  ): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const done = db.transaction(name, 'readwrite');
      change(done.objectStore(name));
      done.oncomplete = () => resolve();
      done.onerror = () => reject(done.error);
    });
  }
}

/** In memory: tests, and a browser with no IndexedDB (nothing kept across reloads). */
export class MemoryReviewStore implements OfflineReviewStore {
  private readonly queues = new Map<string, StudyReview>();
  private readonly answers = new Map<string, PendingAnswer>();

  async saveQueue(person: string, topic: string, review: StudyReview) {
    this.queues.set(`${person}\n${topic}`, review);
  }

  async queue(person: string, topic: string) {
    return this.queues.get(`${person}\n${topic}`) ?? null;
  }

  async add(answer: PendingAnswer) {
    this.answers.set(answer.id, answer);
  }

  async pending(person: string, topic?: string) {
    return [...this.answers.values()]
      .filter((one) => one.person === person && (!topic || one.topic === topic))
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  async remove(ids: readonly string[]) {
    ids.forEach((id) => this.answers.delete(id));
  }

  async clear(person: string) {
    for (const [id, one] of this.answers)
      if (one.person === person) this.answers.delete(id);
    for (const key of this.queues.keys())
      if (key.startsWith(`${person}\n`)) this.queues.delete(key);
  }
}

export const OFFLINE_REVIEW_STORE = new InjectionToken<OfflineReviewStore>(
  'OFFLINE_REVIEW_STORE',
  {
    providedIn: 'root',
    factory: () =>
      typeof indexedDB === 'undefined'
        ? new MemoryReviewStore()
        : new IndexedDbReviewStore(indexedDB),
  },
);
