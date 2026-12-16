import {
  SOURCE_CITATION,
  clockSeconds,
  parsePageCitation,
  type PageCitation,
  type PageSpan,
  snapToSegment,
  wholeSentences,
  type AnswerSource,
  type TrackPassage,
} from '@kb-chat/contracts';
import type { ShelfSegment, TrackShelf } from '../../ports/track-shelf.js';
import {
  pageKey,
  type ShownPages,
  type ShownPassages,
  type SourceBook,
} from './source-book.js';

interface Citation {
  readonly n: number;
  /** The time as written ("0:41"); empty for a plain [n]. */
  readonly at: string;
}

const citationsOf = (answer: string): Citation[] =>
  [...answer.matchAll(new RegExp(SOURCE_CITATION.source, 'g'))].map(
    (match) => ({ n: Number(match[1]), at: match[2] ?? '' }),
  );

/**
 * Which second a citation stands for (BR-5): the written time only when that anchor was
 * shown to the model for that source in this turn; else the last passage shown of it; else
 * none (the track's start).
 */
function secondsOf(
  citation: Citation,
  shown: ShownPassages | undefined,
): number | null {
  const written = citation.at ? clockSeconds(citation.at) : null;
  if (written !== null && shown?.anchors.has(written)) return written;
  return shown?.last ?? null;
}

export interface PassageInput {
  /** The answer as the reader sees it. */
  readonly answer: string;
  readonly sources: readonly AnswerSource[];
  readonly shownOf: (n: number) => ShownPassages | undefined;
  readonly segmentsOf: (mediaId: string) => readonly ShelfSegment[];
}

/**
 * Every "[n@m:ss]" and "[n]" of a track source becomes a passage with the exact times of its
 * media.db segments (the cited one, grown to whole sentences: KBC-156), once each, in the answer's order (ADR 0035 §6 a, b). Texts, uncited
 * tracks and sources of older answers are left as they are.
 */
export function resolvePassages(input: PassageInput): AnswerSource[] {
  const citations = citationsOf(input.answer);
  return input.sources.map((source) => {
    if (!source.media) return source;
    const cited = citations.filter((one) => one.n === source.n);
    if (cited.length === 0) return source;
    const segments = input.segmentsOf(source.media.mediaId);
    const shown = input.shownOf(source.n);
    const passages: TrackPassage[] = [];
    for (const citation of cited) {
      if (passages.some((one) => one.at === citation.at)) continue;
      // The cited segment grown to whole sentences, never a lone 1 s fragment (KBC-156).
      const span = wholeSentences(
        segments,
        snapToSegment(segments, secondsOf(citation, shown)),
      );
      passages.push({ at: citation.at, ...span });
    }
    return { ...source, passages };
  });
}

/**
 * Which pages a citation of a paged text stands for (KBC-199): the written page or range only
 * when every page of it was shown to the model for that source in this turn; else the last
 * passage shown of it (a plain [n] too); else none.
 */
function pagesOf(at: string, shown: ShownPages): PageSpan | null {
  const written = parsePageCitation(at);
  if (written) {
    let seen = true;
    for (let page = written.from; page <= written.to && seen; page += 1)
      seen = shown.pages.has(pageKey(written.kind, page));
    if (seen) return written;
  }
  return shown.last;
}

export interface PageInput {
  readonly answer: string;
  readonly sources: readonly AnswerSource[];
  readonly shownOf: (n: number) => ShownPages | undefined;
}

/**
 * Every "[n@p.12]", "[n@slide 7]" and "[n]" of a paged text becomes its cited pages, once
 * each, in the answer's order (KBC-199 FR-3). Tracks, texts without pages and texts whose
 * pages were never shown are left as they are.
 */
export function resolvePages(input: PageInput): AnswerSource[] {
  const citations = citationsOf(input.answer);
  return input.sources.map((source) => {
    if (source.media) return source;
    const shown = input.shownOf(source.n);
    if (!shown) return source;
    const pages: PageCitation[] = [];
    for (const citation of citations.filter((one) => one.n === source.n)) {
      if (pages.some((one) => one.at === citation.at)) continue;
      const span = pagesOf(citation.at, shown);
      if (span) pages.push({ at: citation.at, ...span });
    }
    return pages.length > 0 ? { ...source, pages } : source;
  });
}

/**
 * The turn's sources with the cited tracks' passages and the paged texts' pages, once the
 * answer is written; null when neither is cited (nothing to send again).
 */
export function resolveTurnPassages(
  answer: string,
  { book, tracks }: { readonly book: SourceBook; readonly tracks?: TrackShelf },
): AnswerSource[] | null {
  let sources = book.list();
  let changed = false;
  if (tracks && sources.some((source) => source.media)) {
    const resolved = resolvePassages({
      answer,
      sources,
      shownOf: (n) => book.shownOf(n),
      segmentsOf: (mediaId) => tracks.segmentsOf(mediaId),
    });
    if (resolved.some((source) => source.passages)) {
      sources = resolved;
      changed = true;
    }
  }
  const paged = resolvePages({
    answer,
    sources,
    shownOf: (n) => book.pagesShownOf(n),
  });
  if (paged.some((source) => source.pages)) {
    sources = paged;
    changed = true;
  }
  return changed ? sources : null;
}
