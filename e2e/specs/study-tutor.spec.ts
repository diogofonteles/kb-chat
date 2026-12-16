import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { mapOf, sendHandout, setGoal, student } from './study-helpers.js';

/*
 * KBC-204: the tutor beside a lesson (a sheet on a phone). A wrong attempt gets a hint, the
 * solution comes when asked, research and tutor share the conversation with their mode on
 * screen, and "Já sei isso" proves the subject (AC-5) or, with one wrong answer, marks nothing
 * (AC-6). The stub agent writes everything: no model, nothing paid.
 */

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-204/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
    fullPage: true,
  });

async function openTutor(page: Page, lesson: Locator): Promise<Locator> {
  await lesson.getByRole('button', { name: 'Conversar com o tutor' }).click();
  const tutor = page.locator('app-study-tutor');
  await expect(tutor.getByRole('heading', { name: /Tutor/ })).toBeVisible();
  return tutor;
}

async function say(tutor: Locator, text: string): Promise<void> {
  await tutor.getByLabel('Sua tentativa ou pergunta').fill(text);
  await tutor.getByRole('button', { name: 'Enviar' }).click();
  await expect(tutor.getByLabel('Sua tentativa ou pergunta')).toBeEnabled();
}

const lastMessage = (tutor: Locator) => tutor.locator('.message').last();

/** The path's entries as the API reads them for the person. */
async function pathOf(page: Page, topic: string) {
  const state = await page.request.get(
    `/api/v1/topics/${encodeURIComponent(topic)}/study`,
  );
  const body = (await state.json()) as {
    path: { items: { node: string; known: boolean }[] } | null;
  };
  return body.path?.items ?? [];
}

async function ready(
  browser: Parameters<typeof student>[0],
  viewport: Parameters<typeof student>[1],
  who: string,
) {
  const { page, topic } = await student(browser, viewport, who);
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  const study = await setGoal(page, topic);
  const path = study.getByRole('region', { name: 'Percurso' });
  await path.getByRole('button', { name: 'Montar percurso' }).click();
  await expect(path.getByText('Baseado no mapa do acervo')).toBeVisible();
  // With a path, its entries open the lessons.
  await path
    .getByRole('listitem')
    .filter({ hasText: 'Glicólise' })
    .getByRole('button', { name: /^Glicólise/u })
    .click();
  const lesson = page.locator('app-study-lesson');
  await lesson.getByRole('button', { name: 'Gerar aula' }).click();
  await expect(lesson.locator('app-study-activities')).toBeVisible({
    timeout: 30_000,
  });
  return { page, topic, lesson };
}

test('AC-1, AC-2, BR-6, AC-5: a hint, the solution on asking, research in the same conversation, and "Já sei isso" proved', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic, lesson } = await ready(browser, viewport, 'tutor');
  const tutor = await openTutor(page, lesson);

  // AC-1: a wrong attempt gets a hint, not the solution.
  await say(tutor, 'O saldo é 4');
  await expect(
    lastMessage(tutor).getByText('Pista', { exact: true }),
  ).toBeVisible();
  await expect(lastMessage(tutor)).toContainText('confira quantos ATP');
  await expect(lastMessage(tutor)).not.toContainText('Solução comentada');

  // AC-2: asked, the commented solution with its source.
  await tutor.getByRole('button', { name: 'Mostrar a solução' }).click();
  await expect(lastMessage(tutor)).toContainText('Solução comentada');
  await expect(lastMessage(tutor).locator('a').first()).toBeVisible();

  // BR-6: research in the same conversation, its mode on screen.
  await tutor.getByRole('radio', { name: 'Pesquisa' }).check();
  await say(tutor, 'Onde acontece a glicólise?');
  await expect(lastMessage(tutor).locator('.mode-name')).toHaveText('Pesquisa');
  await shot(page, 'tutor');

  // AC-5: three right answers: mastered, and the path counts it known.
  await tutor.getByRole('button', { name: 'Já sei isso' }).click();
  await expect(tutor.getByText(/Verificação: pergunta 1 de 3/)).toBeVisible();
  for (const answer of ['2', '4', '10']) await say(tutor, answer);
  await expect(tutor.getByText('Dominado', { exact: true })).toBeVisible();
  await expect(lastMessage(tutor)).toContainText('marcado como dominado');
  await expect(tutor.getByRole('button', { name: 'Já sei isso' })).toHaveCount(
    0,
  );
  await shot(page, 'tutor-mastered');
  const items = await pathOf(page, topic);
  expect(items.find((item) => item.node === 'glicolise')?.known).toBe(true);
});

test('AC-6: one wrong answer in "Já sei isso" marks nothing and the lesson goes on', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic, lesson } = await ready(browser, viewport, 'tutorerro');
  const tutor = await openTutor(page, lesson);
  await tutor.getByRole('button', { name: 'Já sei isso' }).click();
  await expect(tutor.getByText(/Verificação: pergunta 1 de 3/)).toBeVisible();
  await say(tutor, '2');
  await say(tutor, '7');
  await expect(lastMessage(tutor)).toContainText('vamos continuar a aula');
  await expect(tutor.getByText('Dominado', { exact: true })).toHaveCount(0);
  await expect(
    tutor.getByRole('button', { name: 'Já sei isso' }),
  ).toBeVisible();
  const items = await pathOf(page, topic);
  expect(items.find((item) => item.node === 'glicolise')?.known).toBe(false);
  await shot(page, 'tutor-check-failed');
  // The lesson is still there to go on with; closing gives the focus back to the button.
  const phone = (page.viewportSize()?.width ?? 0) < 1024;
  await tutor
    .getByRole('button', { name: phone ? 'Fechar' : 'Fechar o tutor' })
    .click();
  await expect(page.locator('app-study-tutor')).toHaveCount(0);
  await expect(lesson.locator('app-study-activities')).toBeVisible();
  if (!phone)
    await expect(
      lesson.getByRole('button', { name: 'Conversar com o tutor' }),
    ).toBeFocused();
});
