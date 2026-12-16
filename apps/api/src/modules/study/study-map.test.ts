import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FsVaultAdapter } from '../../adapters/fs-vault-adapter.js';
import { isNodeId, orderedSubjects } from './study-map.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true })));
});

describe('the collection map as study mode reads it (KBC-200)', () => {
  it('orders the tree as kb-map does: depth first, siblings by folded name', () => {
    const order = orderedSubjects([
      { id: 'b', name: 'Ética', description: '', parent: null },
      { id: 'a', name: 'alquimia', description: '', parent: null },
      { id: 'c', name: 'Zelo', description: '', parent: 'a' },
      { id: 'd', name: 'Água', description: '', parent: 'a' },
      { id: 'e', name: 'Órfão', description: '', parent: 'missing' },
    ]);
    expect(order.map((s) => `${s.node}${s.depth}`)).toEqual([
      'a0',
      'd1',
      'c1',
      'b0',
      'e0',
    ]);
  });

  it('accepts kb-map node ids and refuses paths', () => {
    expect(isNodeId('ciclo-de-krebs')).toBe(true);
    expect(isNodeId('72-nomes-de-deus')).toBe(true);
    expect(isNodeId('../tree')).toBe(false);
    expect(isNodeId('a/b')).toBe(false);
    expect(isNodeId('')).toBe(false);
  });

  it('reads only JSON inside the topic’s map folder', async () => {
    const root = await mkdtemp(join(tmpdir(), 'study-map-'));
    dirs.push(root);
    await mkdir(join(root, 'bio', 'map'), { recursive: true });
    await writeFile(join(root, 'bio', 'map', 'tree.json'), '{"nodes":[]}');
    await writeFile(join(root, 'bio', 'secret.json'), '{}');
    await symlink(
      join(root, 'bio', 'secret.json'),
      join(root, 'bio', 'map', 'link.json'),
    );
    const vault = new FsVaultAdapter(root);
    expect(await vault.readMapFile('bio', 'tree.json')).toBe('{"nodes":[]}');
    expect(await vault.readMapFile('bio', '../secret.json')).toBeNull();
    expect(await vault.readMapFile('bio', 'link.json')).toBeNull();
    expect(await vault.readMapFile('bio', 'status.md')).toBeNull();
  });
});
