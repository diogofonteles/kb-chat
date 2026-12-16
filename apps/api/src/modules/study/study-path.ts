import type {
  StudyDepth,
  StudyNext,
  StudyPathEdit,
  StudyPathEntry,
  StudyPathItem,
  StudyPathStoredEdit,
} from '@kb-chat/contracts';
import { fold } from './study-map.js';

/**
 * The study path's rules (KBC-201), pure: the person's edits replayed over a generation
 * (BR-5), the refusal of a cycle (BR-4), the order that respects what each subject needs and
 * the first subject unlocked (FR-4).
 */

export interface EditedPath {
  readonly items: readonly StudyPathItem[];
  readonly known: ReadonlySet<string>;
  readonly removed: ReadonlySet<string>;
}

/** Why an edit was refused: it would make a subject need itself. */
export class PathCycleError extends Error {
  constructor(readonly explanation: string) {
    super(explanation);
    this.name = 'PathCycleError';
  }
}

/** The edits in the order they were made; an edit of a subject no longer there is skipped. */
export function applyEdits(
  generated: readonly StudyPathItem[],
  edits: readonly StudyPathStoredEdit[],
): EditedPath {
  const path: MutablePath = {
    items: withoutCycles(generated),
    known: new Set(),
    removed: new Set(),
    chosen: new Map(),
  };
  for (const edit of edits) applyOne(path, edit);
  return {
    // The person's needs are kept first: a generation's need that would loop with one of
    // theirs is the one dropped (BR-5).
    items: withoutCycles(path.items, path.chosen),
    known: path.known,
    removed: path.removed,
  };
}

interface MutablePath {
  items: StudyPathItem[];
  known: Set<string>;
  removed: Set<string>;
  /** The needs the person set, by subject. */
  chosen: Map<string, Set<string>>;
}

type EditOf<K extends StudyPathStoredEdit['kind']> = Extract<
  StudyPathStoredEdit,
  { kind: K }
>;

const EDITS: {
  [K in StudyPathStoredEdit['kind']]: (
    path: MutablePath,
    edit: EditOf<K>,
  ) => void;
} = {
  add: (path, edit) => {
    if (path.items.some((item) => item.node === edit.node)) return;
    path.removed.delete(edit.node);
    path.items.push({
      node: edit.node,
      name: edit.name,
      depth: 'intermediate',
      requires: [],
      goals: [],
    });
  },
  remove: (path, edit) => {
    path.removed.add(edit.node);
    path.items = dropNode(path.items, edit.node);
  },
  known: (path, edit) => {
    if (edit.value) path.known.add(edit.node);
    else path.known.delete(edit.node);
  },
  // `to` is a place in the order the person sees, not in the stored list (B3).
  move: (path, edit) => {
    const shown = inStudyOrder(path.items);
    const at = shown.findIndex((item) => item.node === edit.node);
    if (at < 0) return;
    const [item] = shown.splice(at, 1);
    if (item) shown.splice(Math.min(edit.to, shown.length), 0, item);
    path.items = shown;
  },
  depth: (path, edit) => {
    path.items = path.items.map((item) =>
      item.node === edit.node ? { ...item, depth: edit.depth } : item,
    );
  },
  requires: (path, edit) => {
    const present = new Set(path.items.map((item) => item.node));
    const requires = unique(edit.requires).filter(
      (one) => one !== edit.node && present.has(one),
    );
    path.chosen.set(edit.node, new Set(requires));
    path.items = path.items.map((item) =>
      item.node === edit.node ? { ...item, requires } : item,
    );
  },
  merge: (path, edit) => {
    path.items = merged(path.items, edit.node, edit.into);
    path.removed.add(edit.node);
    path.chosen = renamed(path.chosen, edit.node, edit.into);
  },
};

function applyOne(path: MutablePath, edit: StudyPathStoredEdit): void {
  const run = EDITS[edit.kind] as (
    path: MutablePath,
    edit: StudyPathStoredEdit,
  ) => void;
  run(path, edit);
}

/** The person's needs after `node` joined `into`. */
function renamed(
  chosen: ReadonlyMap<string, ReadonlySet<string>>,
  node: string,
  into: string,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [owner, needs] of chosen) {
    const at = owner === node ? into : owner;
    const next = new Set([...needs].map((one) => (one === node ? into : one)));
    next.delete(at);
    out.set(at, new Set([...(out.get(at) ?? []), ...next]));
  }
  return out;
}

function dropNode(items: StudyPathItem[], node: string): StudyPathItem[] {
  return items
    .filter((item) => item.node !== node)
    .map((item) => ({
      ...item,
      requires: item.requires.filter((one) => one !== node),
    }));
}

