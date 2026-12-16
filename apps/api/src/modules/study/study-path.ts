import type {
  StudyDepth,
  StudyNext,
  StudyPathEdit,
  StudyPathEntry,
  StudyPathItem,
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
  edits: readonly StudyPathEdit[],
): EditedPath {
  const path: MutablePath = {
    items: generated.map((item) => ({ ...item, requires: [...item.requires] })),
    known: new Set(),
    removed: new Set(),
  };
  for (const edit of edits) applyOne(path, edit);
  return {
    items: withoutCycles(path.items),
    known: path.known,
    removed: path.removed,
  };
}

interface MutablePath {
  items: StudyPathItem[];
  known: Set<string>;
  removed: Set<string>;
}

type EditOf<K extends StudyPathEdit['kind']> = Extract<
  StudyPathEdit,
  { kind: K }
>;

const EDITS: {
  [K in StudyPathEdit['kind']]: (path: MutablePath, edit: EditOf<K>) => void;
} = {
  remove: (path, edit) => {
    path.removed.add(edit.node);
    path.items = dropNode(path.items, edit.node);
  },
  known: (path, edit) => {
    if (edit.value) path.known.add(edit.node);
    else path.known.delete(edit.node);
  },
  move: (path, edit) => {
    const at = path.items.findIndex((item) => item.node === edit.node);
    if (at < 0) return;
    const [item] = path.items.splice(at, 1);
    if (item) path.items.splice(Math.min(edit.to, path.items.length), 0, item);
  },
  depth: (path, edit) => {
    path.items = path.items.map((item) =>
      item.node === edit.node ? { ...item, depth: edit.depth } : item,
    );
  },
  requires: (path, edit) => {
    const present = new Set(path.items.map((item) => item.node));
    path.items = path.items.map((item) =>
      item.node === edit.node
        ? {
            ...item,
            requires: unique(edit.requires).filter(
              (one) => one !== edit.node && present.has(one),
            ),
          }
        : item,
    );
  },
  merge: (path, edit) => {
    path.items = merged(path.items, edit.node, edit.into);
    path.removed.add(edit.node);
  },
};

function applyOne(path: MutablePath, edit: StudyPathEdit): void {
  const run = EDITS[edit.kind] as (
    path: MutablePath,
    edit: StudyPathEdit,
  ) => void;
  run(path, edit);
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

/** Needs that would close a cycle are dropped, the later ones first (a generation's safety net). */
function withoutCycles(items: readonly StudyPathItem[]): StudyPathItem[] {
  const kept: StudyPathItem[] = items.map((item) => ({
    ...item,
    requires: [],
  }));
  items.forEach((item, at) => {
    for (const need of item.requires)
      if (!reaches(kept, need, item.node))
        kept[at] = {
          ...(kept[at] ?? item),
          requires: [...(kept[at]?.requires ?? []), need],
        };
  });
  return kept;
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
  if (edit.kind !== 'requires') return;
  const names = new Map(current.map((item) => [item.node, item.name]));
  for (const need of edit.requires) {
    if (need === edit.node || reaches(current, need, edit.node))
      throw new PathCycleError(cycleText(names, edit.node, need));
  }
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
  if (!open) return null;
  const started = entries.some((entry) => entry.studied || entry.known);
  return {
    node: open.node,
    name: open.name,
    reason: started ? 'unlocked' : 'first',
  };
}

const DEPTHS: Record<string, StudyDepth> = {
  essencial: 'essential',
  intermediaria: 'intermediate',
  aprofundamento: 'deep',
  opcional: 'optional',
};

const PATH_LINE = /^\s*(?:[-*•]|\d+[.)])\s*(.+)$/u;

/**
 * The AI's path, one line per subject (FR-1):
 * `- Glicólise | essencial | precisa: Enzimas; Bioenergética | metas: 1, 3`.
 * Names are matched to the map's ids by their folded form; a new name gets a slug. Unknown
 * needs are dropped; a subject that serves no goal line is optional (BR-3).
 */
export function parsePath(
  answer: string,
  known: readonly { node: string; name: string }[],
  cardSize: number,
): StudyPathItem[] {
  const ids = new Map(known.map((one) => [fold(one.name), one.node]));
  const rows = answer
    .split('\n')
    .map((line) => PATH_LINE.exec(line.replaceAll('**', ''))?.[1])
    .filter((line): line is string => line !== undefined && line.includes('|'))
    .map((line) => rowOf(line, cardSize));
  const nodes = new Map<string, string>();
  for (const row of rows) {
    const node = ids.get(fold(row.name)) ?? slugOf(row.name);
    if (node && !nodes.has(fold(row.name))) nodes.set(fold(row.name), node);
  }
  return itemsOf(rows, nodes);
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
      requires: unique(requires),
      goals: [...row.goals],
    });
  }
  return withoutCycles(items);
}

function rowOf(line: string, cardSize: number): PathRow {
  const [name = '', ...fields] = line.split('|').map((part) => part.trim());
  const field = (label: string) =>
    fields
      .find((one) => fold(one).startsWith(label))
      ?.replace(/^[^:]*:/u, '') ?? '';
  const depthWord =
    fields.map(fold).find((one) => one in DEPTHS) ?? 'intermediaria';
  const goals = (field('metas').match(/\d+/gu) ?? [])
    .map(Number)
    .filter((n) => n >= 1 && n <= cardSize);
  return {
    name: name.slice(0, 300),
    depth: DEPTHS[depthWord] ?? 'intermediate',
    needs: field('precisa')
      .split(/[;,]/u)
      .map((need) => need.trim())
      .filter(Boolean),
    goals: unique(goals).sort((a, b) => a - b),
  };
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
