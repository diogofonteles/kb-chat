import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Locator, Page } from '@playwright/test';
import {
  expect,
  invite,
  ownerApi,
  pageWith,
  test,
  uniqueEmail,
} from './fixtures.js';
import { aCollectionInVault } from './media-helpers.js';
import { chooseCollectionSlug } from './shell-helpers.js';
import { mapOf, sendHandout } from './study-helpers.js';

/*
 * KBC-207: "Meu curso". A curriculum PDF read by the stub model gives the disciplines with
 * the status proposed by the semester the person is in, confirmed before saving (AC-1); two
 * exams in the same week and weights 2:1 split the week's time and both are covered (AC-3).
 * No model, nothing paid.
 */

const MATRIZ = join(
  import.meta.dirname,
  '../../apps/api/test/fixtures/course/matriz.pdf',
);

type Viewport = { width: number; height: number } | null;

const shot = async (page: Page, part: Locator, name: string) => {
  await part.scrollIntoViewIfNeeded();
  await part.screenshot({
    path: `../work/KBC-207/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
  });
};

/** A student who sees the collections given, with study mode. */
async function student(
  browser: Browser,
  viewport: Viewport,
  topics: string[],
): Promise<Page> {
  const owner = await ownerApi();
  const email = uniqueEmail('curso');
  await invite(owner, email, {
    topics,
    features: ['search', 'research', 'media', 'media-upload'],
  });
  await owner.dispose();
  const page = await pageWith(browser, email, { viewport });
  await page.goto('/');
  return page;
}

/** A date `days` from today, as the date input takes it. */
function inDays(days: number): string {
  const day = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/**
 * Days from today to a weekday (1 Monday … 7 Sunday) of the week after next: far enough that
 * the deadlines have time to spare this week, so the week is split by weight alone (AC-3).
 */
function weekAfterNext(weekday: number): number {
  const today = new Date().getDay() || 7;
  return 7 - today + 7 + weekday;
}

const summaryOf = (editor: Locator, name: string) =>
  editor.locator('summary').filter({ hasText: name });

test('AC-1: a curriculum PDF and the 4th semester give the disciplines with their status to confirm', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(120_000);
  const owner = await ownerApi();
  const topic = await aCollectionInVault(owner);
  await owner.dispose();
  const page = await student(browser, viewport, [topic]);
  await page.goto('/estudar');
  const course = page.locator('app-course-page');
  await expect(
    course.getByRole('heading', { name: 'Meu curso' }),
  ).toBeVisible();
  await course.getByLabel('Em que semestre você está?').fill('4');
  await course.getByLabel('Em que semestre você está?').blur();
  await course.getByLabel(/PDF da matriz/).setInputFiles({
    name: 'matriz.pdf',
    mimeType: 'application/pdf',
    buffer: readFileSync(MATRIZ),
  });
  await expect(course.getByText(/1 página\./)).toBeVisible();
  await expect(course.getByText(/custa até US\$/)).toBeVisible();
  await shot(page, course.locator('app-course-import'), 'course-import');
  await course.getByRole('button', { name: 'Ler as disciplinas' }).click();
  const editor = course.locator('app-course-editor');
  await expect(
    editor.getByRole('heading', { name: 'Confira a sua grade' }),
  ).toBeVisible();
  await expect(summaryOf(editor, 'Bioquímica').first()).toContainText(
    '1º sem. · Concluída',
  );
  await expect(summaryOf(editor, 'Bromatologia')).toContainText('Cursando');
  await expect(summaryOf(editor, 'Nutrição Clínica')).toContainText('Futura');
  // The person can change a status before saving.
  await summaryOf(editor, 'Saúde Coletiva').click();
  await shot(page, editor, 'course-confirm');
  // What the person sees on screen with one discipline open: a tall editor's element capture
  // stitches the fixed header and tab bar into the middle of the picture.
  await summaryOf(editor, 'Saúde Coletiva').scrollIntoViewIfNeeded();
  await page.screenshot({
    path: `../work/KBC-207/evidence/course-discipline-${page.viewportSize()?.width ?? 0}.png`,
  });
  await editor.getByRole('button', { name: 'Salvar grade' }).click();
  const grid = course.getByRole('region', { name: 'A grade' });
  await expect(grid).toBeVisible();
  const clinical = grid
    .locator('.discipline-row')
    .filter({ hasText: 'Nutrição Clínica' });
  await expect(clinical).toContainText('Base: Bioquímica, Fisiologia');
  const biochemistry = grid
    .locator('.discipline-row')
    .filter({ hasText: /^\s*Bioquímica\s*Concluída/u });
  await expect(
    biochemistry.getByRole('button', { name: 'Revisar esta disciplina' }),
  ).toBeVisible();
  await shot(page, grid, 'course-grid');
});

test('AC-3: two exams in the same week and weights 2:1 split the time, and both are covered', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(240_000);
  const owner = await ownerApi();
  const first = await aCollectionInVault(owner);
  const second = await aCollectionInVault(owner);
  await owner.dispose();
  const page = await student(browser, viewport, [first, second]);
  for (const topic of [first, second]) {
    await chooseCollectionSlug(page, topic);
    await mapOf(topic, await sendHandout(page, topic));
  }
  await page.goto('/estudar');
  const course = page.locator('app-course-page');
  await course.getByRole('button', { name: 'Digitar a grade' }).click();
  const editor = course.locator('app-course-editor');
  const disciplines = [
    { name: 'Bioquímica', topic: first, weight: '2', days: weekAfterNext(2) },
    { name: 'Fisiologia', topic: second, weight: '1', days: weekAfterNext(3) },
  ];
  for (const one of disciplines) {
    await editor.getByRole('button', { name: 'Adicionar disciplina' }).click();
    const opened = editor.locator('details.discipline').last();
    await opened.getByLabel('Nome', { exact: true }).fill(one.name);
    await opened.getByLabel('Nome', { exact: true }).blur();
    await opened.getByLabel('Acervo onde você estuda').selectOption(one.topic);
    await opened.getByLabel('Peso no plano').selectOption(one.weight);
    await opened
      .getByRole('button', { name: 'Adicionar prova ou entrega' })
      .click();
    await opened.getByLabel('Data').fill(inDays(one.days));
    await opened.getByLabel('Data').blur();
  }
  await editor.getByRole('button', { name: 'Adicionar horário' }).click();
  for (const day of ['Sáb', 'Dom'])
    await editor.getByRole('checkbox', { name: day, exact: true }).check();
  await editor.getByRole('button', { name: 'Salvar grade' }).click();
  const plan = course.getByRole('region', { name: 'Estudar agora' });
  await expect(
    plan.getByText('420 min disponíveis nesta semana.'),
  ).toBeVisible();
  const goals = plan.locator('.goals li');
  await expect(goals.filter({ hasText: 'Bioquímica' })).toContainText(
    '280 min',
  );
  await expect(goals.filter({ hasText: 'Fisiologia' })).toContainText(
    '140 min',
  );
  await expect(plan.getByText(/: coberta/u)).toHaveCount(2);
  await expect(plan.getByRole('link', { name: 'Começar' })).toBeVisible();
  await shot(page, plan, 'course-plan');
});
