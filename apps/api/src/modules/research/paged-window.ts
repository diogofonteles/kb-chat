import {
  PHOTO_PAGE,
  isImageName,
  pageMarker,
  pageMarkers,
  pageSpanIn,
  type PageKind,
  type PageSpan,
  type PlacedPage,
} from '@kb-chat/contracts';
import { firstMatchIn, type BodyWindow } from './body-window.js';
import type { SourceBook } from './source-book.js';

/** How a text is paged (KBC-199): by its markers, or as one photo; null when it is not. */
export type Paging =
  | { readonly kind: 'marked'; readonly markers: readonly PlacedPage[] }
  | { readonly kind: 'photo' };

export function pagingOf(
  body: string,
  original: { readonly name: string } | undefined,
): Paging | null {
  const markers = pageMarkers(body);
  if (markers.length > 0) return { kind: 'marked', markers };
  return original && isImageName(original.name) ? { kind: 'photo' } : null;
}

/** What the read header says of it: pages, slides or a photo. */
export function pagingLabel(paging: Paging | null): PageKind | 'photo' | null {
  if (!paging) return null;
  return paging.kind === 'photo' ? 'photo' : (paging.markers[0]?.kind ?? null);
}

/**
 * A paged text's window shown to the model (KBC-199 FR-2): every page in it may be cited, the
 * passage it is about is the page of the first match of `around` (or of the window's start),
 * and a window that starts inside a page opens with that page's marker, so the model always
 * sees which page it reads.
 */
export function showPagedWindow(
  book: SourceBook,
  n: number,
  input: {
    readonly body: string;
    readonly window: BodyWindow;
    readonly around: string | undefined;
    readonly paging: Paging;
  },
): BodyWindow {
  const { body, window, around, paging } = input;
  if (paging.kind === 'photo') {
    book.showPages(n, { spans: [PHOTO_PAGE], focus: PHOTO_PAGE });
    return window;
  }
  const { markers } = paging;
  const whole = pageSpanIn(markers, window.start, window.end);
  const match = around ? firstMatchIn(body, around, window) : null;
  const focus = pageSpanIn(markers, match ?? window.start);
  book.showPages(n, { spans: whole ? [whole] : [], focus });
  const opening = pageSpanIn(markers, window.start);
  const startsAtMarker = markers.some((one) => one.at === window.start);
  if (!opening || startsAtMarker) return window;
  return {
    ...window,
    text: `${pageMarker(opening.kind, opening.from)}\n${window.text}`,
  };
}

/** A hit's page, shown with its snippet: it may be cited and becomes the last one shown. */
export function showHitPages(
  book: SourceBook,
  n: number,
  pages: PageSpan | undefined,
): void {
  if (pages) book.showPages(n, { spans: [pages], focus: pages });
}
