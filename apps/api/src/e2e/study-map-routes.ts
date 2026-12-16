import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PUBLIC } from '../modules/auth/index.js';
import { splitFrontmatter } from '../modules/catalog/frontmatter.js';

const mapBody = z.object({
  topic: z.string().min(1),
  /** The tree in kb-map's order; each subject's dossier holds one section per document named. */
  subjects: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        name: z.string().min(1),
        description: z.string().default(''),
        parent: z.string().nullable().default(null),
        docs: z.array(z.string().min(1)).default([]),
      }),
    )
    .min(1)
    .max(20),
});

type Subject = z.infer<typeof mapBody>['subjects'][number];

/**
 * KBC-200 (E2E only): a collection map as tools/kb-map writes it (ADR 0039), for the
 * documents the test put in the vault: `tree.json`, one dossier per subject and one section
 * per document covering its whole body.
 */
export function registerStudyMap(
  app: FastifyInstance,
  input: { readonly vault: string },
): void {
  app.post(
    '/api/e2e/study/map',
    { config: { access: PUBLIC } },
    async (request, reply) => {
      const { topic, subjects } = mapBody.parse(request.body);
      const root = resolve(input.vault, topic, 'map');
      if (!root.startsWith(resolve(input.vault) + sep))
        throw new Error(`unsafe ${topic}`);
      const write = writerIn(root);
      await write('tree.json', treeOf(subjects));
      for (const subject of subjects)
        await writeSubject(subject, {
          write,
          read: (doc) => readFile(join(input.vault, topic, doc), 'utf8'),
        });
      return reply.code(204).send();
    },
  );
}

/** Writes JSON under the map folder, never outside it. */
const writerIn =
  (root: string) =>
  async (path: string, value: unknown): Promise<void> => {
    const file = join(root, path);
    if (!resolve(file).startsWith(root + sep))
      throw new Error(`unsafe ${path}`);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(value, null, 2));
  };

const treeOf = (subjects: readonly Subject[]) => ({
  format: 1,
  nodes: subjects.map(({ id, name, description, parent }) => ({
    id,
    name,
    description,
    parent,
  })),
  assignments: {},
});

/** A subject's dossier, and one whole-body section for each of its documents. */
async function writeSubject(
  subject: Subject,
  io: {
    readonly write: (path: string, value: unknown) => Promise<void>;
    readonly read: (doc: string) => Promise<string>;
  },
): Promise<void> {
  for (const doc of subject.docs) {
    const body = splitFrontmatter(await io.read(doc)).body.normalize('NFC');
    const section = { id: 's001', start: 0, end: body.length, status: 'ok' };
    await io.write(`sections/${doc}.json`, { doc, sections: [section] });
  }
  await io.write(`dossiers/${subject.id}.json`, {
    node: subject.id,
    name: subject.name,
    sections: subject.docs.map((doc) => `${doc}#s001`),
    aspects: [],
  });
}
