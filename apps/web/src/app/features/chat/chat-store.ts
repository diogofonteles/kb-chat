import { DOCUMENT } from '@angular/common';
import { httpResource } from '@angular/common/http';
import {
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  topicListSchema,
  type AnswerSource,
  type DocumentRef,
  type MediaHit,
  type PageSpan,
  type SearchConversation,
  type SearchKind,
  type SearchFilters,
  type SearchMode,
  type SearchResponse,
  type Topic,
  type TopicList,
} from '@kb-chat/contracts';
import { toUiErrorCode } from '@core/api/api-error.js';
import { SessionStore } from '@core/auth/session-store.js';
import { HistoryStore } from '@core/history/history-store.js';
import { UsageLog } from '@core/usage/usage-log.js';
import { LibraryRecents } from '@features/shell/library-recents.js';
import { KbApi, topicsUrl } from '@core/api/kb-api.js';
import { defaultTopicOf, withTopic } from '@core/topics/topic-tree.js';
import {
  Subject,
  catchError,
  groupBy,
  map,
  merge,
  mergeMap,
  of,
  scan,
  startWith,
  switchMap,
  tap,
  timer,
  type Observable,
} from 'rxjs';
import {
  NO_FILTERS,
  reduceChat,
  type Ask,
  type ChatEvent,
  type ChatMessage,
} from './chat-message.js';
import { readModePreference, writeModePreference } from './mode-preference.js';
import { mixReferences } from './references.js';
import { readKindsPreference, writeKindsPreference } from './search-kinds.js';
import {
  readTopicPreference,
  topicPreferenceKey,
  writeTopicPreference,
} from './topic-preference.js';

/** Chip clicks within this window become one search (QA-7). */
const REFINE_DEBOUNCE_MS = 250;

export interface OpenDocument {
  readonly topic: string;
  readonly id: string;
  readonly title: string;
  /** The message whose result opened the panel (filters by subject apply to it). */
  readonly messageId: number | null;
  /** Its question, highlighted in the text. */
  readonly question: string | null;
  /**
   * The text sources of the AI answer that opened it, in their [n] order (KBC-127 FR-1):
   * the panel steps between them with "Fonte ‹ ›". Absent for a search result.
   */
  readonly sources?: readonly CitedSource[];
  /** Near-identical copies of the result that opened it ("Cópias" in its right panel). */
  readonly copies?: readonly DocumentRef[];
  /** The cited page or slide of a paged text (KBC-199 FR-3): "p. 12" beside its title. */
  readonly pages?: PageSpan;
}

/** A text source of an AI answer, by its citation number, with its first cited page. */
export interface CitedSource extends DocumentRef {
  readonly n: number;
  readonly pages?: PageSpan;
}

/** A cited track open in the reading panel on its passage (KBC-099, T22). */
export interface OpenTrack {
  readonly source: AnswerSource;
  /** The time the citation wrote ("" for a plain [n] or the chip). */
  readonly at: string;
  /** The answer's cited sources, for "Fonte n de N" and ‹ › (KBC-150); absent for a search. */
  readonly sources?: readonly AnswerSource[];
  /** The answer's question. */
  readonly question?: string;
}

/** A spoken passage open in the reading panel (KBC-039 FR-6). */
export interface OpenPassage {
  readonly hit: MediaHit;
  /** The message whose results opened it. */
  readonly messageId: number | null;
}

/** localStorage access itself can throw (blocked site data); the app then runs without it. */
function safeStorage(view: Window | null): Storage | undefined {
  try {
    return view?.localStorage;
  } catch {
    return undefined;
  }
}

export interface AskOptions {
  readonly mode?: SearchMode;
  readonly filters?: SearchFilters;
  /** Where to search this time; the person's "Buscar em" choice stays as it is. */
  readonly kinds?: readonly SearchKind[];
  readonly origin?: Ask['origin'];
}

const newConversationId = (): string => crypto.randomUUID();

/**
 * A document's 1-based place in the list on screen, spoken passages included (KBC-039),
 * as `media_hit_opened` counts it; null when it is not in the list (a copy, a citation).
 */
function placeOf(response: SearchResponse | null, id: string): number | null {
  if (!response) return null;
  const index = mixReferences(response.items, response.media).findIndex(
    (one) => one.kind === 'text' && one.hit.id === id,
  );
  return index < 0 ? null : index + 1;
}

