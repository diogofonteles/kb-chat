import { z } from 'zod';
import type { VaultReaderPort } from '../../ports/vault-reader.js';

/**
 * The collection map as study mode reads it (KBC-200, ADR 0039): the subject tree and each
 * subject's dossier, written by tools/kb-map and never by the API.
 */

const nodeSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().default(''),
  parent: z.string().nullable().default(null),
});

const treeSchema = z.object({
  nodes: z.array(nodeSchema),
  /** `<doc>#<section>` → the nodes it is placed in (kb-map's `Tree.assignments`). */
  assignments: z
    .record(
      z.string(),
      z.object({ nodes: z.array(z.string()).default([]) }).catch({ nodes: [] }),
    )
    .default({}),
});

const dossierSchema = z.object({
  node: z.string(),
  sections: z.array(z.string()).default([]),
  aspects: z
    .array(z.object({ central: z.array(z.string()).default([]) }))
    .default([]),
});

const sectionsSchema = z.object({
  doc: z.string(),
  sections: z.array(
    z.object({
      id: z.string(),
      start: z.number().int().min(0),
      end: z.number().int().min(0),
      status: z.string(),
    }),
  ),
});

export interface MapSubject {
  readonly node: string;
  readonly name: string;
  readonly description: string;
  readonly depth: number;
  /** The subject above it in the map's tree (KBC-202: subjects with one parent are related). */
  readonly parent?: string | null;
}

/** A section of a source, as the map addresses it: its body offsets in read_document's count. */
export interface MapSection {
  readonly doc: string;
  readonly start: number;
  readonly end: number;
}

/** Ids of a node: kb-map's slugs; nothing that could climb out of `map/dossiers/`. */
const NODE_ID = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,199}$/u;

export function isNodeId(value: string): boolean {
  return NODE_ID.test(value) && !value.includes('..');
}

export class StudyMap {
  private parsedTree:
    | {
        readonly topic: string;
        readonly text: string;
        readonly tree: z.infer<typeof treeSchema> | null;
      }
    | undefined;

  constructor(private readonly vault: VaultReaderPort) {}

  /** The tree's subjects depth first, siblings by name (kb-map's `Tree.ordered()`); null without a map. */
  async subjects(topic: string): Promise<readonly MapSubject[] | null> {
    const tree = await this.tree(topic);
    return tree ? orderedSubjects(tree.nodes) : null;
  }

  /**
   * The documents placed in each subject or below it (the tree's assignments), read once:
   * what decides whether a person may know of a subject (BR-5). Null without a map.
   */
  async placedDocs(
    topic: string,
  ): Promise<ReadonlyMap<string, ReadonlySet<string>> | null> {
    const tree = await this.tree(topic);
    if (!tree) return null;
    const parentOf = new Map(tree.nodes.map((node) => [node.id, node.parent]));
    const placed = new Map<string, Set<string>>();
    for (const [key, assignment] of Object.entries(tree.assignments)) {
      const doc = key.slice(0, Math.max(0, key.lastIndexOf('#')));
      if (!doc) continue;
      const nodes = assignment.nodes.flatMap((node) => lineage(node, parentOf));
      for (const at of nodes)
        placed.set(at, (placed.get(at) ?? new Set()).add(doc));
    }
    return placed;
  }

  /**
   * The sections of a subject's dossier, central ones first (the dossier's aspects), then the
   * rest in the dossier's order; each placed in its source. Null without a dossier.
   */
  async sections(
    topic: string,
    node: string,
  ): Promise<readonly MapSection[] | null> {
    if (!isNodeId(node)) return null;
    const dossier = await this.json(
      topic,
      `dossiers/${node}.json`,
      dossierSchema,
    );
    if (!dossier) return null;
    const central = dossier.aspects.flatMap((aspect) => aspect.central);
    const keys = [...new Set([...central, ...dossier.sections])];
    const placed: MapSection[] = [];
    const byDoc = new Map<string, Map<string, MapSection> | null>();
    for (const key of keys) {
      const section = await this.place(topic, key, byDoc);
      if (section) placed.push(section);
    }
    return placed;
  }

