import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const root = (path: string): string =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** A built app as Angular and version.mjs leave it, with the worker from public/. */
function built(): string {
  dir = mkdtempSync(join(tmpdir(), 'sw-shell-'));
  for (const sub of ['fonts', 'icons', 'assets/tutorial'])
    mkdirSync(join(dir, sub), { recursive: true });
  for (const file of [
    'index.html',
    'main-ABCD1234.js',
    'chunk-WXYZ9876.js',
    'main-ABCD1234.js.map',
    'styles-EFGH5678.css',
    'fonts/inter.woff2',
    'icons/icon-192.png',
    'manifest.webmanifest',
    'assets/tutorial/passo-1.webp',
    'version.json',
  ])
    writeFileSync(
      join(dir, file),
      file === 'version.json' ? '{"version":"abc123def456"}' : 'x',
    );
  copyFileSync(root('apps/web/public/sw.js'), join(dir, 'sw.js'));
  return dir;
}

describe('deploy/web/sw-shell.mjs writes the build into the service worker (KBC-208 FR-1)', () => {
  it('lists every script, style, font, icon and the manifest; never maps, pictures or the API', () => {
    const app = built();
    execFileSync(process.execPath, [root('deploy/web/sw-shell.mjs'), app]);
    const worker = readFileSync(join(app, 'sw.js'), 'utf8');
    expect(worker).toContain("const BUILD = 'abc123def456';");
    const files = JSON.parse(
      /const SHELL_FILES = (\[[^\]]*\]);/.exec(worker)?.[1] ?? '[]',
    ) as string[];
    expect(files).toEqual([
      '/chunk-WXYZ9876.js',
      '/fonts/inter.woff2',
      '/icons/icon-192.png',
      '/main-ABCD1234.js',
      '/manifest.webmanifest',
      '/styles-EFGH5678.css',
    ]);
    expect(files.some((path) => path.startsWith('/api/'))).toBe(false);
  });

  it('the worker in public/ keeps nothing of the server (NFR-3)', () => {
    const worker = readFileSync(root('apps/web/public/sw.js'), 'utf8');
    expect(worker).toContain("!url.pathname.startsWith('/api/')");
    expect(worker).toContain("url.pathname !== '/health'");
  });
});
