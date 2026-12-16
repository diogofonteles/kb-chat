/*
 * The app's service worker (KBC-208 FR-1, ADR 0026 §1). It keeps the shell, so the installed
 * app opens with no network: the page and its files (scripts, styles, fonts, icons), network
 * first and the kept copy only when the network fails. It never keeps an answer of the API
 * (NFR-3): today's review queue is kept by the page itself, in IndexedDB, for its person.
 */
const SHELL = 'kbchat-shell-v1';
/** Every navigation falls back to the one page of the app. */
const PAGE = '/';

/** What may be kept: a GET of this origin that is not the API nor this worker. */
function keepable(request, origin) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  return (
    url.origin === origin &&
    !url.pathname.startsWith('/api/') &&
    url.pathname !== '/sw.js'
  );
}

async function networkFirst(request, key) {
  try {
    const answer = await fetch(request);
    if (answer.ok && answer.type === 'basic') {
      const cache = await caches.open(SHELL);
      await cache.put(key, answer.clone());
    }
    return answer;
  } catch (error) {
    const kept = await caches.match(key);
    if (kept) return kept;
    throw error;
  }
}

{
  self.addEventListener('install', () => self.skipWaiting());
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
    event.respondWith(networkFirst(request, key));
  });
}
