import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { CSRF, expect, test } from './fixtures.js';
import { startNewConversation } from './shell-helpers.js';
import { chooseView, expectView } from './search-view.js';

/**
 * "Pesquisa com IA" (KBC-008) against the stub agent (KB_CHAT_LLM=stub): it searches, finds
 * nothing, searches the question, reads the first hit and answers "Segundo o acervo, … [n]."
 */
const desktop = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1024;

async function sidebar(page: Page) {
  if (!desktop(page)) await page.getByRole('button', { name: 'Menu' }).click();
  return desktop(page)
    ? page.getByRole('complementary', { name: 'Sua biblioteca' })
    : page.getByRole('dialog', { name: 'Menu' });
}

async function research(page: Page, question: string) {
  await page.getByLabel('Sua pergunta').fill(question);
  await page.getByRole('button', { name: 'Perguntar' }).click();
  const answer = page.locator('app-research-message').last();
  await expect(answer.getByText(/Segundo o acervo/)).toBeVisible();
  await expect(answer.getByText(/Resposta gerada por IA/)).toBeVisible();
  return answer;
}

/** Counts the calls to the agent, so a step can prove it made none. */
function countResearchCalls(page: Page): () => number {
  let calls = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/research'))
      calls += 1;
  });
  return () => calls;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test('opens in the research view with the provider configured, and remembers the choice', async ({
  page,
}) => {
  await expectView(page, 'research');
  await expect(
    page.getByText('O que você quer pesquisar no acervo?'),
  ).toBeVisible();
  await expect(page.getByRole('group', { name: 'Como buscar' })).toHaveCount(0);
  await chooseView(page, 'search');
  await page.reload();
  await expectView(page, 'search');
});

test('KBC-011: "Rápido | Profundo" picks the profile of the next question and is remembered', async ({
  page,
}) => {
  await expect(page.getByRole('radio', { name: 'Rápido' })).toBeChecked();
  await page.getByRole('radio', { name: 'Profundo' }).check();
  await expect(page.getByRole('radio', { name: 'Profundo' })).toBeChecked();
  const asked = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && request.url().endsWith('/research'),
  );
  await research(page, 'natureza sétupla');
  expect(((await asked).postDataJSON() as { profile: string }).profile).toBe(
    'deep',
  );
  await page.reload();
  // On a phone the conversation's profiles float over the box while it is in use.
  if ((page.viewportSize()?.width ?? 1440) < 1024)
    await page.getByLabel('Sua pergunta').focus();
  await expect(page.getByRole('radio', { name: 'Profundo' })).toBeChecked();
});

const QUESTION = 'todas as obras citadas no acervo';

test('KBC-017 AC-9: "Exaustivo" explains itself, asks with the exhaustive profile and is saved with the turn', async ({
  page,
}) => {
  await page.getByRole('radio', { name: 'Exaustivo' }).check();
  await expect(page.getByRole('radio', { name: 'Exaustivo' })).toBeChecked();
  // Three profiles never push the page sideways (390 px, KBC-017 NFR-4).
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  // The warning shows at every width: it may take minutes (KBC-017 AC-9).
  await expect(
    page.getByText(/Varre o acervo inteiro.*pode levar vários minutos/),
  ).toBeVisible();
  // The question box's chip is drawn 32 high (v2), its radio the 44 target around it; the
  // phone's chips are 32 buttons whose ::after reaches the 44 target (MA-03).
  const option = await page
    .locator('.profile-option')
    .last()
    .evaluate((el) => {
      const radio = el.querySelector('.profile-radio');
      if (radio) return radio.getBoundingClientRect().height;
      const after = getComputedStyle(el, '::after');
      const top = parseFloat(after.top) || 0;
      const bottom = parseFloat(after.bottom) || 0;
      return el.getBoundingClientRect().height - top - bottom;
    });
  expect(option).toBeGreaterThanOrEqual(44);
  const asked = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && request.url().endsWith('/research'),
  );
  const answer = await research(page, QUESTION);
  expect(((await asked).postDataJSON() as { profile: string }).profile).toBe(
    'exhaustive',
  );
  await expect(answer.getByText(/Custo:/)).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('app-composer').analyze();
  expect(
    axe.violations.filter((v) =>
      ['serious', 'critical'].includes(v.impact ?? ''),
    ),
  ).toEqual([]);
  // The turn is saved with its profile (KBC-017 AC-14).
  await expect
    .poll(async () => {
      const list = await page.request.get('/api/v1/conversations');
      const { items } = (await list.json()) as {
        items: { id: string; title: string }[];
      };
      const mine = items.find((c) => c.title === QUESTION);
      if (!mine) return null;
      const saved = await page.request.get(`/api/v1/conversations/${mine.id}`);
      const body = (await saved.json()) as { turns: { profile?: string }[] };
      return body.turns.at(-1)?.profile ?? null;
    })
    .toBe('exhaustive');
});

