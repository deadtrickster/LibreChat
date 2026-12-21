import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { close, expectAlive, messageBodies, newChat, open, send } from './helpers';

/** Watch the message list for a while: the most bodies seen and how many are left at the end. */
async function watchTurn(page: Page, ms = 12_000) {
  let most = 0;
  for (let t = 0; t < ms; t += 250) {
    most = Math.max(most, await messageBodies(page).count());
    await page.waitForTimeout(250);
  }
  return { most, last: await messageBodies(page).count() };
}

test('a chat keeps its question and answer on screen after the turn ends', async ({ browser }) => {
  const kid = await open(browser, 'kid');
  const { page } = kid;
  const finals: string[] = [];
  page.on('response', async (res) => {
    if (res.url().includes('/api/agents/chat/stream/')) {
      const body = await res.text().catch(() => '');
      const final = body.split('\n').find((l) => l.includes('"final":true'));
      if (final) {
        finals.push(final.slice(0, 300));
      }
    }
  });

  await newChat(page);
  await send(page, 'first turn e2e-first-1');
  const first = await watchTurn(page);
  test.info().annotations.push({ type: 'first turn bodies', description: JSON.stringify(first) });
  expect
    .soft(finals.join('\n'), 'final event of the first turn')
    .not.toContain('Error saving conversation');
  expect(first.last, `first turn on screen at the end (most seen: ${first.most})`).toBe(2);
  await expect(
    messageBodies(page).filter({ hasText: 'Mock reply: first turn e2e-first-1' }),
  ).toBeVisible();
  const draft = await page
    .getByTestId('text-input')
    .evaluate((el) => ((el as HTMLTextAreaElement).value ?? el.textContent ?? '').trim());
  expect.soft(draft, 'composer is empty after the turn').toBe('');

  await send(page, 'second turn e2e-first-2');
  const second = await watchTurn(page);
  expect
    .soft(finals.join('\n'), 'final event of the second turn')
    .not.toContain('Error saving conversation');
  expect(second.last, `second turn on screen at the end (most seen: ${second.most})`).toBe(4);

  await expectAlive(kid);
  await close(kid);
});