/** The copies the search listed with this result (none when it was not a result). */
function copiesOf(
  response: SearchResponse | null,
  id: string,
): { readonly copies?: readonly DocumentRef[] } {
  const copies = response?.items.find((hit) => hit.id === id)?.copies ?? [];
  return copies.length > 0 ? { copies } : {};
}

const countFilters = (filters: SearchFilters): number =>
  Object.values(filters).reduce((sum, values) => sum + values.length, 0);

/** The contract's limit for a title (the first question, as typed). */
const TITLE_MAX = 2000;

/** Which conversation is on screen and since when (kept across saves of the same one). */
interface ConversationMeta {
  readonly id: string;
  /** Set when its first question is saved; a restored one keeps its own. */
  readonly createdAt: string | null;
}

const freshConversation = (): ConversationMeta => ({
  id: newConversationId(),
  createdAt: null,
});

/**
 * The history entry for the messages on screen, from the first question on (KBC-029: it is in
 * the history as soon as it is sent; its result count comes when the search answers).
 */
function toConversation(
  meta: ConversationMeta,
  messages: readonly ChatMessage[],
): SearchConversation | null {
  const first = messages[0];
  if (!first) return null;
  const now = new Date().toISOString();
  return {
    kind: 'search',
    id: meta.id,
    topic: first.topic,
    title: first.question.slice(0, TITLE_MAX),
    createdAt: meta.createdAt ?? now,
    updatedAt: now,
    asks: messages.map(({ question, mode, filters, response }) => ({
      question,
      mode,
      filters,
      total: response?.total ?? null,
    })),
  };
}

/** What a conversation asked, in order: its id, collection, questions, modes and filters. */
function askedKey(conversation: SearchConversation): string {
  return JSON.stringify([
    conversation.id,
    conversation.topic,
    conversation.asks.map(({ question, mode, filters }) => [
      question,
      mode,
      filters,
    ]),
  ]);
}

/** Conversation state of the chat page (provided on the page, NG-16). */
@Injectable()
export class ChatStore {
  private readonly api = inject(KbApi);
  private readonly storage = safeStorage(inject(DOCUMENT).defaultView);
  private readonly session = inject(SessionStore);
  /** Where this person's collection in use is kept in this browser (KBC-157 BR-1). */
  private readonly topicKey = computed(() =>
    topicPreferenceKey(this.session.me()?.email),
  );
  private readonly history = inject(HistoryStore);
  private readonly usage = inject(UsageLog);
  /** "Documentos" in Sua biblioteca: the documents last opened (KBC-125). */
  private readonly recents = inject(LibraryRecents);
  private readonly asks = new Subject<Ask>();
  private readonly mores = new Subject<ChatMessage>();
  private readonly resets = new Subject<ChatEvent>();
  private nextId = 1;
  private nextRev = 1;
  private rememberedKey = '';
  /** What a conversation brought back from the history asked, until it asks something else. */
  private restoredKey = '';

  readonly topics = httpResource(topicsUrl, {
    parse: (body) => topicListSchema.parse(body),
  });
  // A resource in error throws on value(); hasValue() guards every read.
  private readonly topicData = computed(() =>
    this.topics.hasValue() ? this.topics.value() : null,
  );
  readonly topicList = computed(() => this.topicData()?.items ?? []);
  /** The list arrived or failed: only now a collection's absence means something. */
  readonly topicsKnown = computed(
    () => this.topics.hasValue() || this.topics.error() !== undefined,
  );
  /**
   * The chosen collection survives a reload of the list (a collection created, KBC-048) and
   * of the page (KBC-157 BR-2): the one in use, else the one this person last chose in this
   * browser, else the default; each only while it is in the list and opens.
   */
  readonly topicSlug = linkedSignal<TopicList | null, string | null>({
    source: this.topicData,
    computation: (list, previous) => {
      const opens = (slug: string | null | undefined): slug is string =>
        !!slug &&
        !!list?.items.some((topic) => topic.slug === slug && topic.canOpen);
      const kept = previous?.value;
      if (opens(kept)) return kept;
      const remembered = untracked(() =>
        readTopicPreference(this.storage, this.topicKey()),
      );
      return opens(remembered) ? remembered : defaultTopicOf(list);
    },
  });
  readonly topic = computed(
    () => this.topicList().find((t) => t.slug === this.topicSlug()) ?? null,
  );