  /** The documents a subject's dossier points at; null without a dossier. */
  async dossierDocs(
    topic: string,
    node: string,
  ): Promise<ReadonlySet<string> | null> {
    if (!isNodeId(node)) return null;
    const dossier = await this.json(
      topic,
      `dossiers/${node}.json`,
      dossierSchema,
    );
    if (!dossier) return null;
    const keys = [
      ...dossier.sections,
      ...dossier.aspects.flatMap((aspect) => aspect.central),
    ];
    return new Set(
      keys
        .map((key) => key.slice(0, Math.max(0, key.lastIndexOf('#'))))
        .filter(Boolean),
    );
  }

  private async place(
    topic: string,
    key: string,
    byDoc: Map<string, Map<string, MapSection> | null>,
  ): Promise<MapSection | null> {
    const hash = key.lastIndexOf('#');
    if (hash <= 0) return null;
    const doc = key.slice(0, hash);
    if (!byDoc.has(doc)) byDoc.set(doc, await this.docSections(topic, doc));
    return byDoc.get(doc)?.get(key.slice(hash + 1)) ?? null;
  }

  private async docSections(
    topic: string,
    doc: string,
  ): Promise<Map<string, MapSection> | null> {
    if (doc.split('/').includes('..')) return null;
    const data = await this.json(topic, `sections/${doc}.json`, sectionsSchema);
    if (!data) return null;
    return new Map(
      data.sections
        .filter((section) => section.end > section.start)
        .map((section) => [
          section.id,
          { doc: data.doc, start: section.start, end: section.end },
        ]),
    );
  }

  /** tree.json, parsed once per text: a real map's is megabytes, read twice per request. */
  private async tree(
    topic: string,
  ): Promise<z.infer<typeof treeSchema> | null> {
    const text = await this.vault.readMapFile?.(topic, 'tree.json');
    if (!text) return null;
    const known = this.parsedTree;
    if (known?.topic === topic && known.text === text) return known.tree;
    const tree = parseJson(text, treeSchema);
    this.parsedTree = { topic, text, tree };
    return tree;
  }

  private async json<T>(
    topic: string,
    path: string,
    schema: z.ZodType<T>,
  ): Promise<T | null> {
    const text = await this.vault.readMapFile?.(topic, path);
    return text ? parseJson(text, schema) : null;
  }
}

type TreeNode = z.infer<typeof nodeSchema>;

function parseJson<T>(text: string, schema: z.ZodType<T>): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** A node and its ancestors, stopping at a loop or an unknown parent. */
function lineage(
  node: string,
  parentOf: ReadonlyMap<string, string | null>,
): string[] {
  const out: string[] = [];
  let at: string | null | undefined = node;
  while (at && parentOf.has(at) && !out.includes(at)) {
    out.push(at);
    at = parentOf.get(at);
  }
  return out;
}

/** Depth first from the roots, siblings by name (folded), as kb-map orders its review file. */
export function orderedSubjects(nodes: readonly TreeNode[]): MapSubject[] {
  const children = childrenOf(nodes);
  const out: MapSubject[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number): void => {
    for (const node of children.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const { id, name, description } = node;
      out.push({ node: id, name, description, depth, parent });
      walk(id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Each node's children by folded name in code-point order, as Python sorts; orphans are roots. */
function childrenOf(
  nodes: readonly TreeNode[],
): Map<string | null, TreeNode[]> {
  const ids = new Set(nodes.map((node) => node.id));
  const children = new Map<string | null, TreeNode[]>();
  for (const node of nodes) {
    const parent = node.parent && ids.has(node.parent) ? node.parent : null;
    children.set(parent, [...(children.get(parent) ?? []), node]);
  }
  for (const level of children.values())
    level.sort((a, b) => {
      const [x, y] = [fold(a.name), fold(b.name)];
      return x < y ? -1 : x > y ? 1 : 0;
    });
  return children;
}

export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/\s+/u)
    .filter(Boolean)
    .join(' ');
}
