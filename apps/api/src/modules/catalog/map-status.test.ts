import { createHash } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { FsVaultAdapter } from '../../adapters/fs-vault-adapter.js';
import { CatalogRegistry } from './catalog.js';
import { splitFrontmatter } from './frontmatter.js';
import { mapStateOf, parseMapStatus } from './map-status.js';

const sha = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

const MAPPED_BODY = '# Ritmo\n\nO ritmo é a lei do pêndulo.\n';
const EDITED_BODY = '# Polaridade\n\nTudo é duplo.\n';

const roots: string[] = [];

async function aVault(status: object | null): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'kbchat-map-'));
  roots.push(root);
  const topic = join(root, 'hermetismo');
  await mkdir(join(topic, 'raw', 'articles'), { recursive: true });
  await mkdir(join(topic, 'wiki', 'concepts'), { recursive: true });
  await writeFile(join(topic, 'topic.yaml'), 'title: Hermetismo\n');
  const doc = (title: string, body: string) =>
    `---\ntitle: ${title}\ntype: source\n---\n${body}`;
  await writeFile(
    join(topic, 'raw', 'articles', 'ritmo.md'),
    doc('Ritmo', MAPPED_BODY),
  );
  await writeFile(
    join(topic, 'raw', 'articles', 'polaridade.md'),
    doc('Polaridade', EDITED_BODY),
  );
  await writeFile(
    join(topic, 'raw', 'articles', 'nova.md'),
    doc('Nova', 'Ainda não mapeada.\n'),
  );
  await writeFile(
    join(topic, 'raw', 'articles', 'faixa.md'),
    doc('Faixa', '[0:41] A polaridade une os opostos.\n'),
  );
  await writeFile(
    join(topic, 'wiki', 'concepts', 'Ritmo.md'),
    doc('Ritmo', 'Artigo.\n'),
  );
  if (status) {
    await mkdir(join(topic, 'map'));
    await writeFile(join(topic, 'map', 'status.json'), JSON.stringify(status));
  }
  return root;
}

async function catalogOf(root: string) {
  const registry = new CatalogRegistry(new FsVaultAdapter(root));
  await registry.load();
  const catalog = registry.get('hermetismo');
  if (!catalog) throw new Error('no catalog');
  return catalog;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('the collection map state in the catalog (KBC-142 FR-3)', () => {
  it('reads mapped and pending from map/status.json, by the hash of the file served now', async () => {
    const root = await aVault({
      format: 1,
      mapped: {
        'raw/articles/ritmo.md': sha(MAPPED_BODY),
        'raw/articles/polaridade.md': sha(
          '# Polaridade\n\nUma versão antiga.\n',
        ),
      },
      pending: {
        'raw/articles/faixa.md': {
          reason: 'o modelo caiu',
          since: '2026-11-16',
        },
      },
    });

    const { entries } = await catalogOf(root);

    expect(entries.get('raw/articles/ritmo.md')?.mapState).toBe('mapped');
    // Edited after the map was made: the map is behind on it.
    expect(entries.get('raw/articles/polaridade.md')?.mapState).toBe('pending');
    expect(entries.get('raw/articles/faixa.md')?.mapState).toBe('pending');
    expect(entries.get('raw/articles/nova.md')?.mapState).toBe('pending');
    expect(entries.get('wiki/concepts/Ritmo.md')?.mapState).toBeUndefined();
  });

  it('KBC-143 AC-3: a collection without a map has no state and reads as before', async () => {
    const root = await aVault(null);

    const { entries } = await catalogOf(root);

    for (const entry of entries.values())
      expect(entry).not.toHaveProperty('mapState');
  });

  it('a status file it cannot read claims nothing and says why; a missing one says nothing', async () => {
    const root = await aVault({ format: 1, mapped: {}, pending: {} });
    const file = join(root, 'hermetismo', 'map', 'status.json');
    await chmod(file, 0o000);
    const warned: string[] = [];
    const adapter = new FsVaultAdapter(root, (message) => warned.push(message));

    expect(await adapter.readMapStatus('hermetismo')).toBeNull();
    expect(warned.join()).toContain('EACCES');
    await chmod(file, 0o644);

    const quiet: string[] = [];
    const without = new FsVaultAdapter(await aVault(null), (m) =>
      quiet.push(m),
    );
    expect(await without.readMapStatus('hermetismo')).toBeNull();
    expect(quiet).toEqual([]);
  });

  it('a broken status file claims nothing', async () => {
    const root = await aVault(null);
    await mkdir(join(root, 'hermetismo', 'map'));
    await writeFile(join(root, 'hermetismo', 'map', 'status.json'), '{oops');

    const { entries } = await catalogOf(root);

    expect(entries.get('raw/articles/ritmo.md')).not.toHaveProperty('mapState');
  });

  it("hashes the body the way kb-map does: NFC and Python's universal newlines", () => {
    const status = parseMapStatus(
      JSON.stringify({ mapped: { 'raw/a.md': sha('Ação\nfim\n') } }),
    );
    expect(mapStateOf(status, 'raw/a.md', 'Ação\r\nfim\r\n')).toBe('mapped');
    expect(mapStateOf(status, 'raw/a.md', 'Outra coisa\n')).toBe('pending');
    expect(mapStateOf(null, 'raw/a.md', 'x')).toBeUndefined();
    expect(parseMapStatus('[1, 2]')).toBeNull();
  });

  it('hashes the same file as kb-map does (golden: CRLF, decomposed accents)', async () => {
    // tools/kb-map/tests/test_map_auto.py holds the same hash for the same file.
    const golden =
      '6d631a29c9cdbb097198049d6373bacb5e67e23513900d713337e9ac747e5736';
    const here = dirname(fileURLToPath(import.meta.url));
    const file = join(
      here,
      '../../../../../tools/kb-map/tests/fixtures/body-hash-golden.md',
    );
    const text = await readFile(file, 'utf8');
    expect(text).toContain('\r\n');
    const status = parseMapStatus(
      JSON.stringify({ mapped: { 'raw/golden.md': golden } }),
    );
    const { body } = splitFrontmatter(text);
    expect(mapStateOf(status, 'raw/golden.md', body)).toBe('mapped');
  });
});
