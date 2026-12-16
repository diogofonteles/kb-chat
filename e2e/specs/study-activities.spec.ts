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
 * KBC-202: a lesson's worked example, the exercise with steps missing, an answer the tutor
 * corrects with its source and page, "explique de outro jeito", and the interleaved list,
 * offered only once two related subjects were studied. The stub agent writes everything: no
 * model, nothing paid.
 */

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-202/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
    fullPage: true,
  });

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
  const correction = open.getByRole('region', { name: 'Correção do tutor' });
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
  await closeLesson(page, lesson);

  // AC-5: one subject studied: no interleaved list.
  await expect(
    study.getByRole('heading', { name: 'Lista intercalada' }),
  ).toHaveCount(0);

  // FR-4: two related subjects studied: the list is offered and its exercises answered.
  lesson = await lessonOf(study, page, 'Ciclo de Krebs');
  await closeLesson(page, lesson);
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
