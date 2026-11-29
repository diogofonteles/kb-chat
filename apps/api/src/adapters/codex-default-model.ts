import { modelIdSchema } from '@kb-chat/contracts';
import { z } from 'zod';
import { spawnCli, type CliCall } from './cli-process.js';

/** How long `codex debug models` may take before the default counts as unknown. */
const CATALOG_TIMEOUT_MS = 10_000;
/** A default read is kept for an hour (KBC-196 BR-2). */
export const DEFAULT_MODEL_TTL_MS = 60 * 60 * 1000;
/** A failed read is tried again after a minute, not on every turn. */
const DEFAULT_MODEL_RETRY_MS = 60 * 1000;

const catalogSchema = z.looseObject({
  models: z.array(
    z.looseObject({
      slug: z.string(),
      visibility: z.string().optional(),
      priority: z.number().optional(),
    }),
  ),
});

/**
 * Codex's own default model (KBC-196): the listed model of its catalog with the lowest
 * priority, the one `codex exec` runs without `--model` and without a config. Null when the
 * catalog is not one or lists nothing usable as a model id.
 */
export function defaultModelOf(catalog: unknown): string | null {
  const parsed = catalogSchema.safeParse(catalog);
  if (!parsed.success) return null;
  const listed = parsed.data.models
    .filter((model) => model.visibility === 'list')
    .sort(
      (a, b) =>
        (a.priority ?? Number.POSITIVE_INFINITY) -
        (b.priority ?? Number.POSITIVE_INFINITY),
    );
  const slug = modelIdSchema.safeParse(listed[0]?.slug);
  return slug.success ? slug.data : null;
}

/** Runs `codex debug models` and reads its default; null when it fails or is too slow. */
export async function readCodexDefaultModel(
  call: Omit<CliCall, 'args' | 'input'>,
): Promise<string | null> {
  const cli = spawnCli({ ...call, args: ['debug', 'models'], input: '' });
  const timer = setTimeout(() => cli.kill(), CATALOG_TIMEOUT_MS);
  try {
    const lines: string[] = [];
    for await (const line of cli.lines) lines.push(line);
    if ((await cli.exit) !== 0) return null;
    return defaultModelOf(JSON.parse(lines.join('\n')));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Codex's default model as the runner asks for it: read (cached) or the last one read. */
export interface CodexDefaultModel {
  /** The default, read at most once an hour (a failure: once a minute). */
  get(): Promise<string | null>;
  /**
   * The answer of the last read, for what has to answer at once: null after a failure, as
   * the turn then runs without `--model` (KBC-196 AC-3).
   */
  known(): string | null;
}

/**
 * One read at a time, kept for an hour (a failure for a minute): every turn in that time
 * gets the same answer without asking Codex again (KBC-196 BR-2).
 */
export function cachedDefaultModel(
  read: () => Promise<string | null>,
  now: () => number = Date.now,
): CodexDefaultModel {
  let kept: { model: string | null; at: number } | null = null;
  let reading: Promise<string | null> | null = null;
  const fresh = (): boolean => {
    if (!kept) return false;
    const ttl =
      kept.model === null ? DEFAULT_MODEL_RETRY_MS : DEFAULT_MODEL_TTL_MS;
    return now() - kept.at < ttl;
  };
  return {
    get: () => {
      if (kept && fresh()) return Promise.resolve(kept.model);
      reading ??= read()
        .catch(() => null)
        .then((model) => {
          kept = { model, at: now() };
          reading = null;
          return model;
        });
      return reading;
    },
    known: () => kept?.model ?? null,
  };
}