  private readonly modeState = signal<SearchMode>(
    readModePreference(this.storage),
  );
  readonly mode = this.modeState.asReadonly();
  /** "Buscar em", remembered in this browser (KBC-039 BR-4). */
  private readonly kindsState = signal<readonly SearchKind[]>(
    readKindsPreference(this.storage),
  );
  readonly kinds = this.kindsState.asReadonly();

  readonly messages = toSignal(
    merge(
      this.resets,
      // Per message, a new run (retry, new filters) cancels the one in flight.
      this.asks.pipe(
        groupBy((ask) => ask.id),
        mergeMap((runs) => runs.pipe(switchMap((ask) => this.run(ask)))),
      ),
      this.mores.pipe(mergeMap((message) => this.runMore(message))),
    ).pipe(
      scan(reduceChat, [] as readonly ChatMessage[]),
      tap((messages) => this.remember(messages)),
    ),
    { initialValue: [] as readonly ChatMessage[] },
  );

  /** A search of the conversation on screen is running ("pesquisando…" in the history, KBC-029). */
  readonly searching = computed(() =>
    this.messages().some((message) => message.status === 'loading'),
  );

  /** Id of the conversation on screen in the history (KBC-005 BR-1). */
  private readonly conversationState = signal(freshConversation());
  readonly conversationId = computed(() => this.conversationState().id);
  /** Collection just switched to, shown inline until the next question (BR-2). */
  private readonly topicNoticeState = signal<string | null>(null);
  readonly topicNotice = this.topicNoticeState.asReadonly();

  private readonly openState = signal<OpenDocument | null>(null);
  readonly openDocument = this.openState.asReadonly();
  private readonly passageState = signal<OpenPassage | null>(null);
  readonly openPassage = this.passageState.asReadonly();
  private readonly trackState = signal<OpenTrack | null>(null);
  readonly openTrack = this.trackState.asReadonly();
  /** Documents left through "Veja também", for "← Voltar" inside the panel. */
  private readonly historyState = signal<readonly OpenDocument[]>([]);
  readonly canGoBack = computed(() => this.historyState().length > 0);

  constructor() {
    effect(() => writeModePreference(this.storage, this.modeState()));
    effect(() => writeKindsPreference(this.storage, this.kindsState()));
  }

  /** Writes the conversation to the history when its summary changed (not on every page or chip). */
  private remember(messages: readonly ChatMessage[]): void {
    const meta = this.conversationState();
    const conversation = toConversation(meta, messages);
    if (!conversation) return;
    if (meta.createdAt === null)
      this.conversationState.set({
        ...meta,
        createdAt: conversation.createdAt,
      });
    const key = JSON.stringify([
      conversation.id,
      conversation.topic,
      conversation.asks,
    ]);
    if (key === this.rememberedKey) return;
    this.rememberedKey = key;
    // A conversation opened again runs its searches anew, which is no new question: it keeps
    // its place and time in "Sua biblioteca" (chat-results: "lei do ritmo" open, third).
    if (askedKey(conversation) === this.restoredKey) return;
    this.restoredKey = '';
    this.history.save(conversation);
  }

  /**
   * A collection created or renamed on this screen joins the list as the API returned it,
   * without asking for the whole list again (KBC-048 FR-3).
   */
  putTopic(topic: Topic): void {
    // Its sub-collections show its main author too (KBC-049 BR-1).
    const inherit = (one: Topic): Topic =>
      one.parent === topic.slug
        ? { ...one, mainAuthor: topic.mainAuthor }
        : one;
    this.topics.update(
      (list) =>
        list && {
          ...list,
          items: [...withTopic(list.items, topic)].map(inherit),
        },
    );
  }

  /** "+ Nova conversa" (FR-1): an empty conversation in the same collection. */
  newConversation(): void {
    this.topicNoticeState.set(null);
    this.reset();
  }

  /** Another collection starts a new conversation, with an inline notice (FR-3, BR-2). */
  selectTopic(slug: string): void {
    this.rememberTopic(slug);
    if (slug === this.topicSlug()) return;
    this.topicSlug.set(slug);
    this.reset();
    this.topicNoticeState.set(slug);
  }

  /** Brings a search conversation back from the history and runs its searches again (FR-2). */
  restore(conversation: SearchConversation): void {
    this.rememberTopic(conversation.topic);
    this.topicSlug.set(conversation.topic);
    this.reset();
    this.topicNoticeState.set(null);
    const { id, createdAt } = conversation;
    this.conversationState.set({ id, createdAt });
    this.restoredKey = askedKey(conversation);
    for (const saved of conversation.asks)
      this.ask(saved.question, {
        mode: saved.mode,
        filters: saved.filters,
        origin: 'restore',
      });
  }

