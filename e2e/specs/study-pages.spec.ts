import type { Browser, Locator, Page } from '@playwright/test';
import type { Feature } from '@kb-chat/contracts';
import {
  CSRF,
  expect,
  invite,
  ownerApi,
  pageWith,
  test,
  uniqueEmail,
} from './fixtures.js';
import { aCollectionInVault, uniqueTag } from './media-helpers.js';
import { chooseCollectionSlug, library } from './shell-helpers.js';

/*
 * KBC-199: course material sent from "Adicionar conteúdo" is cited by its page. A PDF of 40
 * pages and a photo of the board go in through the app; the E2E server's fake Mac converts
 * them with kb-map's page markers; the stub agent searches, reads and cites "[1@p.12]" (and
 * "[1@p.1]" for the photo). No model, nothing paid.
 */

const FEATURES: Feature[] = ['search', 'research', 'media', 'media-upload'];
const FILES = 'input[type="file"]:not(.folder-input)';

type Viewport = { width: number; height: number } | null;

async function student(
  browser: Browser,
  viewport: Viewport,
): Promise<{ page: Page; topic: string }> {
  const owner = await ownerApi();
  const topic = await aCollectionInVault(owner);
  const email = uniqueEmail('bioquimica');
  await invite(owner, email, { topics: [topic], features: FEATURES });
  await owner.dispose();
  const page = await pageWith(browser, email, { viewport });
  await page.goto('/');
  await chooseCollectionSlug(page, topic);
  return { page, topic };
}

/** The handout and the board's photo, through the page, converted by the fake Mac. */
async function sendMaterial(page: Page, topic: string, tag: string) {
  const side = await library(page);
  await side.getByRole('link', { name: 'Adicionar conteúdo' }).click();
  const add = page.locator('app-add-content-page');
  await add.locator(FILES).setInputFiles([
    {
      name: `Bioquimica paginas ${tag}.pdf`,
      mimeType: 'application/pdf',
      buffer: Buffer.from(`%PDF-1.4 apostila ${tag}`),
    },
    {
      name: `quadro ${tag}.jpg`,
      mimeType: 'image/jpeg',
      buffer: Buffer.from(`foto do quadro ${tag}`),
    },
  ]);
  await add.getByRole('button', { name: 'Incluir 2 itens' }).click();
  // Both uploads may not have arrived when the Mac first looks: it runs until both are ready.
  const rows = [`Bioquimica paginas ${tag}.pdf`, `quadro ${tag}.jpg`].map(
    (name) =>
      add
        .getByRole('region', { name: 'Documentos em processamento' })
        .getByRole('listitem')
        .filter({ hasText: name })
        .getByText('Pronto'),
  );
  const owner = await ownerApi();
  await expect
    .poll(
      async () => {
        await owner.post('/api/e2e/doc-ingest/run', {
          headers: CSRF,
          data: { topic },
        });
        const ready = await Promise.all(rows.map((row) => row.count()));
        return ready.every((count) => count > 0);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await owner.dispose();
}

async function ask(page: Page, question: string): Promise<Locator> {
  await page.goto('/');
  await page.getByLabel('Sua pergunta').fill(question);
  await page.getByRole('button', { name: 'Perguntar' }).click();
  const answer = page.locator('app-research-message').last();
  await expect(answer.getByText(/Resposta gerada por IA/)).toBeVisible({
    timeout: 30_000,
  });
  return answer;
}

/** "Ver original" where the cited source opened: beside the answer, or in the sheet. */
const original = (page: Page): Locator =>
  page.getByRole('link', { name: 'Ver original' }).last();

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-199/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
  });

test('AC-1, AC-3, AC-6: a page of the handout and the photo are cited by page, and "Ver original" opens there', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(120_000);
  const tag = uniqueTag();
  const { page, topic } = await student(browser, viewport);
  await sendMaterial(page, topic, tag);
  const pdfTitle = `Bioquimica paginas ${tag}`;

  // AC-1: "glicólise" is on page 12 of the 40.
  const answer = await ask(page, 'glicólise');
  const citation = answer.getByRole('link', {
    name: `Fonte 1: ${pdfTitle}, p. 12`,
  });
  await expect(citation).toBeVisible();
  await expect(citation).toContainText('p. 12');
  const chip = answer.getByRole('button', { name: new RegExp(pdfTitle) });
  await expect(chip).toContainText('p. 12');
  await shot(page, 'answer-page');

  // AC-3: the citation opens the source on that page, and its original at page 12.
  await citation.click();
  await expect(page.getByText('Citado em p. 12').last()).toBeVisible();
  const link = original(page);
  await expect(link).toHaveAttribute('href', /\/original#page=12$/);
  const served = await page.request.get(
    ((await link.getAttribute('href')) ?? '').replace(/#.*$/, ''),
  );
  expect(served.status()).toBe(200);
  expect(served.headers()['content-type']).toBe('application/pdf');
  await shot(page, 'source-page');
  await page.keyboard.press('Escape');

  // AC-6: the board's photo is one page; its original is the photo itself.
  const second = await ask(page, 'mitocôndria');
  const photo = second.getByRole('link', {
    name: `Fonte 1: quadro ${tag}, p. 1`,
  });
  await expect(photo).toBeVisible();
  await photo.click();
  await expect(page.getByText('Citado em p. 1').last()).toBeVisible();
  const photoLink = original(page);
  const href = (await photoLink.getAttribute('href')) ?? '';
  expect(href).toMatch(/\/original$/);
  const image = await page.request.get(href);
  expect(image.status()).toBe(200);
  expect(image.headers()['content-type']).toBe('image/jpeg');
  await shot(page, 'photo-page');
});

test('AC-5: a link from the web is cited with no page', async ({
  browser,
  viewport,
}) => {
  const { page, topic } = await student(browser, viewport);
  const side = await library(page);
  await side.getByRole('link', { name: 'Adicionar conteúdo' }).click();
  const add = page.locator('app-add-content-page');
  await add.getByRole('button', { name: 'Links', exact: true }).click();
  await add.getByLabel('Endereços').fill(`https://example.org/${uniqueTag()}`);
  await add.getByRole('button', { name: /^Incluir \d+ ite/ }).click();
  const owner = await ownerApi();
  const ran = await owner.post('/api/e2e/doc-ingest/run', {
    headers: CSRF,
    data: { topic },
  });
  expect(ran.status()).toBe(200);
  await owner.dispose();

  // The page's text has no page markers (BR-3): the citation and its source stay as before.
  const answer = await ask(page, 'texto da página');
  await expect(answer.locator('a.cite')).toHaveCount(1);
  await expect(answer.locator('a.cite-page')).toHaveCount(0);
  await expect(answer.locator('.source-pages')).toHaveCount(0);
});