test('KBC-030: an exhaustive turn shows the estimate and the progress, sweeps the whole set and shows the coverage the app measured', async ({
  page,
}) => {
  await page.getByRole('radio', { name: 'Exaustivo' }).check();
  await page
    .getByLabel('Sua pergunta')
    .fill('todas as obras sobre o ritmo [varredura lenta]');
  await page.getByRole('button', { name: 'Perguntar' }).click();
  const answer = page.locator('app-research-message').last();
  const sweep = answer.getByRole('region', {
    name: 'Varredura do conjunto inteiro',
  });
  await expect(sweep.getByText(/documentos em ~\d+ lotes/)).toBeVisible();
  await expect(sweep.getByRole('status')).toContainText(/Lote \d+ de \d+/);
  await expect(sweep.getByRole('progressbar')).toBeVisible();
  // Nothing pushes the page sideways while it sweeps (390 px).
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  await expect(answer.getByText(/Segundo o acervo/)).toBeVisible();
  await expect(sweep).toHaveCount(0);
  await expect(
    answer.getByText(
      /Cobertura \(medida pelo aplicativo\): \d+ documentos no conjunto · \d+ lidos por inteiro pela IA\./,
    ),
  ).toBeVisible();
  await expect(answer.getByText(/Conjunto:.*o acervo inteiro/)).toBeVisible();
  await expect(answer.locator('.steps-text')).toContainText(
    /a IA analisou (\d+) de \1 documentos/i,
  );
  await expect(
    answer.getByRole('button', { name: 'Continuar varredura' }),
  ).toHaveCount(0);
  const axe = await new AxeBuilder({ page })
    .include('app-research-message')
    .analyze();
  expect(
    axe.violations.filter((v) =>
      ['serious', 'critical'].includes(v.impact ?? ''),
    ),
  ).toEqual([]);
});

test('KBC-030: a sweep that stopped early says what was left and "Continuar varredura" resumes from its cursor', async ({
  page,
}) => {
  const id = randomUUID();
  const title = `obras ${id.slice(0, 8)}`;
  const at = new Date().toISOString();
  const cursor = {
    plan: { target: {}, phrases: [], extract: 'obras citadas' },
    after: 'raw/articles/ritmo-serie-06.md',
    totals: {
      documents: 22,
      scanned: 10,
      withHits: null,
      read: 10,
      batches: 1,
    },
  };
  const seeded = await page.request.put(`/api/v1/conversations/${id}`, {
    headers: CSRF,
    data: {
      kind: 'research',
      id,
      topic: 'hermetismo',
      title,
      createdAt: at,
      updatedAt: at,
      turns: [
        {
          question: title,
          answer: 'Lista parcial: “A Lei do Ritmo” trata do assunto.',
          sources: [],
          steps: 1,
          usd: 0,
          billing: 'per-token',
          model: 'stub/model',
          interrupted: false,
          profile: 'exhaustive',
          coverage: {
            target: {},
            phrases: [],
            documents: 22,
            scanned: 10,
            withHits: null,
            read: 10,
            needed: 22,
            missing: 12,
            batches: 1,
            reason: 'requests',
          },
          sweep: cursor,
          at,
        },
      ],
    },
  });
  expect(seeded.status()).toBe(200);
  await page.reload();
  await (
    await sidebar(page)
  )
    .getByRole('navigation', { name: 'Conversas' })
    .getByRole('button', { name: title })
    .click();
  const first = page.locator('app-research-message').first();
  await expect(first.getByText('Varredura incompleta.')).toBeVisible();
  await expect(
    first.getByText(
      /Faltaram 12 documentos para a IA analisar: o limite de pedidos desta pesquisa acabou\./,
    ),
  ).toBeVisible();
  const asked = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && request.url().endsWith('/research'),
  );
  await first.getByRole('button', { name: 'Continuar varredura' }).click();
  const body = (await asked).postDataJSON() as {
    question: string;
    profile: string;
    sweep: typeof cursor;
    history: unknown[];
  };
  expect(body.profile).toBe('exhaustive');
  expect(body.sweep.after).toBe(cursor.after);
  // Shown as a continuation, asked as the original question.
  expect(body.question).toBe(title);
  await expect(page.getByText(`Continuar varredura: ${title}`)).toBeVisible();
  expect(body.history).toHaveLength(1);
  const next = page.locator('app-research-message').last();
  await expect(next.getByText(/Segundo o acervo/)).toBeVisible();
  await expect(next.locator('.steps-text')).toContainText(
    /a IA analisou 22 de 22 documentos/i,
  );
  await expect(next.getByText('Varredura incompleta.')).toHaveCount(0);
});

