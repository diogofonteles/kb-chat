import { pageSpanOf, type PageSpan } from '@kb-chat/contracts';

const MAX_SNIPPET_CHARS = 320;
const LINE_NUMBER_PREFIX = /^\d+:\s?/;
const HUNK_HEADER = /^@@ .* @@/;
const TRAILING_ELLIPSIS = /(\.\.\.|…)$/;

export function truncate(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_SNIPPET_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_SNIPPET_CHARS).replace(/\s+\S*$/, '')}…`;
}

export function snippetLines(raw: string): string[] {
  return raw
    .split('\n')
    .map((line) => line.replace(LINE_NUMBER_PREFIX, ''))
    .filter((line) => !HUNK_HEADER.test(line));
}

export function isBodyLine(line: string, body: string): boolean {
  const probe = line.trim().replace(TRAILING_ELLIPSIS, '').trim();
  return probe.length > 0 && body.includes(probe);
}

export interface SnippetSource {
  readonly body: string;
  readonly summary: string | null;
}

/**
 * Keeps only the snippet lines that belong to the document body, so a hit that
 * landed in the YAML frontmatter never shows `title:`/`type:` (KBC-001 BR-3).
 * Falls back to the summary, then to the start of the body.
 */
export function cleanSnippet(raw: string, source: SnippetSource): string {
  const bodyLines = snippetLines(raw).filter((line) =>
    isBodyLine(line, source.body),
  );
  if (bodyLines.length > 0) return truncate(bodyLines.join(' '));
  return truncate(source.summary ?? source.body);
}

/**
 * Where the snippet starts in the body: a line repeated on many pages (a running header,
 * "Exercícios") is taken where the snippet's next line comes right after it; else its first
 * place.
 */
function snippetStart(body: string, lines: readonly string[]): number {
  const [first = '', next] = lines;
  const earliest = body.indexOf(first);
  if (next === undefined) return earliest;
  for (let at = earliest; at >= 0; at = body.indexOf(first, at + 1)) {
    let after = at + first.length;
    while (after < body.length && /\s/u.test(body.charAt(after))) after += 1;
    if (body.startsWith(next, after)) return at;
  }
  return earliest;
}

/**
 * The page (or slide) the snippet is on in a paged text (KBC-199 FR-2): from where its first
 * body line starts to where its last one ends; undefined in a text without pages, or when
 * no line of the snippet is in the body.
 */
export function snippetPages(
  raw: string,
  source: SnippetSource & { readonly original?: { readonly name: string } },
): PageSpan | undefined {
  const lines = snippetLines(raw)
    .map((line) => line.trim().replace(TRAILING_ELLIPSIS, '').trim())
    .filter((line) => line.length > 0 && source.body.includes(line));
  const [first] = lines;
  if (first === undefined) return undefined;
  const start = snippetStart(source.body, lines);
  const last = lines.at(-1) ?? first;
  const lastAt = source.body.indexOf(last, start);
  const end = (lastAt < 0 ? start : lastAt) + last.length;
  return pageSpanOf(source.body, { start, end }, source.original) ?? undefined;
}
