import type { Browser, Locator, Page } from '@playwright/test';
import type { Feature } from '@kb-chat/contracts';
import {
  CSRF,
  expect,
  invite,
  ownerApi,
  pageWith,
  uniqueEmail,
} from './fixtures.js';
import { aCollectionInVault, uniqueTag } from './media-helpers.js';
import { chooseCollectionSlug, library } from './shell-helpers.js';

/*
 * Study mode's steps shared by its E2E (KBC-202, KBC-203): a student with a collection, a
 * handout converted by the fake Mac, a map of two related subjects, the goal, a lesson and
 * closing it. The stub agent writes everything: no model, nothing paid.
 */

const FEATURES: Feature[] = ['search', 'research', 'media', 'media-upload'];
const FILES = 'input[type="file"]:not(.folder-input)';

type Viewport = { width: number; height: number } | null;

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

export async function student(
  browser: Browser,
  viewport: Viewport,
  who = 'pratica',
): Promise<{ page: Page; topic: string }> {
  const owner = await ownerApi();
  const topic = await aCollectionInVault(owner);
  const email = uniqueEmail(who);
  await invite(owner, email, { topics: [topic], features: FEATURES });
  await owner.dispose();
  const page = await pageWith(browser, email, { viewport });
  await page.goto('/');
  await chooseCollectionSlug(page, topic);
  return { page, topic };
}

/** The handout through the page, converted by the fake Mac; its document id in the vault. */
export async function sendHandout(page: Page, topic: string): Promise<string> {
  const name = `Bioquimica paginas pratica ${uniqueTag()}`;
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

/** Two related subjects (one parent, BR-6) on the handout. */
export async function mapOf(topic: string, handout: string): Promise<void> {
  const owner = await ownerApi();
  const seeded = await owner.post('/api/e2e/study/map', {
    headers: CSRF,
    data: {
      topic,
      subjects: [
        { id: 'metabolismo', name: 'Metabolismo', docs: [handout] },
        {
          id: 'glicolise',
          name: 'Glicólise',
          parent: 'metabolismo',
          docs: [handout],
        },
        {
          id: 'ciclo-de-krebs',
          name: 'Ciclo de Krebs',
          parent: 'metabolismo',
          docs: [handout],
        },
      ],
    },
  });
  expect(seeded.status()).toBe(204);
  await owner.dispose();
}

export async function setGoal(page: Page, topic: string): Promise<Locator> {
  await page.goto(`/acervos/${topic}/estudar`);
  const study = page.locator('app-study-page');
  await study
    .getByLabel('Para que você quer estudar este acervo?')
    .fill('passar na prova de Bioquímica');
  await study.getByRole('button', { name: 'Propor metas' }).click();
  await study
    .getByRole('group', { name: 'Quando aprender, vou conseguir…' })
    .getByRole('button', { name: 'Confirmar metas' })
    .click();
  await expect(study.getByRole('region', { name: 'Assuntos' })).toBeVisible();
  return study;
}

/** Opens a subject's lesson, generating it when nothing is kept. */
export async function lessonOf(study: Locator, page: Page, name: string) {
  await study
    .getByRole('region', { name: 'Assuntos' })
    .getByRole('button', { name: new RegExp(name, 'u') })
    .click();
  const lesson = page.locator('app-study-lesson');
  const generate = lesson.getByRole('button', { name: 'Gerar aula' });
  const activities = lesson.locator('app-study-activities');
  await expect(generate.or(activities)).toBeVisible();
  if (await generate.isVisible()) await generate.click();
  await expect(activities).toBeVisible({ timeout: 30_000 });
  return lesson;
}

export async function closeLesson(page: Page, lesson: Locator): Promise<void> {
  await lesson
    .getByLabel('Em poucas linhas, o que você aprendeu?')
    .fill('A glicose vira piruvato, com saldo de 2 ATP.');
  await lesson.getByRole('button', { name: 'Concluir aula' }).click();
  await expect(lesson.getByText('Comentário do tutor')).toBeVisible();
  await lesson.getByRole('button', { name: 'Assuntos' }).click();
  await expect(page.locator('app-study-lesson')).toHaveCount(0);
}
