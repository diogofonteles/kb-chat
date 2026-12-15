import {
  formatPages,
  formatTrackClock,
  pageCitationAt,
  type Authorship,
  type PageKind,
  type PageSpan,
  type SearchHit,
} from '@kb-chat/contracts';
import type { CatalogEntry, CatalogMedia } from '../catalog/index.js';
import type { BodyWindow } from './body-window.js';

const OPEN = '<<<DOCUMENTO';
const CLOSE = 'DOCUMENTO>>>';
const LINE_CHARS = 300;
/** Summary and snippet per hit (KBC-011): long enough that many answers need no read. */
const HIT_TEXT_CHARS = 400;

/** One line, at most `max` characters: tool outputs stay compact. */
export function oneLine(text: string, max = LINE_CHARS): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export const quote = (text: string): string => `“${oneLine(text, 80)}”`;

/** Accent- and case-insensitive key for matching names. */
export const foldName = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** The main author's group as documents marked before KBC-049 name it (ADR 0015). */
export const LEGACY_MAIN_LABEL = 'Mestre Laércio';

/**
 * KBC-020: what every document line says about whose text it is (ADR 0015). The group
 * `mestre-laercio` is the collection's main author (KBC-049, ADR 0030): his name, or
 * "Mestre Laércio" when the collection has none.
 */
export type AuthorshipLabels = Readonly<Record<Authorship, string>>;

export const authorshipLabels = (
  mainAuthor: { readonly name: string } | null,
): AuthorshipLabels => ({
  'mestre-laercio': mainAuthor
    ? oneLine(mainAuthor.name, 80)
    : LEGACY_MAIN_LABEL,
  'outros-autores': 'Outros autores',
  sintese: 'Síntese do acervo',
  'nao-classificado': 'Não classificado',
});

/** The labels of a collection whose main author is the legacy one (tests, defaults). */
export const AUTHORSHIP_LABELS: AuthorshipLabels = authorshipLabels(null);

/** " · autoria: Mestre Laércio", appended to a document's title on every line. */
export const authorshipPart = (
  authorship: Authorship,
  labels: AuthorshipLabels = AUTHORSHIP_LABELS,
): string => ` · autoria: ${labels[authorship]}`;

/** What the agent must keep in mind when citing each group (read headers). */
const authorshipNote = (
  authorship: Authorship,
  labels: AuthorshipLabels,
): string => {
  const main = labels['mestre-laercio'];
  const notes: Record<Authorship, string> = {
    'mestre-laercio': '',
    'outros-autores': `não é de ${main}; diga o autor ou o livro ao citar`,
    sintese: `artigo do wiki que resume vários documentos; não é fala de ${main}`,
    'nao-classificado': `a autoria ainda não foi marcada; não atribua a ${main} sem confirmar`,
  };
  return notes[authorship];
};

function authorshipLine(entry: CatalogEntry, labels: AuthorshipLabels): string {
  const notes = [
    entry.author && `autor: ${oneLine(entry.author, 120)}`,
    authorshipNote(entry.authorship, labels),
  ].filter(Boolean);
  const detail = notes.length > 0 ? ` (${notes.join('; ')})` : '';
  return `Autoria: ${labels[entry.authorship]}${detail}`;
}

/** What a track is, beside its title on every line (KBC-099 FR-5). */
function trackKind(media: CatalogMedia): string {
  const low = media.confidence === 'low' ? ', confiança baixa' : '';
  return `faixa de áudio (transcrição automática${low})`;
}

/** " · faixa de áudio (…) · gravação “X” · faixa 3 de 12"; empty for a text. */
export function trackPart(media: CatalogMedia | null): string {
  if (!media) return '';
  const place =
    media.ordinal && media.total
      ? ` · faixa ${media.ordinal} de ${media.total}`
      : '';
  return ` · ${trackKind(media)} · gravação ${quote(media.recordingTitle)}${place}`;
}

/** The read header of a track: what it is and how to cite a passage of it (ADR 0035 §6). */
function trackLines(n: number, media: CatalogMedia | null): string[] {
  if (!media) return [];
  const place =
    media.ordinal && media.total
      ? ` · faixa ${media.ordinal} de ${media.total}`
      : '';
  return [
    `Tipo: ${trackKind(media)}`,
    `Gravação: ${oneLine(media.recordingTitle, 160)}${place} · duração ${formatTrackClock(media.durationMs)}`,
    `Como citar: cada parágrafo começa com a sua âncora [m:ss]; cite um trecho como [${n}@m:ss], com a âncora do parágrafo citado. Nunca invente um tempo.`,
  ];
}

/**
 * The read header of a paged text (KBC-199): how to cite its pages or slides. A photo is one
 * page; a PDF or a presentation marks each page or slide in its text.
 */
