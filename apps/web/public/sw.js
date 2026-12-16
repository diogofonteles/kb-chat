/*
 * The app's service worker (KBC-208 FR-1, ADR 0043 §15). It keeps the shell, so the installed
 * app opens with no network after one visit: on install it keeps the page and every file of the
 * build (the list below, written by deploy/web/sw-shell.mjs after the build; empty in
 * development, where only what passes through is kept). Afterwards it answers network first and
 * falls back to the kept copy. It never keeps an answer of the server (`/api/`, `/health`):
 * today's review queue is kept by the page itself, in IndexedDB, for its person (NFR-3).
 */
const BUILD = 'dev';
const SHELL_FILES = [];
/** One cache per build: a new deploy drops the old bundles (activate). */
const SHELL = `kbchat-shell-${BUILD}`;
/** Every navigation falls back to the one page of the app. */
const PAGE = '/';

/** What may be kept: a GET of this origin that is not the server's nor this worker. */
function keepable(request, origin) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  return (
    url.origin === origin &&
    !url.pathname.startsWith('/api/') &&
    url.pathname !== '/health' &&
    url.pathname !== '/sw.js'
  );
}

/** Kept apart from the answer: a full storage never turns a good answer into an error. */
function keep(key, answer) {
  if (answer.status !== 200 || answer.type !== 'basic')
    return Promise.resolve();
  const copy = answer.clone();
  return caches
    .open(SHELL)
    .then((cache) => cache.put(key, copy))
    .catch(() => undefined);
}

async function networkFirst(event, key) {
  try {
    const answer = await fetch(event.request);
    event.waitUntil(keep(key, answer));
    return answer;
  } catch (error) {
    const kept = await caches.match(key);
    if (kept) return kept;
    throw error;
  }
}

/** The page and the build's files; one that fails is fetched again when it is used. */
async function precache() {
  const cache = await caches.open(SHELL);
  await Promise.allSettled(
    [PAGE, ...SHELL_FILES].map((path) => cache.add(path)),
  );
}

{
  self.addEventListener('install', (event) => {
    event.waitUntil(precache().then(() => self.skipWaiting()));
  });
  self.addEventListener('activate', (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((name) => name.startsWith('kbchat-') && name !== SHELL)
              .map((name) => caches.delete(name)),
          ),
        )
        .then(() => self.clients.claim()),
    );
  });
  self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (!keepable(request, self.location.origin)) return;
    const key = request.mode === 'navigate' ? PAGE : request;
    event.respondWith(networkFirst(event, key));
  });
}
