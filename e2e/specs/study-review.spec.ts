import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import {
  closeLesson,
  lessonOf,
  mapOf,
  sendHandout,
  setGoal,
  student,
} from './study-helpers.js';

/*
 * KBC-203: a closed lesson and a corrected error become review cards with their source; today's
 * review shows a card, its answer and "Ver fonte" at the page, takes a grade, stops part way and
 * keeps the rest due; a card deleted in "Cartões" never comes back. The stub agent writes
 * everything: no model, nothing paid.
 */

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-203/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
    fullPage: true,
  });

const today = (study: Locator) =>
  study.getByRole('region', { name: 'Revisão de hoje' });

/** "N cartões" in the block, as a number. */
async function dueIn(study: Locator): Promise<number> {
  const text =
    (await today(study).locator('.review-count').textContent()) ?? '';
  return Number(/(\d+) cart/u.exec(text)?.[1] ?? 0);
}

test('AC-1, BR-1, FR-2, AC-3, AC-5: cards from the lesson and the error, a review stopped part way, a card deleted for good', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic } = await student(browser, viewport, 'revisao');
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  const study = await setGoal(page, topic);
  await expect(today(study)).toContainText(
    'nascem quando você conclui uma aula',
  );

  // BR-1: a wrong answer the tutor corrects, then the lesson closed.
  const lesson = await lessonOf(study, page, 'Glicólise');
  const open = lesson
    .locator('app-study-activities li')
    .filter({ hasText: 'Explique a conta' });
  await open.getByLabel('Sua resposta').fill('O saldo é de 4 ATP.');
  await open.getByRole('button', { name: 'Corrigir' }).click();
  await expect(
    open.getByRole('region', { name: 'Correção do tutor' }),
  ).toBeVisible({ timeout: 30_000 });
  await closeLesson(page, lesson);

  // AC-1: at most 8 from the lesson, plus the error; each with its source.
  await expect(
    today(study).getByText(/cartões, cerca de \d+ min/u),
  ).toBeVisible();
  const due = await dueIn(study);
  expect(due).toBeGreaterThan(1);
  expect(due).toBeLessThanOrEqual(9);
  await shot(page, 'review-today');

  // FR-2: one card, its answer on asking, "Ver fonte" at the page, a grade.
  await today(study).getByRole('button', { name: 'Revisar agora' }).click();
  const review = page.locator('app-study-review');
  await expect(review.locator('.progress')).toHaveText(`Faltam ${due} cartões`);
  const first = review.locator('article.card');
  const reveal = review.getByRole('button', {
    name: /Mostrar resposta|Ver resposta sem corrigir/u,
  });
  await reveal.click();
  await expect(review.getByRole('heading', { name: 'Resposta' })).toBeVisible();
  await expect(first).not.toContainText('[1@');
  await shot(page, 'review-card');
  await review.getByRole('button', { name: /Ver fonte/u }).click();
  await expect(page.getByText(/Citado em p\./u).last()).toBeVisible();
  await page.keyboard.press('Escape');
  await review.getByRole('button', { name: 'Bom' }).click();
  await expect(review.locator('.progress')).toHaveText(
    `Faltam ${due - 1} cartões`,
  );

  // AC-3: stopping part way leaves the rest due.
  await review.getByRole('button', { name: /Parar por hoje/u }).click();
  await expect(page.locator('app-study-review')).toHaveCount(0);
  await expect.poll(() => dueIn(study)).toBe(due - 1);

  // AC-5: a card deleted never comes back, not even after closing the lesson again.
  await today(study).getByRole('button', { name: 'Cartões' }).click();
  const cards = page.locator('app-study-cards');
  const items = cards.getByRole('listitem');
  // A lesson's card: closing the lesson again must not make it again.
  const lessonCard = items.filter({ hasText: 'Explique com suas palavras' });
  await expect(lessonCard).toHaveCount(1);
  const total = await items.count();
  await lessonCard.getByRole('button', { name: 'Apagar' }).click();
  await lessonCard.getByRole('button', { name: 'Apagar de vez' }).click();
  await expect(cards.getByRole('status')).toHaveText('Cartão apagado.');
  await expect(items).toHaveCount(total - 1);
  await shot(page, 'cards');
  await cards.getByRole('button', { name: '← Voltar' }).click();
  const again = await lessonOf(study, page, 'Glicólise');
  await closeLesson(page, again);
  await today(study).getByRole('button', { name: 'Cartões' }).click();
  await expect(
    page.locator('app-study-cards').getByRole('listitem'),
  ).toHaveCount(total - 1);
  await expect(
    page
      .locator('app-study-cards')
      .getByRole('listitem')
      .filter({ hasText: 'Explique com suas palavras' }),
  ).toHaveCount(0);
});