test('ADR 0009: text written before a tool call leaves the answer and shows among the steps', async ({
  page,
}) => {
  const answer = await research(page, 'natureza sétupla');
  await expect(answer.locator('.answer')).not.toContainText('confiro');
  await expect(
    answer.getByText(/Pesquisou 2 vezes · leu 1 documento/),
  ).toBeVisible();
  // The latest answer's steps open by themselves on desktop (chat-research-answer).
  const steps = answer.locator('details.steps');
  if ((await steps.getAttribute('open')) === null)
    await steps.locator('summary').click();
  await expect(
    answer.getByText(
      'Pensando: Um dos documentos parece tratar disso; confiro o trecho.',
    ),
  ).toBeVisible();
});

test('AC-2: a follow-up carries the previous question and answer, and answers below', async ({
  page,
}) => {
  const first = await research(page, 'natureza sétupla');
  await expect(
    first.getByText(/Pesquisou 2 vezes · leu 1 documento/),
  ).toBeVisible();
  const followUp = page.waitForRequest(
    (request) =>
      request.method() === 'POST' && request.url().endsWith('/research'),
  );
  await page.getByLabel('Sua pergunta').fill('e o que mais?');
  await page.getByRole('button', { name: 'Perguntar' }).click();
  const body = (await followUp).postDataJSON() as {
    history: { question: string; answer: string }[];
  };
  expect(body.history).toHaveLength(1);
  expect(body.history[0]?.question).toBe('natureza sétupla');
  expect(body.history[0]?.answer).toMatch(/^Segundo o acervo/);
  const messages = page.locator('app-research-message');
  await expect(messages).toHaveCount(2);
  await expect(messages.nth(1).getByText(/Segundo o acervo/)).toBeVisible();
  const [top, bottom] = await Promise.all([
    messages.nth(0).boundingBox(),
    messages.nth(1).boundingBox(),
  ]);
  expect(top && bottom && top.y < bottom.y).toBe(true);
  // The conversation scrolls inside its column; the page itself never grows (owner's review).
  const page_ = await page.evaluate(() => ({
    scroll: document.scrollingElement?.scrollHeight ?? 0,
    view: window.innerHeight,
  }));
  expect(page_.scroll).toBeLessThanOrEqual(page_.view);
});

test('AC-3: a citation opens its document in the panel', async ({ page }) => {
  const answer = await research(page, 'natureza sétupla');
  await answer
    .getByRole('link', { name: /^Fonte \d+:/ })
    .first()
    .click();
  await expect(
    page.getByRole('dialog').getByRole('heading', { level: 2 }),
  ).toBeVisible();
});

test('AC-5: each view keeps its conversation when switching back and forth', async ({
  page,
}) => {
  await research(page, 'natureza sétupla');
  await chooseView(page, 'search');
  await page.getByLabel('Sua pergunta').fill('ritmo');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.locator('app-result-card').first()).toBeVisible();
  await chooseView(page, 'research');
  await expect(page.getByText(/Segundo o acervo/)).toBeVisible();
  await expect(page.locator('app-result-card')).toHaveCount(0);
  await chooseView(page, 'search');
  await expect(page.locator('app-result-card').first()).toBeVisible();
});

test('AC-6: the search view never calls the AI, and the research view shows no cards', async ({
  page,
}) => {
  const researchCalls = countResearchCalls(page);
  await chooseView(page, 'search');
  await page.getByLabel('Sua pergunta').fill('ritmo');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.locator('app-result-card').first()).toBeVisible();
  expect(researchCalls()).toBe(0);
  await expect(page.getByText(/Resposta gerada por IA/)).toHaveCount(0);
  await chooseView(page, 'research');
  await research(page, 'ritmo');
  expect(researchCalls()).toBe(1);
  await expect(page.locator('app-result-card')).toHaveCount(0);
});