/** `node` joins `into`: its needs and goals go with it; who needed it needs `into`. */
function merged(
  items: StudyPathItem[],
  node: string,
  into: string,
): StudyPathItem[] {
  const from = items.find((item) => item.node === node);
  if (!from || node === into || !items.some((item) => item.node === into))
    return items;
  return items
    .filter((item) => item.node !== node)
    .map((item) => {
      const requires = item.requires.map((one) => (one === node ? into : one));
      if (item.node !== into) return { ...item, requires: unique(requires) };
      return {
        ...item,
        requires: unique([...requires, ...from.requires]).filter(
          (one) => one !== into,
        ),
        goals: unique([...item.goals, ...from.goals]).sort((a, b) => a - b),
      };
    });
}

/**
 * Needs that would close a cycle are dropped, the later ones first: the person's own needs
 * (`chosen`) are placed before the generation's, so theirs stay (BR-5).
 */
function withoutCycles(
  items: readonly StudyPathItem[],
  chosen: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): StudyPathItem[] {
  const kept: StudyPathItem[] = items.map((item) => ({
    ...item,
    requires: [],
  }));
  const mine = (node: string, need: string) =>
    chosen.get(node)?.has(need) === true;
  for (const first of [true, false])
    items.forEach((item, at) => {
      for (const need of item.requires) {
        if (mine(item.node, need) !== first) continue;
        if (reaches(kept, need, item.node)) continue;
        const current = kept[at] ?? item;
        kept[at] = { ...current, requires: [...current.requires, need] };
      }
    });
  return kept.map((item, at) => ({
    ...item,
    requires: orderedLike(item.requires, items[at]?.requires ?? []),
  }));
}

/** `kept` in the order of `given`. */
function orderedLike(
  kept: readonly string[],
  given: readonly string[],
): string[] {
  const set = new Set(kept);
  return given.filter((one) => set.has(one));
}

/** Whether a need of some subject loops back to it. */
function hasCycle(items: readonly StudyPathItem[]): boolean {
  return withoutCycles(items).some(
    (item, at) => item.requires.length !== items[at]?.requires.length,
  );
}

/** Whether `from` needs `to`, directly or through others. */
function reaches(
  items: readonly StudyPathItem[],
  from: string,
  to: string,
): boolean {
  const needs = new Map(items.map((item) => [item.node, item.requires]));
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const node = queue.shift() ?? '';
    if (node === to) return true;
    if (seen.has(node)) continue;
    seen.add(node);
    queue.push(...(needs.get(node) ?? []));
  }
  return false;
}

/**
 * An edit of what a subject needs, refused when it closes a cycle (FR-3): "Glicólise já
 * precisa de Enzimas: Enzimas não pode precisar de Glicólise."
 */
export function checkEdit(
  current: readonly StudyPathItem[],
  edit: StudyPathEdit,
): void {
  const names = new Map(current.map((item) => [item.node, item.name]));
  if (edit.kind === 'merge') return checkMerge(current, edit, names);
  if (edit.kind !== 'requires') return;
  for (const need of edit.requires) {
    if (need === edit.node || reaches(current, need, edit.node))
      throw new PathCycleError(cycleText(names, edit.node, need));
  }
}

/** A merge whose needs would loop is refused too, not left to drop a need silently (I2). */
function checkMerge(
  current: readonly StudyPathItem[],
  edit: EditOf<'merge'>,
  names: ReadonlyMap<string, string>,
): void {
  if (!hasCycle(merged([...current], edit.node, edit.into))) return;
  const name = names.get(edit.node) ?? edit.node;
  const into = names.get(edit.into) ?? edit.into;
  throw new PathCycleError(
    `Juntar ${name} com ${into} faria ${into} precisar de si mesmo, por meio dos pré-requisitos de ${name}.`,
  );
}

function cycleText(
  names: ReadonlyMap<string, string>,
  node: string,
  need: string,
): string {
  const name = names.get(node) ?? node;
  const needName = names.get(need) ?? need;
  if (node === need) return `${name} não pode precisar de si mesmo.`;
  return `${needName} já precisa de ${name}: ${name} não pode precisar de ${needName}.`;
}

/**
 * The path's order: the given order, except that a subject comes after everything it needs
 * (a stable topological sort, BR-4).
 */
export function inStudyOrder(items: readonly StudyPathItem[]): StudyPathItem[] {
  const placed: StudyPathItem[] = [];
  const done = new Set<string>();
  const present = new Set(items.map((item) => item.node));
  let waiting = [...items];
  while (waiting.length) {
    const ready = waiting.find((item) =>
      item.requires.every((need) => done.has(need) || !present.has(need)),
    );
    const next = ready ?? waiting[0];
    if (!next) break;
    placed.push(next);
    done.add(next.node);
    waiting = waiting.filter((item) => item !== next);
  }
  return placed;
}

