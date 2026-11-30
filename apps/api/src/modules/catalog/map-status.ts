import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { MapState } from './catalog-entry.js';

/**
 * `map/status.json`, written by tools/kb-map on the owner's Mac (ADR 0039, KBC-142 FR-3):
 * per source, the body hash its sections were cut from, and the sources left pending.
 */
const mapStatusSchema = z.looseObject({
  mapped: z.record(z.string(), z.string()).catch({}),
  pending: z.record(z.string(), z.unknown()).catch({}),
});
export type MapStatus = z.infer<typeof mapStatusSchema>;

const RAW_FOLDER = 'raw/';

/** The map's status, or null for no map (or a file that is not one: then nothing is claimed). */
export function parseMapStatus(text: string | null): MapStatus | null {
  if (text === null) return null;
  try {
    const parsed = mapStatusSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The body as kb-map hashes it: after the frontmatter, NFC, with Python's universal newlines
 * (its text reads turn `\r\n` and `\r` into `\n`).
 */
function bodyHash(body: string): string {
  const text = body.replace(/\r\n?/g, '\n').normalize('NFC');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * A source is mapped only when the map cut it from the very file served now: a source the map
 * marked pending, never saw, or saw with another content is pending. Wiki articles are not
 * sources of the map and get no state.
 */
export function mapStateOf(
  status: MapStatus | null,
  id: string,
  body: string,
): MapState | undefined {
  if (!status || !id.startsWith(RAW_FOLDER)) return undefined;
  if (Object.hasOwn(status.pending, id)) return 'pending';
  const hash = status.mapped[id];
  return hash !== undefined && hash === bodyHash(body) ? 'mapped' : 'pending';
}
