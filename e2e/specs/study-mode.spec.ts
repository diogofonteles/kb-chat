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
 * KBC-200: study mode's walking skeleton. A student sends a 40-page handout through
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

/** The collection map: "Glicólise" on the handout, "Lipídios" with nothing yet (AC-4). */
async function mapOf(topic: string, handout: string): Promise<void> {
  const owner = await ownerApi();
  const seeded = await owner.post('/api/e2e/study/map', {
    headers: CSRF,
    data: {
      topic,
      subjects: [
        { id: 'glicolise', name: 'Glicólise', docs: [handout] },
        { id: 'lipidios', name: 'Lipídios', docs: [] },
      ],
    },
  });
  expect(seeded.status()).toBe(204);
  await owner.dispose();
}

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-200/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
  });

test('AC-1, AC-2, AC-3, AC-5, AC-7, AC-4: goal, the first subject’s cited lesson, closing it and coming back', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(150_000);
  const { page, topic } = await student(browser, viewport);
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);

  // AC-1: "Estudar este acervo" opens the goal's questions (from the library on a desktop).
  if ((viewport?.width ?? 1440) >= 1024) {
    const side = await library(page);
    await side.getByRole('link', { name: 'Estudar este acervo' }).click();
  } else await page.goto(`/acervos/${topic}/estudar`);
  const study = page.locator('app-study-page');
  await expect(
    study.getByRole('heading', { name: /Estudar/ }).first(),
  ).toBeVisible();
  await study
    .getByLabel('Para que você quer estudar este acervo?')
    .fill('passar na prova de Bioquímica');
  await study.getByLabel('Até quando?').fill('prova em março');
  await study.getByRole('button', { name: 'Propor metas' }).click();
  const goals = study.getByRole('group', {
    name: 'Quando aprender, vou conseguir…',
  });
  await expect(goals.getByRole('textbox')).toHaveCount(3);
  await goals
    .getByRole('textbox', { name: 'Meta 3' })
    .fill('Vou conseguir calcular o saldo de ATP da glicólise');
  await shot(page, 'goal-card');
  await goals.getByRole('button', { name: 'Confirmar metas' }).click();

  // AC-2: the map's subjects, and one next activity with its reason.
  const next = study.getByRole('region', { name: 'Próxima atividade' });
  await expect(next.getByText('Glicólise')).toBeVisible();
  await expect(next.getByText('É o primeiro assunto a estudar.')).toBeVisible();
  const subjects = study.getByRole('region', { name: 'Assuntos' });
  await expect(subjects.getByRole('button')).toHaveText([
    'Glicólise',
    'Lipídios',
  ]);
  // The kept goal card; the progress panel (KBC-205) repeats each line under "Progresso".
  await expect(
    study
      .getByRole('region', { name: 'Suas metas' })
      .getByText('Vou conseguir calcular o saldo de ATP da glicólise'),
  ).toBeVisible();
  await shot(page, 'study-home');

  // AC-3: the lesson cites by page; the tutor's explanation stands apart, uncited.
  await next.getByRole('button', { name: 'Estudar agora' }).click();
  const lesson = page.locator('app-study-lesson');
  await lesson.getByRole('button', { name: 'Gerar aula' }).click();
  const citation = lesson
    .getByRole('link', { name: /^Fonte 1: .*, p\. 12$/ })
    .first();
  await expect(citation).toBeVisible({ timeout: 30_000 });
  const tutor = lesson.locator('.answer blockquote');
  await expect(tutor).toContainText('Explicação do tutor:');
  await expect(tutor.locator('a.cite')).toHaveCount(0);
  await expect(
    lesson.getByRole('region', { name: 'Fontes da aula' }),
  ).toContainText('p. 12');
  await shot(page, 'lesson');
  await citation.click();
  await expect(page.getByText('Citado em p. 12').last()).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Ver original' }).last(),
  ).toHaveAttribute('href', /\/original#page=12$/);
  await shot(page, 'lesson-source');
  await page.keyboard.press('Escape');

  // AC-5: closing it keeps where the student stopped and the next step.
  await lesson
    .getByLabel('Em poucas linhas, o que você aprendeu?')
    .fill('A glicose vira duas moléculas de piruvato, com saldo de 2 ATP.');
  await lesson.getByRole('button', { name: 'Concluir aula' }).click();
  await expect(lesson.getByText('Comentário do tutor')).toBeVisible();
  await expect(lesson.getByText('Estudar Lipídios')).toBeVisible();

  await page.reload();
  await expect(study.getByText('Você parou em Glicólise')).toBeVisible();
  await expect(study.getByText('Estudar Lipídios')).toBeVisible();
  await expect(
    next.getByText('É o assunto seguinte ao que você estudou por último.'),
  ).toBeVisible();
  await expect(
    subjects.getByRole('button', { name: /Glicólise/ }),
  ).toContainText('estudado');
  await shot(page, 'resume');

  // AC-7: the kept lesson opens again with nothing to generate.
  await subjects.getByRole('button', { name: /Glicólise/ }).click();
  await expect(citation).toBeVisible();
  await expect(lesson.getByRole('button', { name: 'Gerar aula' })).toHaveCount(
    0,
  );
  await lesson.getByRole('button', { name: 'Assuntos' }).click();

  // AC-4: a subject with no material says what is missing; nothing to generate.
  await subjects.getByRole('button', { name: 'Lipídios' }).click();
  await expect(
    lesson.getByText('Ainda não há material para esta aula'),
  ).toBeVisible();
  await expect(lesson.getByText('falta consultar')).toBeVisible();
  await expect(lesson.getByRole('button', { name: 'Gerar aula' })).toHaveCount(
    0,
  );
});
