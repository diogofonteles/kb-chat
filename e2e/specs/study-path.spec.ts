import type { Browser, Page } from '@playwright/test';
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
 * KBC-201: the study path, on top of KBC-200's skeleton (helpers copied from study-mode.spec). A student sends a 40-page handout through
 * "Adicionar conteúdo" (the fake Mac converts it with page markers), the collection gets a
 * map (written as tools/kb-map would), and the student sets a goal, studies the first subject
 * in a lesson cited by page, closes it and comes back to where they stopped. The stub agent
 * writes everything: no model, nothing paid.
 */

const FEATURES: Feature[] = ['search', 'research', 'media', 'media-upload'];
const FILES = 'input[type="file"]:not(.folder-input)';

type Viewport = { width: number; height: number } | null;

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

async function student(
  browser: Browser,
  viewport: Viewport,
): Promise<{ page: Page; topic: string }> {
  const owner = await ownerApi();
  const topic = await aCollectionInVault(owner);
  const email = uniqueEmail('estudo');
  await invite(owner, email, { topics: [topic], features: FEATURES });
  await owner.dispose();
  const page = await pageWith(browser, email, { viewport });
  await page.goto('/');
  await chooseCollectionSlug(page, topic);
  return { page, topic };
}

/** The handout through the page, converted by the fake Mac; its document id in the vault. */
async function sendHandout(page: Page, topic: string): Promise<string> {
  const name = `Bioquimica paginas ${uniqueTag()}`;
  const side = await library(page);
  await side.getByRole('link', { name: 'Adicionar conteúdo' }).click();
  const add = page.locator('app-add-content-page');
  await add.locator(FILES).setInputFiles({
    name: `${name}.pdf`,
    mimeType: 'application/pdf',
    buffer: Buffer.from(`%PDF-1.4 ${name}`),
  });
  await add.getByRole('button', { name: 'Incluir 1 item' }).click();
  const ready = add
    .getByRole('region', { name: 'Documentos em processamento' })
    .getByRole('listitem')
    .filter({ hasText: `${name}.pdf` })
    .getByText('Pronto');
  const owner = await ownerApi();
  await expect
    .poll(
      async () => {
        await owner.post('/api/e2e/doc-ingest/run', {
          headers: CSRF,
          data: { topic },
        });
        return ready.count();
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  await owner.dispose();
  return `raw/articles/${slugOf(name)}.md`;
}

/** The collection map with these subjects (written as tools/kb-map would). */
async function mapOf(
  topic: string,
  subjects: { id: string; name: string; docs: string[] }[],
): Promise<void> {
  const owner = await ownerApi();
  const seeded = await owner.post('/api/e2e/study/map', {
    headers: CSRF,
    data: { topic, subjects },
  });
  expect(seeded.status()).toBe(204);
  await owner.dispose();
}

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-201/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
  });

const SUBJECTS = [
  { id: 'enzimas', name: 'Enzimas', docs: [] },
  { id: 'bioenergetica', name: 'Bioenergética', docs: [] },
  { id: 'glicolise', name: 'Glicólise', docs: [] },
];

test('AC-2, AC-3, AC-5, AC-6, AC-7, FR-4: a path from the map, edited, made again, and the collection’s changes accepted', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(150_000);
  const { page, topic } = await student(browser, viewport);
  await mapOf(topic, SUBJECTS);
  await page.goto(`/acervos/${topic}/estudar`);
  const study = page.locator('app-study-page');
  await study
    .getByLabel('Para que você quer estudar este acervo?')
    .fill('passar na prova de Bioquímica');
  await study.getByRole('button', { name: 'Propor metas' }).click();
  await study.getByRole('button', { name: 'Confirmar metas' }).click();

  // FR-1: the person's AI makes the path, after saying who pays.
  const path = study.getByRole('region', { name: 'Percurso' });
  await expect(path.locator('.payer')).toBeVisible();
  await path.getByRole('button', { name: 'Montar percurso' }).click();
  await expect(path.getByText('Baseado no mapa do acervo')).toBeVisible();
  const items = path.getByRole('listitem');
  await expect(items).toHaveCount(3);
  // AC-3: each subject needs the one before it (the stub chains them).
  const glicolise = items.filter({ hasText: 'Glicólise' });
  await expect(glicolise.getByText('Enzimas')).toBeVisible();
  await expect(glicolise.getByText('bloqueado')).toBeVisible();
  const next = study.getByRole('region', { name: 'Próxima atividade' });
  await expect(next.getByText('Bioenergética')).toBeVisible();
  await shot(page, 'path');

  // FR-4: "já sei" unlocks the next one.
  await path.getByRole('button', { name: 'Mudar Bioenergética' }).click();
  await path.getByRole('button', { name: 'Já sei' }).click();
  await expect(next.getByText('Enzimas')).toBeVisible();
  await expect(
    next.getByText('Você já estudou ou já sabe o que ele pede antes.'),
  ).toBeVisible();

  // AC-5: a need that closes a cycle is refused with the explanation.
  await path
    .getByRole('group', { name: 'Precisa de' })
    .getByRole('checkbox', { name: 'Glicólise' })
    .check();
  await expect(path.getByRole('alert')).toContainText(
    'Bioenergética não pode precisar de Glicólise',
  );
  await shot(page, 'path-cycle');

  // AC-6: a removed subject stays out when the path is made again.
  await path.getByRole('button', { name: 'Mudar Glicólise' }).click();
  await path.getByRole('button', { name: 'Remover' }).click();
  await expect(items).toHaveCount(2);
  await path
    .getByRole('button', { name: 'Gerar de novo (suas mudanças ficam)' })
    .click();
  await expect(
    path.getByRole('button', { name: /Gerar de novo/ }),
  ).toBeEnabled();
  await expect(items).toHaveCount(2);
  await expect(items.filter({ hasText: 'Glicólise' })).toHaveCount(0);

  // AC-7: a new document and a new subject wait for the person.
  const handout = await sendHandout(page, topic);
  await mapOf(topic, [
    ...SUBJECTS,
    { id: 'lipidios', name: 'Lipídios', docs: [handout] },
  ]);
  await page.goto(`/acervos/${topic}/estudar`);
  await expect(
    path.getByText('O acervo mudou desde que o percurso foi montado'),
  ).toBeVisible();
  await expect(items).toHaveCount(2);
  await shot(page, 'path-changes');
  await path.getByRole('button', { name: 'Aceitar' }).click();
  await expect(items).toHaveCount(3);
  await expect(items.last()).toContainText('Lipídios');
  await expect(
    path.getByText('O acervo mudou desde que o percurso foi montado'),
  ).toHaveCount(0);
});