test('AC-9: a research conversation restored from the history shows its saved answer without calling the AI', async ({
  page,
}) => {
  await research(page, 'natureza sétupla');
  await startNewConversation(page);
  await expect(page.locator('app-research-message')).toHaveCount(0);
  const researchCalls = countResearchCalls(page);
  // The history is shared by every test of the run; this page lists its own save on top.
  const saved = (await sidebar(page))
    .getByRole('navigation', { name: 'Conversas' })
    .getByRole('button', { name: /natureza sétupla/ })
    .first();
  await expect(saved).toContainText('IA');
  await saved.click();
  const restored = page.locator('app-research-message');
  await expect(restored.getByText(/Segundo o acervo/)).toBeVisible();
  await expect(
    restored.getByRole('link', { name: /^Fonte \d+:/ }).first(),
  ).toBeVisible();
  expect(researchCalls()).toBe(0);
});

test('KBC-007 AC-4: a subscription turn shows "Incluído na sua assinatura" instead of a cost', async ({
  page,
}) => {
  // The shared E2E server answers with the per-token stub; the subscription runner itself
  // (a fake Claude Code over the turn's MCP endpoint) is covered by the API integration test.
  const events = [
    { type: 'step', step: { kind: 'search', text: 'Buscando “ritmo”' } },
    {
      type: 'sources',
      sources: [
        { n: 1, id: 'raw/articles/a-lei-do-ritmo.md', title: 'A Lei do Ritmo' },
      ],
    },
    { type: 'token', text: 'Segundo o acervo, tudo flui [1].', segment: 0 },
    {
      type: 'done',
      usd: 0,
      billing: 'subscription',
      model: 'claude-opus-5-5',
      interrupted: false,
      steps: 1,
    },
  ];
  await page.route('**/api/v1/topics/*/research', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: events
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    }),
  );
  const answer = await research(page, 'ritmo');
  await expect(answer.getByText('Incluído na sua assinatura')).toBeVisible();
  await expect(answer.getByText(/Custo:/)).toHaveCount(0);
  await expect(answer.getByRole('link', { name: /^Fonte 1:/ })).toBeVisible();
});

test('KBC-196 AC-6: the model at work shows while the answer comes, and in the footer after', async ({
  page,
}) => {
  const sse = (events: readonly object[]) =>
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  const start = {
    type: 'start',
    model: 'gpt-6.1-terra',
    billing: 'subscription',
  };
  const step = {
    type: 'step',
    step: { kind: 'search', text: 'Buscando “ritmo”' },
  };
  // The first stream names the model and is cut off; the page follows the turn, which
  // never ends while the test looks: the answer is still coming.
  await page.route('**/api/v1/topics/*/research', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse([start, step]),
    }),
  );
  const held: (() => Promise<void>)[] = [];
  await page.route('**/api/v1/research/turns/*/events', (route) => {
    held.push(() => route.abort().catch(() => undefined));
  });
  try {
    await page.getByLabel('Sua pergunta').fill('ritmo');
    await page.getByRole('button', { name: 'Perguntar' }).click();
    const answer = page.locator('app-research-message').last();
    await expect(answer.getByText('Modelo: gpt-6.1-terra')).toBeVisible();
    await expect(answer.getByRole('button', { name: 'Parar' })).toBeVisible();
  } finally {
    for (const release of held) await release();
    await page.unroute('**/api/v1/research/turns/*/events');
    await page.unroute('**/api/v1/topics/*/research');
  }
  await page.route('**/api/v1/topics/*/research', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse([
        start,
        step,
        { type: 'token', text: 'Segundo o acervo, tudo flui.', segment: 0 },
        {
          type: 'done',
          usd: 0,
          billing: 'subscription',
          model: 'gpt-6.1-terra',
          interrupted: false,
          steps: 1,
        },
      ]),
    }),
  );
  await startNewConversation(page);
  const answer = await research(page, 'ritmo de novo');
  await expect(answer.getByText('Respondido por gpt-6.1-terra')).toBeVisible();
  await expect(answer.getByText(/^Modelo:/)).toHaveCount(0);
});

