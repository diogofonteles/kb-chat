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
 * KBC-202: a lesson's worked example, the exercise with steps missing, an answer the tutor
 * corrects with its source and page, "explique de outro jeito", and the interleaved list,
 * offered only once two related subjects were studied. The stub agent writes everything: no
 * model, nothing paid.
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
  const email = uniqueEmail('pratica');
  await invite(owner, email, { topics: [topic], features: FEATURES });
  await owner.dispose();
  const page = await pageWith(browser, email, { viewport });
  await page.goto('/');
  await chooseCollectionSlug(page, topic);
  return { page, topic };
}

/** The handout through the page, converted by the fake Mac; its document id in the vault. */
async function sendHandout(page: Page, topic: string): Promise<string> {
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
async function mapOf(topic: string, handout: string): Promise<void> {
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

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-202/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
    fullPage: true,
  });

async function setGoal(page: Page, topic: string): Promise<Locator> {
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
async function lessonOf(study: Locator, page: Page, name: string) {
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

async function close(page: Page, lesson: Locator): Promise<void> {
  await lesson
    .getByLabel('Em poucas linhas, o que você aprendeu?')
    .fill('A glicose vira piruvato, com saldo de 2 ATP.');
  await lesson.getByRole('button', { name: 'Concluir aula' }).click();
  await expect(lesson.getByText('Comentário do tutor')).toBeVisible();
  await lesson.getByRole('button', { name: 'Assuntos' }).click();
  await expect(page.locator('app-study-lesson')).toHaveCount(0);
}

const kinds = (lesson: Locator) => lesson.locator('app-study-activities .kind');

test('AC-1, AC-3, AC-4, AC-5, AC-2: worked example first, a corrected answer, more, and the interleaved list', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic } = await student(browser, viewport);
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  const study = await setGoal(page, topic);

  // AC-1: a new subject starts with the worked example, then the steps missing; no key shown.
  let lesson = await lessonOf(study, page, 'Glicólise');
  await expect(kinds(lesson).nth(0)).toHaveText('Exemplo resolvido');
  await expect(kinds(lesson).nth(1)).toHaveText('Complete os passos');
  await expect(lesson).not.toContainText('Gabarito');
  await expect(lesson).not.toContainText('4 produzidos menos 2 gastos');
  await shot(page, 'lesson-activities');

  // AC-3: a wrong answer gets the grade, the kind of error and the source with its page.
  const open = lesson
    .locator('app-study-activities li')
    .filter({ hasText: 'Explique a conta' });
  await open.getByLabel('Sua resposta').fill('O saldo é de 4 ATP.');
  await open.getByRole('button', { name: 'Corrigir' }).click();
  const correction = open.getByRole('status', { name: 'Correção do tutor' });
  await expect(correction.getByText('Nota 0 de 10')).toBeVisible({
    timeout: 30_000,
  });
  await expect(correction.getByText('Lacuna de conceito')).toBeVisible();
  await expect(
    correction.getByRole('button', { name: /p\. 12/u }),
  ).toBeVisible();
  await shot(page, 'correction');
  await correction.getByRole('button', { name: /p\. 12/u }).click();
  await expect(page.getByText('Citado em p. 12').last()).toBeVisible();
  await page.keyboard.press('Escape');

  // AC-4: "Explique de outro jeito" says who pays first, then adds an explanation.
  const more = lesson.getByRole('region', { name: 'Quer mais?' });
  await expect(more.getByText(/Usa a/u)).toBeVisible();
  const before = await kinds(lesson).count();
  await more.getByRole('button', { name: 'Explique de outro jeito' }).click();
  await expect(kinds(lesson)).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(lesson.getByText(/Outro jeito de ver Glicólise/u)).toBeVisible();
  await close(page, lesson);

  // AC-5: one subject studied: no interleaved list.
  await expect(
    study.getByRole('heading', { name: 'Lista intercalada' }),
  ).toHaveCount(0);

  // FR-4: two related subjects studied: the list is offered and its exercises answered.
  lesson = await lessonOf(study, page, 'Ciclo de Krebs');
  await close(page, lesson);
  const list = study.locator('app-study-interleaved');
  await expect(
    list.getByRole('heading', { name: 'Lista intercalada' }),
  ).toBeVisible();
  await list.getByRole('button', { name: 'Montar lista intercalada' }).click();
  await expect(list.getByLabel('Sua resposta')).toHaveCount(2, {
    timeout: 30_000,
  });
  await expect(list).not.toContainText('energia de ativação');
  await shot(page, 'interleaved');

  // AC-2: a subject already studied starts with a question with no material at hand.
  lesson = await lessonOf(study, page, 'Glicólise');
  await expect(kinds(lesson).nth(0)).toHaveText('Sem consultar o material');
  await shot(page, 'retrieval-first');
});
