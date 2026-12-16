import { z } from 'zod';

/*
 * A converted PDF marks each page and a presentation each slide (KBC-199, ADR 0040):
 * "<!-- página 12 -->" and "<!-- slide 7 -->" open what follows. A passage is cited by the
 * page (or slide) of the last marker before it, a range when it runs past the next one, and
 * the agent writes "[n@p.12]", "[n@p.12-13]" or "[n@slide 7]".
 */

export const PAGE_KINDS = ['page', 'slide'] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

const pageSpanShape = z.object({
  kind: z.enum(PAGE_KINDS),
  from: z.number().int().positive(),
  to: z.number().int().positive(),
});
const ordered = (span: { from: number; to: number }) => span.to >= span.from;

/** The page (or slide) a passage is on: `from` = `to` for one, else the range. */
export const pageSpanSchema = pageSpanShape.refine(ordered, {
  message: 'to comes after from',
});
export type PageSpan = z.infer<typeof pageSpanSchema>;

/** A cited page of a source: `at` as the answer wrote it ("" for a plain [n]). */
export const pageCitationSchema = pageSpanShape
  .extend({ at: z.string().max(40) })
  .refine(ordered, { message: 'to comes after from' });
export type PageCitation = z.infer<typeof pageCitationSchema>;

/** What may follow "@" in a citation of a page or slide: "p.12", "p. 12-13", "slide 7". */
export const PAGE_AT = String.raw`(?:p\.?\s?\d{1,5}(?:[-–]\d{1,5})?|slides?\s?\d{1,5}(?:[-–]\d{1,5})?)`;

const PAGE_AT_PARTS = /^(p\.?|slides?)\s?(\d{1,5})(?:[-–](\d{1,5}))?$/u;

/** The page or slide a citation wrote, or null when `at` names none (a time, nothing). */
export function parsePageCitation(at: string): PageSpan | null {
  const found = PAGE_AT_PARTS.exec(at.trim());
  if (!found) return null;
  const from = Number(found[2]);
  const to = found[3] ? Number(found[3]) : from;
  if (from < 1 || to < from) return null;
  const kind: PageKind = found[1]?.startsWith('slide') ? 'slide' : 'page';
  return { kind, from, to };
}

/** How the agent writes it: "p.12", "p.12-13", "slide 7", "slide 7-8". */
export function pageCitationAt(span: PageSpan): string {
  const range =
    span.to > span.from ? `${span.from}-${span.to}` : `${span.from}`;
  return span.kind === 'slide' ? `slide ${range}` : `p.${range}`;
}

/** How a reader sees it: "p. 12", "p. 12–13", "slide 7", "slides 7–8". */
export function formatPages(span: PageSpan): string {
  const range =
    span.to > span.from ? `${span.from}–${span.to}` : `${span.from}`;
  if (span.kind === 'page') return `p. ${range}`;
  return span.to > span.from ? `slides ${range}` : `slide ${range}`;
}

/** The marker that opens page (or slide) `n` in a body. */
export function pageMarker(kind: PageKind, n: number): string {
  return kind === 'slide' ? `<!-- slide ${n} -->` : `<!-- página ${n} -->`;
}

export interface PlacedPage {
  /** Where its marker starts in the body. */
  readonly at: number;
  readonly kind: PageKind;
  readonly n: number;
}

const MARKER = /<!--\s*(página|slide)\s+(\d{1,5})\s*-->/gu;

/** Every page and slide marker of a body, in order; none in a body without pages. */
export function pageMarkers(body: string): PlacedPage[] {
  if (!body.includes('<!--')) return [];
  return [...body.matchAll(MARKER)].map((found) => ({
    at: found.index,
    kind: found[1] === 'slide' ? 'slide' : 'page',
    n: Number(found[2]),
  }));
}

/** The index of the last marker at or before `offset`, by bisection; -1 when none is. */
function lastAtOrBefore(
  markers: readonly PlacedPage[],
  offset: number,
): number {
  let low = 0;
  let high = markers.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((markers[middle]?.at ?? 0) <= offset) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}

/**
 * The pages of the passage [start, end) of a body with markers: the page it starts on and
 * the page of the last marker before its end. Text before the first marker is on that
 * marker's page. Null in a body without markers.
 */
export function pageSpanIn(
  markers: readonly PlacedPage[],
  start: number,
  end: number = start,
): PageSpan | null {
  const [first] = markers;
  if (!first) return null;
  const opening = markers[Math.max(0, lastAtOrBefore(markers, start))] ?? first;
  const closing =
    markers[Math.max(0, lastAtOrBefore(markers, Math.max(start, end - 1)))] ??
    opening;
  const to = closing.kind === opening.kind ? closing.n : opening.n;
  return {
    kind: opening.kind,
    from: opening.n,
    to: Math.max(opening.n, to),
  };
}

const IMAGE_NAME = /\.(png|jpe?g|gif|webp|heic|heif|tiff?|bmp)$/iu;

/** Whether an original's file name is a picture: a photo of a page counts as one (BR-5). */
export function isImageName(name: string): boolean {
  return IMAGE_NAME.test(name);
}

/** Whether a browser opens this original at a page with "#page=N": a PDF only (BR-4). */
export function opensAtPage(name: string): boolean {
  return /\.pdf$/iu.test(name);
}

/** A photo of a printed page or a board is one page: "p. 1" (BR-5). */
export const PHOTO_PAGE: PageSpan = { kind: 'page', from: 1, to: 1 };

/**
 * The pages of a passage of a document: by its markers, else p. 1 when its original is a
 * picture, else null (a text, a link or a transcript, BR-3).
 */
export function pageSpanOf(
  body: string,
  passage: { readonly start: number; readonly end?: number },
  original?: { readonly name: string } | null,
): PageSpan | null {
  const span = pageSpanIn(pageMarkers(body), passage.start, passage.end);
  if (span) return span;
  return original && isImageName(original.name) ? PHOTO_PAGE : null;
}