  /**
   * Only a collection the person chose is kept for the next reload (KBC-157 FR-1, BR-3): a
   * fall back to the default leaves the remembered one for when it opens again.
   */
  private rememberTopic(slug: string): void {
    writeTopicPreference(this.storage, this.topicKey(), slug);
  }

  setMode(mode: SearchMode): void {
    this.modeState.set(mode);
  }

  ask(question: string, options: AskOptions = {}): void {
    const {
      mode = this.modeState(),
      filters = NO_FILTERS,
      kinds = this.kindsState(),
      origin = 'typed',
    } = options;
    const topic = this.topicSlug();
    const trimmed = question.trim();
    if (!topic || !trimmed) return;
    this.topicNoticeState.set(null);
    this.asks.next({
      id: this.nextId++,
      rev: this.nextRev++,
      topic,
      question: trimmed,
      mode,
      filters,
      kinds,
      origin,
    });
  }

  retry(message: ChatMessage): void {
    this.rerun(message, { filters: message.filters, origin: 'retry' });
  }

  /** Re-runs the same message with new filters (the conversation does not grow). */
  refine(message: ChatMessage, filters: SearchFilters): void {
    this.usage.track({ type: 'filter', filterCount: countFilters(filters) });
    this.rerun(message, {
      filters,
      origin: 'refine',
      delayMs: REFINE_DEBOUNCE_MS,
    });
  }

  /** The home's scope chips ("Tudo", "Documentos"): the reach of the next search, remembered. */
  setKinds(kinds: readonly SearchKind[]): void {
    this.kindsState.set(kinds);
  }

  /** "Buscar em" changed on a message: remembered, and that message runs again. */
  chooseKinds(message: ChatMessage, kinds: readonly SearchKind[]): void {
    this.kindsState.set(kinds);
    this.rerun(message, {
      filters: message.filters,
      origin: 'refine',
      kinds,
    });
  }

  loadMore(message: ChatMessage): void {
    if (message.response?.nextOffset == null || message.loadingMore) return;
    this.mores.next(message);
  }

  open(
    topic: string,
    doc: DocumentRef,
    from?: Pick<ChatMessage, 'id' | 'question' | 'response'>,
  ): void {
    this.usage.track({
      type: 'open_doc',
      position: placeOf(from?.response ?? null, doc.id),
    });
    this.historyState.set([]);
    this.passageState.set(null);
    this.trackState.set(null);
    this.openState.set({
      topic,
      id: doc.id,
      title: doc.title,
      messageId: from?.id ?? null,
      question: from?.question ?? null,
      ...copiesOf(from?.response ?? null, doc.id),
    });
    this.recents.noteDocument({ topic, id: doc.id, title: doc.title });
  }

  /**
   * A source of an AI answer opens beside it (KBC-127 FR-1, BR-4): the answer's question is
   * highlighted, and the other text sources stay at hand for "Fonte ‹ ›".
   */
  openSource(
    topic: string,
    doc: DocumentRef,
    cited: {
      readonly question: string;
      readonly sources: readonly CitedSource[];
      readonly pages?: PageSpan;
    },
  ): void {
    this.open(topic, doc);
    this.openState.update(
      (current) =>
        current && {
          ...current,
          question: cited.question,
          sources: cited.sources,
          ...(cited.pages && { pages: cited.pages }),
        },
    );
  }

  /** "Fonte ‹ ›": another source of the same answer, in the same place (no way back). */
  switchSource(doc: DocumentRef & { readonly pages?: PageSpan }): void {
    const current = this.openState();
    if (!current?.sources) return;
    this.openState.set({
      ...current,
      id: doc.id,
      title: doc.title,
      pages: doc.pages,
    });
  }

  /** "Abrir documento": the source becomes the document page, without the answer's list. */
  leaveSources(): void {
    const current = this.openState();
    if (!current?.sources) return;
    this.openState.set({
      topic: current.topic,
      id: current.id,
      title: current.title,
      messageId: current.messageId,
      question: current.question,
    });
  }

