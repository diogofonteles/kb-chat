import { describe, expect, it } from 'vitest';
import { toCatalogEntry } from '../catalog/index.js';
import { headerLines } from './tool-output.js';

const entry = toCatalogEntry('raw/articles/ritmo.md', { title: 'Ritmo' });

describe('the research header and the collection map (KBC-142 FR-3)', () => {
  it('tells the agent whether the source is mapped or still pending', () => {
    expect(headerLines(1, { ...entry, mapState: 'mapped' })).toContain(
      'Mapa do acervo: mapeado',
    );
    expect(
      headerLines(1, { ...entry, mapState: 'pending' }).join('\n'),
    ).toContain('Mapa do acervo: pendente');
  });

  it('says nothing about a map when the collection has none (KBC-143 AC-3)', () => {
    expect(headerLines(1, entry).join('\n')).not.toContain('Mapa do acervo');
  });
});