/** What the person sees (FR-2): order kept, each subject known, studied and unlocked. */
export function pathEntries(
  path: EditedPath,
  studied: ReadonlySet<string>,
): StudyPathEntry[] {
  const passed = (node: string) => studied.has(node) || path.known.has(node);
  return inStudyOrder(path.items).map((item) => ({
    ...item,
    known: path.known.has(item.node),
    studied: studied.has(item.node),
    unlocked: item.requires.every(passed),
  }));
}

/** The first subject neither studied nor known whose needs are (FR-4). */
export function nextInPath(
  entries: readonly StudyPathEntry[],
): StudyNext | null {
  const open = entries.find(
    (entry) => !entry.studied && !entry.known && entry.unlocked,
  );
  if (!open) return reviewLast(entries);
  // "unlocked" only for a subject that needs something, all of it studied or known (M2).
  const reason = open.requires.length
    ? 'unlocked'
    : entries.some((entry) => entry.studied || entry.known)
      ? 'continue'
      : 'first';
  return { node: open.node, name: open.name, reason };
}

/** Every subject studied or known: review the last one studied, as the map does (M1). */
function reviewLast(entries: readonly StudyPathEntry[]): StudyNext | null {
  if (entries.some((entry) => !entry.studied && !entry.known)) return null;
  const last = entries.findLast((entry) => entry.studied) ?? entries.at(-1);
  return last ? { node: last.node, name: last.name, reason: 'done' } : null;
}

const DEPTHS: Record<string, StudyDepth> = {
  essencial: 'essential',
  intermediaria: 'intermediate',
  aprofundamento: 'deep',
  opcional: 'optional',
};

/** A list line ("- x", "1. x", "1) x") or a Markdown table row ("| x | y |"). */
const PATH_LINE = /^\s*(?:[-*•]|\d+[.)])\s*(.+)$/u;
const TABLE_ROW = /^\s*\|(.+)\|\s*$/u;
/** A table's header or rule row, never a subject. */
const NOT_A_SUBJECT = /^(assunto|topico|tema|[-:\s]*)$/u;
const NEEDS_LABEL = /^(precisa( de)?|pre-?requisitos?|requer|depende( de)?)\b/u;
const GOALS_LABEL = /^(metas?|objetivos?)\b/u;
const MAX_NEEDS = 50;
const MAX_GOALS = 8;

/**
 * The AI's path, one line per subject (FR-1):
 * `- Glicólise | essencial | precisa: Enzimas; Bioenergética | metas: 1, 3`, or the same in a
 * Markdown table. Names are matched to the map's ids by their folded form; a new name gets a
 * slug. Unknown needs are dropped; a subject that serves no goal line is optional (BR-3).
 */
export function parsePath(
  answer: string,
  known: readonly { node: string; name: string }[],
  cardSize: number,
): StudyPathItem[] {
  const ids = new Map(known.map((one) => [fold(one.name), one.node]));
  const rows = labelled(answer.split('\n').map(rowText))
    .filter((line) => line.includes('|'))
    .map((line) => rowOf(line, cardSize))
    .filter((row) => row.name && !NOT_A_SUBJECT.test(fold(row.name)));
  const nodes = new Map<string, string>();
  for (const row of rows) {
    const node = ids.get(fold(row.name)) ?? slugOf(row.name);
    if (node && !nodes.has(fold(row.name))) nodes.set(fold(row.name), node);
  }
  return itemsOf(rows, nodes);
}

/** The labels a table header gives its columns (R2-1); the subject's column is named too. */
const COLUMN_LABELS: readonly [RegExp, string][] = [
  // Only the bare word: a subject named "Tema 1: …" is a row, not a header.
  [/^(assunto|topico|tema)s?$/u, 'name'],
  [NEEDS_LABEL, 'precisa'],
  [GOALS_LABEL, 'metas'],
];

interface PathLine {
  readonly text: string;
  readonly table: boolean;
}

/**
 * A Markdown table's cells carry no labels: the header row names the columns, and each row
 * becomes "name | … | precisa: … | metas: …". A line that is not a table row ends the table
 * (R3-2) and passes through.
 */
function labelled(lines: readonly (PathLine | null)[]): string[] {
  let columns: (string | null)[] | null = null;
  const out: string[] = [];
  for (const line of lines) {
    if (line === null) continue;
    if (!line.table) columns = null;
    const cells = line.text.split('|').map((cell) => cell.trim());
    const header = line.table ? headerOf(cells) : null;
    if (header) columns = header;
    else out.push(columns ? withLabels(cells, columns) : line.text);
  }
  return out;
}

