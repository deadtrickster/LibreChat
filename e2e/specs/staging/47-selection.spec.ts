import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  MOCK_URL,
  open,
  openChat,
  startChat,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * Selection as context on a mermaid diagram (S1, S10, S11): select nodes, add the selection to
 * the prompt, and the model receives the block with that prompt; the selection persists across
 * a reload until cleared; right-click on a desktop and long-press on a phone open the menu.
 * The mock draws `graph TD  Start[e2e start] --> Check{ok?} ...` for an `e2e-mermaid` prompt.
 */

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content.map((part) => (part as { text?: string }).text ?? '').join('\n');
}

/** The last user turn the mock model received that contains `marker`. */
async function receivedPrompt(marker: string): Promise<string> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log: Logged[] = await (await mock.get('/_log')).json();
    const prompts = log
      .filter((entry) => entry.method === 'POST' && entry.path.endsWith('/chat/completions'))
      .map((entry) => {
        const users = (entry.body?.messages ?? []).filter((m) => m.role === 'user');
        return textOf(users[users.length - 1]?.content);
      })
      .filter((text) => text.includes(marker));
    return prompts[prompts.length - 1] ?? '';
  } finally {
    await mock.dispose();
  }
}

const node = (page: Page, id: string) => page.locator(`[data-sel-path="node/${id}"]`).first();

async function diagramChat(s: Session): Promise<string> {
  const id = await startChat(s, 'draw the flow e2e-mermaid', { until: 'e2e start' });
  await expect(s.page.getByRole('img', { name: 'Mermaid diagram' }).first()).toBeVisible({
    timeout: 45_000,
  });
  return id;
}

async function selectMode(page: Page) {
  await page.getByTestId('mermaid-select-toggle').first().click();
  await expect(page.getByTestId('mermaid-inline-svg').first()).toBeVisible();
}

test("S1, S10: two selected nodes go with the prompt as the person's own block", async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex);
  await selectMode(page);

  await node(page, 'Start').click();
  await node(page, 'Check').click({ modifiers: ['Shift'] });
  await expect(node(page, 'Check')).toHaveAttribute('data-sel-on', '');
  const chip = page.getByTestId('selection-chip');
  await expect(chip).toContainText('2 nodes - flowchart');

  await node(page, 'Check').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add selection to prompt' }).click();
  await expect(page.getByTestId('selection-attached')).toContainText('2 nodes');

  await typeAndSend(page, 'make these red sel-e2e-push');
  await waitForAnswer(alex, id, '', 60_000);
  await expect
    .poll(() => receivedPrompt('sel-e2e-push'), { timeout: 30_000 })
    .toContain('```selection');
  const prompt = await receivedPrompt('sel-e2e-push');
  expect(prompt).toContain('make these red sel-e2e-push\n\n```selection\n');
  expect(prompt).toContain('selected: 2 nodes in mermaid "flowchart" (flowchart) v1');
  expect(prompt).toContain('- node/Start "e2e start"');
  expect(prompt).toContain('- node/Check "ok?"');
  expect(prompt).toMatch(/source:\n\d+: Start\[e2e start\] --> Check\{ok\?\}/);

  /* Sent: the chip under the message, the composer chip gone, the selection still there. */
  await expect(page.getByTestId('sent-selection').last()).toContainText('2 nodes');
  await expect(page.getByTestId('selection-attached')).toHaveCount(0);
  await expect(chip).toContainText('2 nodes - flowchart');

  /* A prompt without the chip carries no block. */
  await typeAndSend(page, 'and the next one sel-e2e-plain');
  await expect.poll(() => receivedPrompt('sel-e2e-plain'), { timeout: 30_000 }).not.toBe('');
  expect(await receivedPrompt('sel-e2e-plain')).not.toContain('```selection');

  expect(conversationId(page)).toBe(id);
  await expectAlive(alex);
  await close(alex);
});

test('S11: the selection persists across a reload until cleared', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex);
  await selectMode(page);
  await node(page, 'Done').click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');

  await openChat(alex, id);
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');
  /* A diagram holding a selection is drawn inline with the element outlined, outside select mode. */
  await expect(node(page, 'Done')).toHaveAttribute('data-sel-on', '');

  await page.getByTestId('selection-chip-clear').click();
  await expect(page.getByTestId('selection-chip')).toHaveCount(0);
  await openChat(alex, id);
  await expect(page.getByRole('img', { name: 'Mermaid diagram' }).first()).toBeVisible();
  await expect(page.getByTestId('selection-chip')).toHaveCount(0);

  /* Esc in select mode clears too. */
  await selectMode(page);
  await node(page, 'Start').click();
  await expect(page.getByTestId('selection-chip')).toHaveCount(1);
  await page.getByTestId('mermaid-inline-svg').first().focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('selection-chip')).toHaveCount(0);
  await expectAlive(alex);
  await close(alex);
});

test('S10: a long-press on a phone opens the menu and attaches the selection', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', {
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const { page } = alex;
  await diagramChat(alex);
  await selectMode(page);
  const target = node(page, 'Check');
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await target.dispatchEvent('pointerdown', {
    pointerType: 'touch',
    clientX: x,
    clientY: y,
    isPrimary: true,
  });
  await page.waitForTimeout(800);
  await target.dispatchEvent('pointerup', {
    pointerType: 'touch',
    clientX: x,
    clientY: y,
    isPrimary: true,
  });
  /* Upstream's hidden text-selection toolbar shares the test id; ours is the Selection menu. */
  await expect(page.getByRole('menu', { name: 'Selection' })).toBeVisible();
  await expect(target).toHaveAttribute('data-sel-on', '');
  await page.getByRole('menuitem', { name: 'Add selection to prompt' }).click();
  await expect(page.getByTestId('selection-attached')).toContainText('1 node');
  /* The chip comes off with ×; the selection stays. */
  await page.getByTestId('selection-attached-remove').click();
  await expect(page.getByTestId('selection-attached')).toHaveCount(0);
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');
  await page.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});
