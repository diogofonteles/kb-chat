import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { mapOf, sendHandout, setGoal, student } from './study-helpers.js';

/*
 * KBC-205: the progress panel below the goals. The initial diagnostic asks question by question,
 * marks what was right as known (it leaves the next activity) and a miss as fragile (AC-2); a
 * state set by hand says so (AC-4); a practice the AI does not watch takes a record by hand
 * (AC-5). The stub agent writes and grades everything: no model, nothing paid.
 */

const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `../work/KBC-205/evidence/${name}-${page.viewportSize()?.width ?? 0}.png`,
    fullPage: true,
  });

async function withPath(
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
  const progress = study.getByRole('region', { name: 'Progresso' });
  await expect(progress).toBeVisible();
  return { page, study, progress };
}

const subjectRow = (progress: Locator, name: string) =>
  progress
    .locator('.subject')
    .filter({ has: progress.page().getByText(name, { exact: true }) });

test('AC-2: the diagnostic marks what was right as known and a miss as fragile', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(240_000);
  const { page, study, progress } = await withPath(browser, viewport, 'diag');
  await progress.getByRole('button', { name: 'Fazer o diagnóstico' }).click();
  const counter = progress.getByText(/Pergunta \d+ de 10 · /);
  await expect(counter).toBeVisible({ timeout: 30_000 });
  await shot(page, 'diagnostic');
  for (let n = 1; n <= 10; n += 1) {
    await expect(counter).toContainText(`Pergunta ${n} de 10`);
    const asked = (await counter.textContent()) ?? '';
    // Every answer is right but those on Ciclo de Krebs.
    const answer = asked.includes('Ciclo de Krebs') ? '7 ATP' : '2 ATP';
    await progress.getByLabel('Sua resposta, sem consultar').fill(answer);
    await progress.getByRole('button', { name: 'Responder' }).click();
  }
  await expect(progress.getByText('Diagnóstico concluído.')).toBeVisible();
  const known = progress.locator('p').filter({ hasText: 'Já sei:' });
  await expect(known).toContainText('Metabolismo');
  await expect(known).toContainText('Glicólise');
  await expect(known).not.toContainText('Ciclo de Krebs');
  await expect(progress).toContainText('Frágil: Ciclo de Krebs.');
  // Known subjects leave the next activity.
  await expect(
    study.getByRole('region', { name: 'Próxima atividade' }),
  ).toContainText('Ciclo de Krebs');
  await progress.getByText('Por assunto').click();
  await expect(subjectRow(progress, 'Metabolismo')).toContainText(
    'já sei, pelo diagnóstico',
  );
  await expect(subjectRow(progress, 'Ciclo de Krebs')).toContainText('frágil');
  await shot(page, 'diagnostic-done');
});

test('AC-4, AC-5: a state set by hand says so; a lab practice takes a record by hand', async ({
  browser,
  viewport,
}) => {
  test.setTimeout(180_000);
  const { page, study, progress } = await withPath(browser, viewport, 'prog');
  await expect(
    progress.getByText(/\d+ de \d+ assuntos? você já faz/u).first(),
  ).toBeVisible();

  // AC-4: by hand, and the panel says it.
  await progress.getByText('Por assunto').click();
  const glicolise = subjectRow(progress, 'Glicólise');
  await glicolise
    .getByLabel('Ajustar o estado de Glicólise')
    .selectOption('autonomous');
  await glicolise
    .getByRole('button', { name: 'Salvar o estado de Glicólise' })
    .click();
  await expect(glicolise).toContainText('ajustado por você');
  await expect(glicolise).toContainText('Autônomo');

  // AC-5: a goal the AI cannot watch.
  await study.getByRole('button', { name: 'Editar metas' }).click();
  await study
    .getByLabel('Meta 2', { exact: true })
    .fill('Vou conseguir executar dosagem de glicose no laboratório');
  await study
    .getByRole('group', { name: 'Quando aprender, vou conseguir…' })
    .getByRole('button', { name: 'Confirmar metas' })
    .click();
  const lab = progress
    .locator('.goal')
    .filter({ hasText: 'dosagem de glicose no laboratório' });
  await expect(lab).toContainText('A IA não observa essa prática');
  await lab.getByRole('button', { name: 'Registrar evidência' }).click();
  await lab
    .getByLabel('O que você fez, quando e como foi')
    .fill('Fiz a dosagem na aula prática de 10/12, com o professor.');
  await lab.getByRole('button', { name: 'Salvar registro' }).click();
  await expect(lab).toContainText('Fiz a dosagem na aula prática de 10/12');
  await shot(page, 'progress');
});