/** The labels of a header row (any column may be the subject's, R3-4), or null. */
function headerOf(cells: readonly string[]): (string | null)[] | null {
  const labels = cells.map(
    (cell) =>
      COLUMN_LABELS.find(([label]) => label.test(fold(cell)))?.[1] ?? null,
  );
  return labels.includes('name') ? labels : null;
}

/** The row with the subject's cell first and each labelled cell prefixed (R3-3). */
function withLabels(
  cells: readonly string[],
  columns: readonly (string | null)[],
): string {
  const name = cells[columns.indexOf('name')] ?? '';
  const rest = cells
    .filter((_, at) => columns[at] !== 'name')
    .map((cell, at) => {
      const label = columns.filter((one) => one !== 'name')[at];
      const already = COLUMN_LABELS.find(([, name]) => name === label)?.[0];
      return label && !already?.test(fold(cell)) ? `${label}: ${cell}` : cell;
    });
  return [name, ...rest].join(' | ');
}

/** A citation marker ("[1]", "[2, 3]", the app's "[1@p.2]") is not part of a name (R3-1). */
const withoutCitations = (text: string): string =>
  text
    .replace(/\s*\[\d{1,4}(?:@[^\]]*)?(?:\s*,\s*\d{1,4}(?:@[^\]]*)?)*\]/gu, '')
    .trim();

function rowText(line: string): PathLine | null {
  const plain = line.replaceAll('**', '');
  const table = TABLE_ROW.exec(plain)?.[1];
  if (table !== undefined) return { text: table.trim(), table: true };
  const item = PATH_LINE.exec(plain)?.[1];
  return item === undefined ? null : { text: item.trim(), table: false };
}

interface PathRow {
  readonly name: string;
  readonly depth: StudyDepth;
  readonly needs: readonly string[];
  readonly goals: readonly number[];
}

function itemsOf(
  rows: readonly PathRow[],
  nodes: ReadonlyMap<string, string>,
): StudyPathItem[] {
  const seen = new Set<string>();
  const items: StudyPathItem[] = [];
  for (const row of rows) {
    const node = nodes.get(fold(row.name));
    if (!node || seen.has(node)) continue;
    seen.add(node);
    const requires = row.needs
      .map((need) => nodes.get(fold(need)))
      .filter((need): need is string => need !== undefined && need !== node);
    const depth = row.goals.length ? row.depth : 'optional';
    items.push({
      node,
      name: row.name,
      depth,
      requires: unique(requires).slice(0, MAX_NEEDS),
      goals: [...row.goals],
    });
  }
  return withoutCycles(items);
}

function rowOf(line: string, cardSize: number): PathRow {
  const [name = '', ...fields] = line.split('|').map((part) => part.trim());
  const field = (label: RegExp) => {
    const found = fields.find((one) => label.test(fold(one)));
    return found === undefined ? '' : valueOf(found, label);
  };
  const goals = (field(GOALS_LABEL).match(/\d+/gu) ?? [])
    .map(Number)
    .filter((n) => n >= 1 && n <= cardSize);
  return {
    name: withoutCitations(name).slice(0, 300),
    depth: depthOf(fields),
    needs: field(NEEDS_LABEL)
      .split(/[;,]/u)
      .map((need) => withoutCitations(need).replace(/[.]+$/u, ''))
      .filter(Boolean),
    goals: unique(goals)
      .sort((a, b) => a - b)
      .slice(0, MAX_GOALS),
  };
}

/**
 * A labelled field's value: after "label:" when the label is all that comes before the colon,
 * else the field without its label ("metas 1, 2", "Meta 1: prova", R3-3).
 */
function valueOf(field: string, label: RegExp): string {
  const colon = field.indexOf(':');
  const head = colon < 0 ? '' : fold(field.slice(0, colon));
  if (colon >= 0 && head.replace(label, '').trim() === '')
    return field.slice(colon + 1);
  return fold(field).replace(label, '');
}

/** The first field that is a depth word, with any punctuation around it ("Essencial."). */
function depthOf(fields: readonly string[]): StudyDepth {
  for (const field of fields) {
    const word = fold(field).replace(/[^a-z]/gu, '');
    if (Object.hasOwn(DEPTHS, word)) return DEPTHS[word] ?? 'intermediate';
  }
  return 'intermediate';
}

/** A new subject's id: the folded name, dashed, as a map node id. */
export function slugOf(name: string): string {
  return fold(name)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 120);
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}
