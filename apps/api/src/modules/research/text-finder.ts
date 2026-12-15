import type { VaultReaderPort } from '../../ports/vault-reader.js';
import {
  splitFrontmatter,
  type CatalogEntry,
  type CatalogRegistry,
  type ScopeView,
} from '../catalog/index.js';
import {
  anchorBefore,
  pageMarkers,
  pageSpanIn,
  PHOTO_PAGE,
  isImageName,
  placedAnchors,
  type PageSpan,
} from '@kb-chat/contracts';
import { flatWithMap } from './flat-map.js';
import { countOccurrences, flatText, foldText } from './folded-text.js';

/**
 * Characters kept before and after the occurrence shown (KBC-011). The passage leans
 * forward: what a phrase like "cinco princípios" names usually follows it, so the list
 * often shows in the passage and the agent needs no read.
 */
const SNIPPET_BEFORE = 120;
const SNIPPET_AFTER = 320;
const READ_CONCURRENCY = 64;

export interface TextFinderDeps {
  readonly catalog: CatalogRegistry;
  readonly vault: VaultReaderPort;
}

interface FoldedDocument {
  readonly entry: CatalogEntry;
  readonly folded: string;
}

export interface PhraseCount {
  readonly phrase: string;
  readonly count: number;
}

/** One matching document: how often each alternative occurs in it (KBC-017). */
export interface DocMatch {
  readonly entry: CatalogEntry;
  readonly occurrences: number;
  readonly phrases: readonly PhraseCount[];
}

/** Every matching document of a grep, ranked, with the totals (no cap, ADR 0013). */
export interface TextCount {
  readonly matches: readonly DocMatch[];
  readonly occurrences: number;
  /** Documents that passed the filter and were searched. */
  readonly scanned: number;
}

export interface CountQuery {
  readonly topic: string;
  /** Folded-distinct alternatives; none lists every document the filter accepts. */
  readonly phrases: readonly string[];
  readonly accept: (entry: CatalogEntry) => boolean;
}

/**
 * Where an offset of a body falls, to cite it: a track's paragraph anchor (KBC-099), a paged
 * text's page (KBC-199); nothing in another text or inside the summary.
 */
function placeIn(
  body: string,
  entry: CatalogEntry,
): (offset: number | null) => { anchor?: number | null; pages?: PageSpan } {
  if (entry.media) {
    const anchors = placedAnchors(body);
    return (offset) =>
      offset === null ? {} : { anchor: anchorBefore(anchors, offset) };
  }
  const markers = pageMarkers(body);
  if (markers.length > 0)
    return (offset) => {
      const pages = offset === null ? null : pageSpanIn(markers, offset);
      return pages ? { pages } : {};
    };
  const photo = entry.original && isImageName(entry.original.name);
  return (offset) => (photo && offset !== null ? { pages: PHOTO_PAGE } : {});
}

/** One occurrence inside a document: where it is in the body and the text around it. */
export interface Occurrence {
  readonly phrase: string;
  /** Offset in the NFC body as read_document counts it; null inside the kb summary. */
  readonly offset: number | null;
  readonly context: string;
  /** In a track (KBC-099): the anchor of the paragraph it falls in, in seconds. */
  readonly anchor?: number | null;
  /** In a paged text (KBC-199): the page or slide it is on. */
  readonly pages?: PageSpan;
}

export interface DocOccurrences {
  /** Characters of the body (read_document's total). */
  readonly length: number;
  readonly items: readonly Occurrence[];
}

interface Counted {
  readonly doc: FoldedDocument;
  readonly occurrences: number;
  readonly phrases: readonly PhraseCount[];
}

/** Every non-overlapping position of each needle in the folded text, in reading order. */
function positionsOf(
  folded: string,
  needles: readonly Needle[],
): { readonly at: number; readonly phrase: string }[] {
  const found: { at: number; phrase: string }[] = [];
  for (const { phrase, folded: needle } of needles)
    for (
      let at = folded.indexOf(needle);
      at >= 0;
      at = folded.indexOf(needle, at + needle.length)
    )
      found.push({ at, phrase });
  return found.sort((a, b) => a.at - b.at);
}

/** The text around an occurrence, never reaching back before `floor` (the body's start). */
const contextAround = (
  flat: string,
  { at, chars, floor }: { at: number; chars: number; floor: number },
): string => {
  const start = Math.max(floor, at - Math.floor(chars / 3));
  const end = Math.min(flat.length, start + chars);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
};

const toNeedles = (phrases: readonly string[]): Needle[] =>
  phrases.map((phrase) => ({ phrase, folded: foldPhrase(phrase) }));

const byTitle = (a: CatalogEntry, b: CatalogEntry): number =>
  a.title.localeCompare(b.title) || a.id.localeCompare(b.id);

/** The searchable text of a document: its kb summary and its body. */
const searchableText = (entry: CatalogEntry, text: string): string =>
  flatText(`${entry.summary ?? ''}\n\n${splitFrontmatter(text).body}`);

/** Phrase as find_text compares it (folded, one line). */
export const foldPhrase = (phrase: string): string =>
  foldText(flatText(phrase));

interface Needle {
  readonly phrase: string;
  readonly folded: string;
}

