import { expect, test } from '@playwright/test';
import {
  agentId,
  close,
  conversationId,
  expectAlive,
  open,
  send,
  unfoldDock,
  waitForAnswer,
} from './helpers';

const PROMPT = 'queued after the question';

type Saved = { isCreatedByUser?: boolean; text?: string; content?: unknown };

/**
 * Typed text in the composer is always a prompt, and a waiting card is answered only on the card.
 * With a native question open, a sent message queues behind the paused turn and the question
 * stays open; the option on the card resumes the turn, and the queued prompt runs after it.
 */
test('a native question waits on its card while the composer sends a prompt', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const resumes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/agents/chat/resume')) {
      resumes.push(request.postData() ?? '');
    }
  });

  const assistant = await agentId(alex, 'Mock Assistant');
  await page.goto(`/c/new?agent_id=${assistant}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'e2e-ask prompt rule');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);

  const dock = page.getByTestId('card-dock');
  await expect(dock).toBeVisible({ timeout: 60_000 });
  const line = page.getByTestId('card').last();
  await expect(line).toHaveAttribute('data-card-kind', 'question');

  // The composer is the composer: during the paused turn Enter queues what was typed.
  const input = page.getByTestId('text-input');
  await expect(input).toBeEnabled();
  await input.fill(PROMPT);
  await expect(
    page.getByRole('button', { name: 'Queue message for after the response' }),
  ).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('');
  await expect(page.getByTestId('queued-message-row')).toContainText(PROMPT, { timeout: 10_000 });

  // The question did not take the words: no resume left the page and the card still waits.
  await page.waitForTimeout(1_000);
  expect(resumes, 'the composer sent no answer').toEqual([]);
  await expect(dock).toBeVisible();
  await expect(dock.getByTestId('card-choice-1')).toBeEnabled();
  await expect(line).toHaveAttribute('data-card-kind', 'question');

  // The card's own option answers it and the turn resumes.
  const resumed = page.waitForResponse(
    (r) => r.url().includes('/api/agents/chat/resume') && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await dock.getByTestId('card-choice-1').click();
  expect((await resumed).status()).toBe(200);
  expect(resumes).toHaveLength(1);
  expect(resumes[0]).not.toContain(PROMPT);
  await expect(page.getByTestId('card-dock')).toHaveCount(0, { timeout: 30_000 });
  await waitForAnswer(alex, id, 'Tool finished: e2e tool result received.');

  // Then the queued prompt runs as a turn of its own.
  await waitForAnswer(alex, id, `Mock reply: ${PROMPT}`, 90_000);
  const res = await alex.api.get(`/api/messages/${id}`);
  const saved = (await res.json()) as Saved[];
  const prompts = saved.filter((m) => m.isCreatedByUser).map((m) => m.text ?? '');
  expect(prompts).toEqual(['e2e-ask prompt rule', PROMPT]);

  await expectAlive(alex);
  await close(alex);
});

test('after a reload the paused turn still queues what the composer sends', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const resumes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/agents/chat/resume')) {
      resumes.push(request.postData() ?? '');
    }
  });

  const assistant = await agentId(alex, 'Mock Assistant');
  await page.goto(`/c/new?agent_id=${assistant}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'e2e-ask after a reload');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await expect(page.getByTestId('card-dock')).toBeVisible({ timeout: 60_000 });

  await page.reload();
  const dock = page.getByTestId('card-dock');
  await expect(dock).toBeVisible({ timeout: 30_000 });
  await unfoldDock(page);
  const input = page.getByTestId('text-input');
  await input.fill(PROMPT);
  await input.press('Enter');
  await expect(page.getByTestId('queued-message-row')).toContainText(PROMPT, { timeout: 10_000 });
  await page.waitForTimeout(1_000);
  expect(resumes, 'the composer sent no answer').toEqual([]);
  await expect(dock.getByTestId('card-choice-1')).toBeEnabled();

  await dock.getByTestId('card-choice-1').click();
  await waitForAnswer(alex, id, 'Tool finished: e2e tool result received.');
  await waitForAnswer(alex, id, `Mock reply: ${PROMPT}`, 90_000);
  expect(resumes).toHaveLength(1);
  expect(resumes[0]).not.toContain(PROMPT);

  await expectAlive(alex);
  await close(alex);
});