  /**
   * A spoken passage opens in the reading panel and plays (KBC-039 FR-6); the opening is
   * the phase's main metric (FR-4). `position` is its 1-based place among the results.
   */
  openMedia(
    hit: MediaHit,
    from: {
      readonly messageId: number | null;
      readonly position: number | null;
    },
  ): void {
    this.usage.track({
      type: 'media_hit_opened',
      mediaId: hit.mediaId,
      startMs: hit.startMs,
      position: from.position,
    });
    this.historyState.set([]);
    this.openState.set(null);
    this.trackState.set(null);
    this.passageState.set({ hit, messageId: from.messageId });
  }

  /**
   * A cited track opens in the reading panel on its passage, paused (T22). Over an open
   * document it keeps the way back to it ("← Voltar", T22 flow 1); over another track, the
   * way back that one had.
   */
  openTrackPassage(track: OpenTrack): void {
    const current = this.openState();
    if (current) this.historyState.update((history) => [...history, current]);
    else if (!this.trackState()) this.historyState.set([]);
    this.openState.set(null);
    this.passageState.set(null);
    this.trackState.set(track);
  }

  /** Opens a related document in the same panel, remembering the current one. */
  openWithin(doc: DocumentRef): void {
    const current = this.openState();
    if (!current) return;
    this.historyState.update((history) => [...history, current]);
    this.openState.set({ ...current, id: doc.id, title: doc.title });
    this.recents.noteDocument({
      topic: current.topic,
      id: doc.id,
      title: doc.title,
    });
  }

  back(): void {
    const history = this.historyState();
    const previous = history.at(-1);
    if (!previous) return;
    this.historyState.set(history.slice(0, -1));
    this.trackState.set(null);
    this.openState.set(previous);
  }

  close(): void {
    this.historyState.set([]);
    this.openState.set(null);
    this.passageState.set(null);
    this.trackState.set(null);
  }

  private reset(): void {
    // A restored conversation is saved again (and moves to the top) once its searches settle.
    this.rememberedKey = '';
    this.restoredKey = '';
    this.close();
    this.conversationState.set(freshConversation());
    this.resets.next({ type: 'reset' });
  }

  private rerun(
    message: ChatMessage,
    {
      filters,
      origin,
      delayMs = 0,
      kinds = message.kinds,
    }: Pick<Ask, 'filters' | 'origin' | 'delayMs'> & {
      readonly kinds?: readonly SearchKind[];
    },
  ): void {
    const { id, topic, question, mode } = message;
    this.asks.next({
      id,
      rev: this.nextRev++,
      topic,
      question,
      mode,
      filters,
      kinds,
      delayMs,
      origin,
    });
  }

  private run(ask: Ask): Observable<ChatEvent> {
    const { id, rev } = ask;
    const request = {
      q: ask.question,
      mode: ask.mode,
      filters: ask.filters,
      kinds: [...ask.kinds],
    };
    const search = this.api.search(ask.topic, request);
    // A refine waits briefly; switchMap cancels the timer when another chip click arrives (QA-7).
    const delayed = ask.delayMs
      ? timer(ask.delayMs).pipe(switchMap(() => search))
      : search;
    return delayed.pipe(
      tap((response) => this.trackSearch(ask, response)),
      map((response): ChatEvent => ({ type: 'done', id, rev, response })),
      catchError((err: unknown) =>
        of<ChatEvent>({ type: 'failed', id, rev, error: toUiErrorCode(err) }),
      ),
      startWith<ChatEvent>({ type: 'started', ask }),
    );
  }

  private trackSearch(ask: Ask, response: SearchResponse): void {
    const origin = ask.origin ?? 'typed';
    if (origin === 'restore') return;
    this.usage.track({
      type: 'search',
      origin,
      question: ask.question,
      mode: ask.mode,
      filterCount: countFilters(ask.filters),
      total: response.total,
      tookMs: Math.round(response.tookMs),
    });
  }

  private runMore(message: ChatMessage): Observable<ChatEvent> {
    const { id, rev } = message;
    const offset = message.response?.nextOffset ?? 0;
    return this.api
      .search(message.topic, {
        q: message.question,
        mode: message.mode,
        filters: message.filters,
        kinds: [...message.kinds],
        offset,
      })
      .pipe(
        map((response): ChatEvent => ({
          type: 'more-done',
          id,
          rev,
          response,
        })),
        catchError(() => of<ChatEvent>({ type: 'more-failed', id, rev })),
        startWith<ChatEvent>({ type: 'more-started', id, rev }),
      );
  }
}
