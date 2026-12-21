import { expect, request as pwRequest, test } from '@playwright/test';
import {
  answerOnScreen,
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  send,
} from './helpers';

const SESSION = 'e2e-session@staging';
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';

test('letibot endpoint: session model listed, card and tool rows render natively', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');

  // The endpoint takes a per-account token (apiKey: user_provided).
  const key = await alex.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  const models = await (await alex.api.get('/api/models?endpoint=letibot')).json();
  expect(models.letibot, 'models for letibot').toContain(SESSION);

  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByRole('button', { name: 'Select a model' }).first()).toContainText(
    /letibot|e2e-session/,
  );

  await send(page, 'hello session e2e-letibot');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await expect(page.getByText(/is not available for/)).toHaveCount(0);
  await answerOnScreen(alex, id, 'One question before I go on');

  // The message's card is read-only history: its options are listed, no button answers it.
  const card = page.getByTestId('letibot-card').last();
  await expect(card).toBeVisible();
  await expect(card.locator('h3')).toHaveText('The session asks a question');
  await expect(card.getByTestId('letibot-card-option-1')).toHaveText(/postgres/);
  await expect(card.getByTestId('letibot-card-option-2')).toHaveText(/sqlite/);
  await expect(card.getByRole('button')).toHaveCount(0);
  await expect(card.getByTestId('letibot-card-state')).toHaveAttribute('data-state', 'open');
  await expect(page.getByTestId('letibot-tool').first()).toBeVisible();
  await expect
    .soft(page.getByTestId('letibot-status').last(), 'status chip once the turn ended')
    .toHaveAttribute('data-status', 'waiting');
  // The JSON contract and the readable fallback are not shown as text.
  await expect(messageBodies(page).filter({ hasText: '"kind":"question"' })).toHaveCount(0);
  await expect(messageBodies(page).filter({ hasText: 'Reply with an option number' })).toHaveCount(
    0,
  );

  // The open card the session raised waits in the dock, and the dock answers it by req_id.
  const dock = page.getByTestId('letibot-card-dock');
  await expect(dock).toBeVisible();
  await expect(page.getByTestId('letibot-card-count')).toHaveText('1 of 1');
  await page.getByTestId('letibot-choice-1').click();
  await expect
    .poll(async () => (await (await mock.get('/_mock/head/state')).json()).answers, {
      message: 'the dock answered the card head-api opened',
    })
    .toEqual([
      expect.objectContaining({ model: SESSION, req_id: 'req-e2e-1', choice: 1, text: null }),
    ]);
  await expect(dock).toHaveCount(0);

  await expectAlive(alex);
  await close(alex);
});
