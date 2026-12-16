import type { Locator, Page } from '@playwright/test';
import type { Feature } from '@kb-chat/contracts';
import {
  expect,
  invite,
  ownerApi,
  pageWith,
  test,
  uniqueEmail,
} from './fixtures.js';
import { aCollectionInVault } from './media-helpers.js';
import { chooseCollectionSlug, signOut } from './shell-helpers.js';
import {
  closeLesson,
  lessonOf,
  mapOf,
  sendHandout,
  setGoal,
} from './study-helpers.js';

/*
 * KBC-208 on a phone: the app installs (a valid manifest, an active service worker), opens with
 * no network already signed in, today's review answered offline waits for the network and is
 * sent when it comes back; "Sair" warns about answers still waiting; the service worker keeps no
 * answer of the API. The stub agent writes everything: no model, nothing paid.
 */

const FEATURES: Feature[] = ['search', 'research', 'media', 'media-upload'];

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-208/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
    fullPage: true,
  });

const today = (study: Locator) =>
  study.getByRole('region', { name: 'Revisão de hoje' });

async function dueIn(study: Locator): Promise<number> {
  const text =
    (await today(study).locator('.review-count').textContent()) ?? '';
  return Number(/(\d+) cart/u.exec(text)?.[1] ?? 0);
}

/** Every URL the app's caches hold (NFR-3). */
const cachedUrls = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) urls.push(request.url);
    }
    return urls;
  });

/** A student on a phone, with the app's service worker on. */
async function phoneStudent(
  browser: Parameters<typeof pageWith>[0],
  viewport: { width: number; height: number } | null,
): Promise<{ page: Page; topic: string }> {
  const owner = await ownerApi();
  const topic = await aCollectionInVault(owner);
  const email = uniqueEmail('celular');
  await invite(owner, email, { topics: [topic], features: FEATURES });
  await owner.dispose();
  const page = await pageWith(browser, email, {
    viewport,
    serviceWorkers: 'allow',
  });
  await page.goto('/');
  await chooseCollectionSlug(page, topic);
  return { page, topic };
}

test('AC-1, AC-2, AC-6, NFR-1, NFR-3: installable, opens offline signed in, review answered offline is sent when the network returns', async ({
  browser,
  viewport,
}) => {
  test.skip((viewport?.width ?? 0) > 500, 'a phone (390 px) flow');
  test.setTimeout(240_000);
  const { page, topic } = await phoneStudent(browser, viewport);

  // AC-1: a valid manifest and an active service worker.
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = (await (
    await page.request.get(href ?? '/manifest.webmanifest')
  ).json()) as {
    name: string;
    display: string;
    start_url: string;
    icons: { sizes: string }[];
  };
  expect(manifest).toMatchObject({ display: 'standalone', start_url: '/' });
  expect(manifest.icons.map((icon) => icon.sizes)).toEqual(
    expect.arrayContaining(['192x192', '512x512']),
  );
  const active = await page.evaluate(
    async () => (await navigator.serviceWorker.ready).active?.state,
  );
  expect(active).toBe('activated');

  // Cards for today: a lesson closed.
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  const study = await setGoal(page, topic);
  const lesson = await lessonOf(study, page, 'Glicólise');
  await closeLesson(page, lesson);
  await expect(today(study).getByText(/cartões, cerca de/u)).toBeVisible();
  const due = await dueIn(study);
  expect(due).toBeGreaterThan(2);

  // Today's review opened once with the network: the queue is kept on the device.
  await today(study).getByRole('button', { name: 'Revisar agora' }).click();
  const review = page.locator('app-study-review');
  await expect(review.locator('.progress')).toHaveText(`Faltam ${due} cartões`);
  // Every file of the page went through the worker once: reload so it keeps them.
  await page.reload();
  await expect(page.locator('app-study-page')).toBeVisible();

  // NFR-1, AC-1: no network; the app opens signed in, on today's review kept on the device.
  await page.context().setOffline(true);
  const started = Date.now();
  await page.reload();
  const offline = page.locator('app-study-review');
  await expect(
    offline.getByText('Sem rede: revisando a fila guardada'),
  ).toBeVisible();
  expect(Date.now() - started).toBeLessThan(5_000);
  await shot(page, 'phone-offline-review');

  // AC-2: answers given offline wait for the network.
  const answered = due - 1;
  for (let n = 0; n < answered; n += 1) {
    await offline
      .getByRole('button', {
        name: /Mostrar resposta|Ver resposta sem corrigir/u,
      })
      .click();
    await offline.getByRole('button', { name: 'Bom' }).click();
  }
  await expect(
    offline.getByText(`${answered} respostas esperando a rede`),
  ).toBeVisible();
  await shot(page, 'phone-waiting');

  // AC-6: "Sair" warns that the answers would be lost; staying keeps them.
  const warned = new Promise<string>((resolve) =>
    page.once('dialog', (dialog) => {
      resolve(dialog.message());
      void dialog.dismiss();
    }),
  );
  await signOut(page);
  expect(await warned).toContain(
    `${answered} respostas de revisão ainda não foram enviadas`,
  );
  await page.keyboard.press('Escape');

  // NFR-3: the worker keeps the page and its files, never an answer of the API.
  const kept = await cachedUrls(page);
  expect(kept.length).toBeGreaterThan(0);
  expect(
    kept.filter((url) => new URL(url).pathname.startsWith('/api/')),
  ).toEqual([]);

  // AC-2: the network returns; the answers reach the server and leave today's count.
  await page.context().setOffline(false);
  await expect(page.getByText(/respostas? esperando a rede/u)).toHaveCount(0, {
    timeout: 15_000,
  });
  await page.goto(`/acervos/${topic}/estudar`);
  const back = page.locator('app-study-page');
  await expect.poll(() => dueIn(back), { timeout: 15_000 }).toBe(1);
});

test('AC-3: "Ouvir esta aula" shows the cost, plays in the app player and, opened again, plays with no new charge', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic } = await phoneStudent(browser, viewport);
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  const study = await setGoal(page, topic);
  const lesson = await lessonOf(study, page, 'Glicólise');
  const audio = lesson.locator('app-lesson-audio');
  await expect(
    audio.getByText(/Gerar o áudio desta aula custa até US\$/u),
  ).toBeVisible();
  await shot(page, 'lesson-audio-cost');
  const made = page.waitForResponse(
    (response) =>
      response.url().endsWith('/lessons/glicolise/audio') &&
      response.request().method() === 'POST',
  );
  await audio.getByRole('button', { name: 'Gerar o áudio e ouvir' }).click();
  expect((await made).status()).toBe(200);
  const player = page.locator('app-mini-player');
  await expect(player.getByRole('link', { name: 'Glicólise' })).toBeVisible();
  await shot(page, 'lesson-audio-playing');

  // Opened again: ready, no new request to make it.
  await page.reload();
  const again = await lessonOf(
    page.locator('app-study-page'),
    page,
    'Glicólise',
  );
  let makes = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/audio'))
      makes += 1;
  });
  await again
    .locator('app-lesson-audio')
    .getByRole('button', { name: /Ouvir|Tocando no player/u })
    .click();
  await expect(page.locator('app-mini-player')).toBeVisible();
  expect(makes).toBe(0);
});
