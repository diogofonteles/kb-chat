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
 * KBC-206: the plan by time and device. With cards due, a short time on the phone is the
 * review with its estimate (AC-1); with an exam close and an hour at the computer, a full
 * lesson of the exam's next subject (AC-2); five minutes on the phone never asks for a long
 * answer (AC-5); the week's blocks say what fits before the exam (AC-3). No model, nothing paid.
 */

/** The plan section itself: on the phone the page scrolls inside its own container. */
const shot = async (page: Page, plan: Locator, name: string) => {
  await plan.scrollIntoViewIfNeeded();
  await plan.screenshot({
    path: `../work/KBC-206/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
  });
};

const planOf = (study: Locator) =>
  study.getByRole('region', { name: 'Quanto tempo você tem agora?' });

async function choose(plan: Locator, minutes: string, device: string) {
  for (const name of [minutes, device]) {
    const radio = plan.getByRole('radio', { name, exact: true });
    await radio.check();
    await expect(radio).toBeChecked();
  }
}

/** A date `days` from today, as the date input takes it. */
function inDays(days: number): string {
  const day = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

test('AC-1: ten minutes on the phone with cards due is the review, with its time', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic } = await student(browser, viewport, 'planocartoes');
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  const study = await setGoal(page, topic);
  const lesson = await lessonOf(study, page, 'Glicólise');
  await closeLesson(page, lesson);
  const plan = planOf(study);
  await choose(plan, '10 min', 'Celular');
  await expect(plan.locator('.kind')).toContainText(
    /Revisão de cartões\s*·\s*\d+ cartões/u,
  );
  await expect(plan.locator('.estimate')).toHaveText(/Cerca de \d+ min/u);
  await expect(plan.getByText(/Há cartões vencidos/u)).toBeVisible();
  await shot(page, plan, 'plan-review');
  await plan.getByRole('button', { name: 'Começar' }).click();
  await expect(page.locator('app-study-review')).toBeVisible();
});

test('AC-2, AC-3, AC-5: an exam in five days puts its next subject first; five minutes on the phone stays short; the week says what fits', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, topic } = await student(browser, viewport, 'planoprova');
  const handout = await sendHandout(page, topic);
  await mapOf(topic, handout);
  await page.goto(`/acervos/${topic}/estudar`);
  const study = page.locator('app-study-page');
  await study
    .getByLabel('Para que você quer estudar este acervo?')
    .fill('passar na prova de Bioquímica');
  await study.getByLabel('Data da prova (opcional)').fill(inDays(5));
  await study.getByRole('button', { name: 'Propor metas' }).click();
  await study
    .getByRole('group', { name: 'Quando aprender, vou conseguir…' })
    .getByRole('button', { name: 'Confirmar metas' })
    .click();
  const path = study.getByRole('region', { name: 'Percurso' });
  await path.getByRole('button', { name: 'Montar percurso' }).click();
  await expect(path.getByText('Baseado no mapa do acervo')).toBeVisible();
  const plan = planOf(study);

  // AC-5: five minutes on the phone: a quick question, never an exercise or a case.
  await choose(plan, '5 min', 'Celular');
  await expect(plan.locator('.kind')).toContainText(/^\s*Pergunta rápida/u);
  await expect(plan.locator('.kind')).not.toContainText(
    /Exercício|Caso|Aula completa/u,
  );

  // AC-2: an hour at the computer, the exam in five days: a full lesson of its next subject.
  await choose(plan, '60 min', 'Computador');
  await expect(plan.locator('.kind')).toContainText(/^\s*Aula completa/u);
  await expect(plan.getByText(/A prova está perto/u)).toBeVisible();

  // AC-3: the week's blocks, and whether the exam is covered.
  await plan.getByRole('button', { name: 'Editar semana' }).click();
  await plan.getByRole('button', { name: 'Adicionar bloco' }).click();
  await plan.getByRole('button', { name: 'Salvar semana' }).click();
  await expect(plan.getByText(/min disponíveis nesta semana/u)).toBeVisible();
  await expect(
    plan.getByText(/A prova de .+ (continua coberta|não está coberta)/u),
  ).toBeVisible();
  await shot(page, plan, 'plan-exam');

  await plan.getByRole('button', { name: 'Começar' }).click();
  await expect(page.locator('app-study-lesson')).toBeVisible();
});