test('KBC-020 AC-7: cited sources of both groups are listed apart, each with its authorship badge', async ({
  page,
}) => {
  const events = [
    {
      type: 'sources',
      sources: [
        {
          n: 1,
          id: 'raw/articles/a-lei-do-ritmo.md',
          title: 'A Lei do Ritmo',
          authorship: 'mestre-laercio',
          author: 'José Laércio do Egito',
        },
        {
          n: 2,
          id: 'raw/articles/arvore-da-vida.md',
          title: 'A Árvore da Vida',
          authorship: 'outros-autores',
        },
      ],
    },
    {
      type: 'token',
      text: 'Segundo o acervo, o Mestre ensina o ritmo [1]; a Cabala trata da árvore [2].',
      segment: 0,
    },
    {
      type: 'done',
      usd: 0,
      billing: 'subscription',
      model: 'claude-opus-5-5',
      interrupted: false,
      steps: 1,
    },
  ];
  await page.route('**/api/v1/topics/*/research', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: events
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    }),
  );
  const answer = await research(page, 'o ritmo e a árvore');
  await expect(
    answer.getByRole('heading', { name: 'Mestre Laércio (1)' }),
  ).toBeVisible();
  await expect(
    answer.getByRole('heading', { name: 'Outros autores (1)' }),
  ).toBeVisible();
  await expect(
    answer
      .getByRole('list', { name: 'Mestre Laércio' })
      .getByRole('button', { name: /A Lei do Ritmo/ }),
  ).toContainText('Mestre Laércio');
  await expect(
    answer
      .getByRole('list', { name: 'Outros autores' })
      .getByRole('button', { name: /A Árvore da Vida/ }),
  ).toContainText('Outros autores');
  const axe = await new AxeBuilder({ page })
    .include('app-research-message')
    .analyze();
  expect(
    axe.violations.filter((v) =>
      ['serious', 'critical'].includes(v.impact ?? ''),
    ),
  ).toEqual([]);
});

test('a question stopped before any text stays in the history and restores as interrupted', async ({
  page,
}) => {
  // The agent never answers: "Parar" ends the turn before its first text.
  await page.route('**/api/v1/topics/*/research', () => undefined);
  const question = `parada antes ${Date.now()}`;
  await page.getByLabel('Sua pergunta').fill(question);
  await page.getByRole('button', { name: 'Perguntar' }).click();
  await page.getByRole('button', { name: 'Parar' }).click();
  const stopped = page.locator('app-research-message').last();
  await expect(
    stopped.getByText('Resposta interrompida antes de começar.'),
  ).toBeVisible();
  await expect(
    stopped.getByText(/O custo do que já foi processado/),
  ).toHaveCount(0);
  await expect(
    stopped.getByRole('button', { name: 'Tentar de novo' }),
  ).toBeVisible();
  await startNewConversation(page);
  await (
    await sidebar(page)
  )
    .getByRole('navigation', { name: 'Conversas' })
    .getByRole('button', { name: new RegExp(question) })
    .click();
  await expect(
    page
      .locator('app-research-message')
      .getByText('Resposta interrompida antes de começar.'),
  ).toBeVisible();
});

test('a wide table in an answer scrolls sideways inside the answer', async ({
  page,
}) => {
  const table = [
    '| Princípio | Fonte | Polaridade | Vibração | Correspondência | Descrição |',
    '| --- | --- | --- | --- | --- | --- |',
    '| Mentalismo | Caibalion | Opostos | Movimento | Analogia | O Todo é mente [1] |',
  ].join('\n');
  const events = [
    {
      type: 'sources',
      sources: [{ n: 1, id: 'raw/articles/a-lei-do-ritmo.md', title: 'A Lei' }],
    },
    { type: 'token', text: `Segundo o acervo:\n\n${table}`, segment: 0 },
    {
      type: 'done',
      usd: 0.001,
      billing: 'per-token',
      model: 'stub/model',
      interrupted: false,
      steps: 1,
    },
  ];
  await page.route('**/api/v1/topics/*/research', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''),
    }),
  );
  const answer = await research(page, 'tabela');
  const box = answer.locator('.table-scroll');
  await expect(box.getByRole('table')).toBeVisible();
  const fits = await box.evaluate(
    (element) => element.scrollWidth <= element.clientWidth,
  );
  if (!desktop(page)) expect(fits).toBe(false);
  await expect(answer.getByRole('cell', { name: 'Mentalismo' })).toBeVisible();
  const cell = answer.getByRole('cell', { name: 'Mentalismo' });
  // One line per word: the word is never split across lines.
  const { height, lineHeight } = await cell.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    lineHeight: parseFloat(getComputedStyle(element).lineHeight),
  }));
  expect(height).toBeLessThan(lineHeight * 2 + 16);
});
