#!/usr/bin/env node
// Writes the built app's file list into its service worker (KBC-208 FR-1, ADR 0043 §15), so the
// installed app opens with no network after one visit, and names the worker's cache after the
// build, so a deploy changes sw.js (the browser installs it again) and drops the old bundles.
//   node deploy/web/sw-shell.mjs apps/web/dist/browser
// Runs after version.mjs (the build id is read from version.json). Kept: scripts, styles, fonts,
// icons and the manifest; never source maps, the tutorial's pictures or the worker itself.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const KEPT = /\.(js|css|woff2?|svg|png|ico|webmanifest)$/;
const SKIPPED = /(^|\/)(sw\.js|assets\/)|\.map$/;

/** Every file under `dir`, as a path from the site's root. */
export function filesOf(dir, root = dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return filesOf(path, root);
    return [`/${relative(root, path).split(sep).join('/')}`];
  });
}

/** The paths the worker keeps on install, sorted. */
export const shellOf = (files) =>
  files.filter((path) => KEPT.test(path) && !SKIPPED.test(path)).sort();

/** The worker with its build and file list. */
export function stampWorker(source, build, files) {
  const named = source.replace(
    /const BUILD = '[^']*';/,
    `const BUILD = '${build}';`,
  );
  const listed = named.replace(
    /const SHELL_FILES = \[[^\]]*\];/,
    `const SHELL_FILES = ${JSON.stringify(files)};`,
  );
  if (listed === source || !listed.includes(`'${build}'`))
    throw new Error('sw.js has no BUILD or SHELL_FILES to fill');
  return listed;
}

const [, , dir] = process.argv;
if (dir) {
  const { version } = JSON.parse(
    readFileSync(join(dir, 'version.json'), 'utf8'),
  );
  const files = shellOf(filesOf(dir));
  const worker = join(dir, 'sw.js');
  writeFileSync(
    worker,
    stampWorker(readFileSync(worker, 'utf8'), version, files),
  );
  process.stdout.write(`sw-shell ${version}: ${files.length} files\n`);
}
