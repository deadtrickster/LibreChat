import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { close, expectAlive, MOCK_URL, open, openChat, startChat, typeAndSend } from './helpers';
import type { Session } from './helpers';

/**
 * Selection on a draw.io diagram (S3): shapes picked in the viewer frame go with the prompt as
 * cells; a hand drag of a selected shape is saved as the next version and the model hears about
 * it with the next send; a long-press on a phone opens the menu. The mock draws an
 * `architecture` page (Web, API, Postgres, Redis) for an `e2e-drawio` prompt.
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

const frame = (page: Page) => page.frameLocator('[data-testid="drawio-frame"]').first();
const cell = (page: Page, id: string) => frame(page).locator(`[data-cell-id="${id}"]`).first();

async function diagramChat(s: Session): Promise<string> {
  const id = await startChat(s, 'draw the architecture e2e-drawio', {
    until: 'The API talks to both stores',
  });
  await expect(cell(s.page, 'pg')).toBeVisible({ timeout: 45_000 });
  return id;
}

async function selectMode(page: Page) {
  await page.getByTestId('drawio-select-toggle').first().click();
  await expect(page.getByTestId('drawio-frame').first()).toHaveAttribute(
    'data-select-mode',
    'true',
  );
}

test('S3: two shapes go with the prompt as cells of the diagram', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await diagramChat(alex);
  await selectMode(page);

  await cell(page, 'pg').click({ force: true });
  await cell(page, 'redis').click({ force: true, modifiers: ['Shift'] });
  const chip = page.getByTestId('selection-chip');
  await expect(chip).toContainText('2 shapes - architecture');
  await expect(frame(page).locator('[data-sel-outline]')).toHaveCount(2);

  await cell(page, 'redis').click({ force: true, button: 'right' });
  await page.getByRole('menuitem', { name: 'Add selection to prompt' }).click();
  await expect(page.getByTestId('selection-attached')).toContainText('2 nodes');

  await typeAndSend(page, 'rename to Primary DB and Cache sel-ask-drw');
  await expect
    .poll(() => receivedPrompt('sel-ask-drw'), { timeout: 30_000 })
    .toContain('```selection');
  const prompt = await receivedPrompt('sel-ask-drw');
  expect(prompt).toContain('selected: 2 nodes in drawio "architecture" v1');
  expect(prompt).toContain('- cell/pg "Postgres" at (160, 180) size 100x80');
  expect(prompt).toContain('- cell/redis "Redis"');
  expect(prompt).toMatch(/source:\n\d+: <mxCell id="pg" value="Postgres"/);

  /* Empty space clears the selection here. */
  const box = (await page.getByTestId('drawio-frame').first().boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + box.height - 8);
  await expect(chip).toHaveCount(0);
  await expectAlive(alex);
  await close(alex);
});

test('S3: a hand drag is the next version, and the next send tells the model', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex);
  await selectMode(page);
  await cell(page, 'pg').click({ force: true });
  await expect(page.getByTestId('selection-chip')).toContainText('1 shape - architecture');

  const box = (await cell(page, 'pg').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y, { steps: 6 });
  await page.mouse.move(x + 60, y, { steps: 6 });
  await page.mouse.up();

  /* Saved: the edit waits as a chip in the composer and rides with the next send. */
  await expect(page.getByText('edited diagram "architecture" v1 -> v2').first()).toBeVisible({
    timeout: 20_000,
  });
  await typeAndSend(page, 'carry on sel-e2e-moved');
  await expect.poll(() => receivedPrompt('sel-e2e-moved'), { timeout: 30_000 }).not.toBe('');
  const prompt = await receivedPrompt('sel-e2e-moved');
  expect(prompt).toContain('edited diagram "architecture" v1 -> v2');
  expect(prompt).toMatch(/- moved cell\/pg "Postgres" by \(\d+(\.\d+)?, 0\) to \(\d+/);

  /* The message holds the moved diagram, and the selection followed the cell. */
  await openChat(alex, id);
  await expect(cell(page, 'pg')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByTestId('selection-chip')).toContainText('1 shape - architecture');
  await expect(page.getByTestId('selection-chip')).not.toHaveAttribute('data-stale', 'true');
  await page.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});

test('S3, S10: a long-press on a phone selects the shape and opens the menu', async ({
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
  const target = cell(page, 'api');
  const box = (await target.boundingBox())!;
  const frameBox = (await page.getByTestId('drawio-frame').first().boundingBox())!;
  /* Pointer coordinates inside the frame are the frame's own. */
  const at = {
    clientX: box.x - frameBox.x + box.width / 2,
    clientY: box.y - frameBox.y + box.height / 2,
    pointerType: 'touch',
    pointerId: 7,
    isPrimary: true,
    bubbles: true,
  };
  await target.dispatchEvent('pointerdown', at);
  await page.waitForTimeout(800);
  await target.dispatchEvent('pointerup', at);
  /* Upstream's hidden text-selection toolbar shares the test id; ours is the Selection menu. */
  await expect(page.getByRole('menu', { name: 'Selection' })).toBeVisible();
  await expect(page.getByTestId('selection-chip')).toContainText('1 shape - architecture');
  await page.getByRole('menuitem', { name: 'Add selection to prompt' }).click();
  await expect(page.getByTestId('selection-attached')).toContainText('1 node');
  await page.getByTestId('selection-chip-clear').click();
  await expect(page.getByTestId('selection-chip')).toHaveCount(0);
  await expectAlive(alex);
  await close(alex);
});