export function pagedLines(
  n: number,
  paging: PageKind | 'photo' | null,
): string[] {
  if (paging === null) return [];
  if (paging === 'photo')
    return [
      `Como citar: é a foto de uma página; cite um trecho dela como [${n}@p.1].`,
    ];
  const [marker, cite, range, unit] =
    paging === 'slide'
      ? ['<!-- slide N -->', `[${n}@slide N]`, `[${n}@slide N-M]`, 'slide']
      : ['<!-- página N -->', `[${n}@p.N]`, `[${n}@p.N-M]`, 'página'];
  return [
    `Como citar: o texto traz o marcador ${marker} no começo de cada ${unit}; cite um trecho como ${cite} (ou ${range} quando ele passa para o seguinte), com o número do marcador que vem antes do trecho. Nunca invente um número.`,
  ];
}

/** " — Página: p. 12 (cite [3@p.12])" of a hit in a paged text; empty elsewhere. */
function pagePart(n: number, pages: PageSpan | undefined): string {
  if (!pages) return '';
  return `Página: ${formatPages(pages)} (cite [${n}@${pageCitationAt(pages)}])`;
}

export function hitLine(
  n: number,
  hit: SearchHit,
  {
    summary,
    media = null,
    labels = AUTHORSHIP_LABELS,
  }: {
    readonly summary: string | null;
    readonly media?: CatalogMedia | null;
    readonly labels?: AuthorshipLabels;
  },
): string {
  const parts = [
    `[${n}] ${oneLine(hit.title, 160)}${trackPart(media)}${authorshipPart(hit.authorship, labels)}`,
  ];
  if (summary) parts.push(`Resumo: ${oneLine(summary, HIT_TEXT_CHARS)}`);
  if (hit.snippet && hit.snippet !== summary)
    parts.push(`Trecho: ${oneLine(hit.snippet, HIT_TEXT_CHARS)}`);
  const page = media ? '' : pagePart(n, hit.pages);
  if (page) parts.push(page);
  if (hit.concepts.length > 0)
    parts.push(`Assuntos: ${hit.concepts.slice(0, 6).join(', ')}`);
  return parts.join(' — ');
}

export function refLine(
  n: number,
  entry: CatalogEntry,
  labels: AuthorshipLabels = AUTHORSHIP_LABELS,
): string {
  const summary = entry.summary ? ` — ${oneLine(entry.summary, 200)}` : '';
  return `[${n}] ${oneLine(entry.title, 160)}${trackPart(entry.media)}${authorshipPart(entry.authorship, labels)}${summary}`;
}

function facetsLine(entry: CatalogEntry): string {
  const facets = [
    entry.genre && `gênero: ${entry.genre}`,
    entry.depth !== null && `profundidade: ${entry.depth}`,
    entry.relevance && `relevância: ${entry.relevance}`,
  ].filter(Boolean);
  return facets.length > 0 ? `Facetas: ${facets.join('; ')}` : '';
}

/** The kb's description of a document: summary, criterion, subjects and facets. */
export function headerLines(
  n: number,
  entry: CatalogEntry,
  labels: AuthorshipLabels = AUTHORSHIP_LABELS,
  paging: PageKind | 'photo' | null = null,
): string[] {
  return [
    `[${n}] ${entry.title}`,
    `Id: ${entry.id}`,
    ...trackLines(n, entry.media),
    ...pagedLines(n, paging),
    authorshipLine(entry, labels),
    entry.summary ? `Resumo do kb: ${entry.summary}` : '',
    entry.criterion ? `Critério do kb: ${entry.criterion}` : '',
    entry.concepts.length > 0 ? `Assuntos: ${entry.concepts.join(', ')}` : '',
    entry.entities.length > 0
      ? `Entidades do kb: ${oneLine(entry.entities.slice(0, 12).join(', '))}`
      : '',
    facetsLine(entry),
    mapLine(entry),
  ].filter(Boolean);
}

/** KBC-142 FR-3: whether the collection map already covers the source. */
function mapLine(entry: CatalogEntry): string {
  if (entry.mapState === 'mapped') return 'Mapa do acervo: mapeado';
  if (entry.mapState === 'pending')
    return 'Mapa do acervo: pendente (ainda fora dos dossiês; leia o texto)';
  return '';
}

function windowIntro(window: BodyWindow, around: string | undefined): string {
  const range = `Texto do documento, caracteres ${window.start} a ${window.end} de ${window.total}`;
  if (!around) return `${range}:`;
  if (window.matches)
    return `${range} (em volta de ${quote(around)}, ${window.matches} ocorrência(s) neste trecho):`;
  return `${range} (${quote(around)} não aparece no texto a partir daqui):`;
}

function nextHint(n: number, window: BodyWindow): string {
  if (window.end >= window.total) return 'Fim do documento.';
  return `Para continuar a leitura: read_document com document=${n} e offset=${window.end} (ou outro "around").`;
}

/** The body window, fenced as quoted data (prompt-injection safe). */
export function windowLines(
  n: number,
  window: BodyWindow,
  around: string | undefined,
): string[] {
  const text = window.text.split(OPEN).join('').split(CLOSE).join('');
  return [windowIntro(window, around), OPEN, text, CLOSE, nextHint(n, window)];
}