function countIn(doc: FoldedDocument, needles: readonly Needle[]): Counted {
  const counts = needles
    .map(({ phrase, folded }) => ({
      phrase,
      count: countOccurrences(doc.folded, folded).count,
    }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => b.count - a.count);
  const occurrences = counts.reduce((sum, { count }) => sum + count, 0);
  return { doc, occurrences, phrases: counts };
}

const byRelevance = (a: Counted, b: Counted): number =>
  b.occurrences - a.occurrences ||
  b.phrases.length - a.phrases.length ||
  a.doc.entry.title.localeCompare(b.doc.entry.title);

function snippetOf(flat: string, phrase: string): string {
  const needle = foldPhrase(phrase);
  const at = foldText(flat).indexOf(needle);
  if (at < 0) return '';
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(flat.length, at + needle.length + SNIPPET_AFTER);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

/**
 * Literal, accent- and case-insensitive phrase search over the body and summary of every
 * cataloged document of a topic (find_text, ADR 0006) — what `grep` gives a person. The
 * folded text of a topic is built once, on first use, and kept per catalog load: a reload
 * creates new catalog objects, so the cache (keyed by them) is rebuilt with it.
 */
export class TextFinder {
  private readonly corpora = new WeakMap<
    ScopeView,
    Promise<readonly FoldedDocument[]>
  >();

  constructor(private readonly deps: TextFinderDeps) {}

  /** Builds the topic's folded text ahead of the first search. */
  async warm(topic: string): Promise<void> {
    const view = this.deps.catalog.scopeView(topic);
    if (view) await this.corpus(view);
  }

  /**
   * Every document the filter accepts that holds any of the phrases, ranked by occurrences
   * (KBC-017): no cap, the caller pages. Without phrases, every accepted document by title.
   */
  async count(query: CountQuery): Promise<TextCount | null> {
    // The collection and its sub-collections (KBC-101 FR-5).
    const view = this.deps.catalog.scopeView(query.topic);
    if (!view) return null;
    if (query.phrases.length === 0) return this.listAccepted(view, query);
    const docs = (await this.corpus(view)).filter((doc) =>
      query.accept(doc.entry),
    );
    const needles = toNeedles(query.phrases);
    const counted = docs
      .map((doc) => countIn(doc, needles))
      .filter(({ occurrences }) => occurrences > 0)
      .sort(byRelevance);
    return {
      matches: counted.map(({ doc, occurrences, phrases }) => ({
        entry: doc.entry,
        occurrences,
        phrases,
      })),
      occurrences: counted.reduce((sum, c) => sum + c.occurrences, 0),
      scanned: docs.length,
    };
  }

  private listAccepted(view: ScopeView, query: CountQuery): TextCount {
    const entries = [...view.entries.values()]
      .filter((entry) => query.accept(entry))
      .sort(byTitle);
    return {
      matches: entries.map((entry) => ({ entry, occurrences: 0, phrases: [] })),
      occurrences: 0,
      scanned: entries.length,
    };
  }

  /**
   * The passage around the first occurrence of a match's most frequent alternative. It
   * comes from the file again: only the folded text stays in memory.
   */
  async snippet(topic: string, match: DocMatch): Promise<string> {
    const text = await this.deps.vault.readDocument(topic, match.entry.id);
    const best = match.phrases[0]?.phrase ?? '';
    return text === null
      ? ''
      : snippetOf(searchableText(match.entry, text), best);
  }

  /**
   * Every occurrence of the phrases in one document, in reading order, with its offset in
   * the body (read_document's) and `chars` characters of context (find_text content mode).
   */
  async occurrencesIn(
    topic: string,
    entry: CatalogEntry,
    scan: { readonly phrases: readonly string[]; readonly chars: number },
  ): Promise<DocOccurrences | null> {
    const text = await this.deps.vault.readDocument(topic, entry.id);
    if (text === null) return null;
    const body = splitFrontmatter(text).body.normalize('NFC');
    const prefix = `${(entry.summary ?? '').normalize('NFC')}\n\n`;
    const { flat, map } = flatWithMap(prefix + body);
    // Where the body starts in the flat text: a body occurrence never shows summary text.
    const bodyStart = map.findIndex((source) => source >= prefix.length);
    const placeOf = placeIn(body, entry);
    const items = positionsOf(foldText(flat), toNeedles(scan.phrases)).map(
      ({ at, phrase }) => {
        const inBody = bodyStart >= 0 && at >= bodyStart;
        const floor = inBody ? bodyStart : 0;
        const offset = inBody ? (map[at] ?? 0) - prefix.length : null;
        return {
          phrase,
          offset,
          context: contextAround(flat, { at, chars: scan.chars, floor }),
          ...placeOf(offset),
        };
      },
    );
    return { length: body.length, items };
  }

  private corpus(view: ScopeView): Promise<readonly FoldedDocument[]> {
    const cached = this.corpora.get(view);
    if (cached) return cached;
    const built = this.build(view);
    this.corpora.set(view, built);
    built.catch(() => this.corpora.delete(view));
    return built;
  }

  private async build(view: ScopeView): Promise<FoldedDocument[]> {
    const entries = [...view.entries.values()];
    const docs: FoldedDocument[] = [];
    for (let start = 0; start < entries.length; start += READ_CONCURRENCY) {
      const chunk = entries.slice(start, start + READ_CONCURRENCY);
      const read = await Promise.all(
        chunk.map((entry) => this.fold(view.topic, entry)),
      );
      docs.push(...read.filter((doc) => doc !== null));
    }
    return docs;
  }

  private async fold(
    topic: string,
    entry: CatalogEntry,
  ): Promise<FoldedDocument | null> {
    const text = await this.deps.vault.readDocument(topic, entry.id);
    if (text === null) return null;
    return { entry, folded: foldText(searchableText(entry, text)) };
  }
}
