import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { close, MOCK_URL, open, startChat, typeAndSend, waitForAnswer } from './helpers';
import { shoot } from './reflow';

/**
 * SVG drawings. An ```svg fence is drawn as a picture card. Select picks an element (the sun)
 * and the model's restyle through selection_edit makes v2 in place; Edit moves, recolours and
 * renames by hand as v3 and the model hears of it with the next message; Restore copies v1
 * forward. On a phone the editor's tools show their names at the bottom.
 */

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? (content as { text?: string }[]).map((part) => part.text ?? '').join('\n')
    : String(content ?? '');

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
      .filter((text) => text.includes(marker) && !text.startsWith('# Current Chat'));
    return prompts[prompts.length - 1] ?? '';
  } finally {
    await mock.dispose();
  }
}

const card = (page: Page) => page.getByTestId('svg-card').first();
const shotOf = (page: Page, testInfo: TestInfo, state: string) =>
  shoot(page, 'svg-edit', state, testInfo);

test('select the sun, the model recolours it as v2, a hand edit is v3, Restore brings v1 back', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 860 } });
  const { page } = alex;
  const id = await startChat(alex, 'draw a logo e2e-svg', { until: 'Here is the logo' });
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('[data-sel-path="node/sun"]')).toBeVisible();
  await shotOf(page, testInfo, 'card');

  await card(page).getByTestId('svg-select').click();
  await card(page).locator('[data-sel-path="node/sun"]').click();
  await expect(page.getByTestId('selection-chip')).toHaveText(/^1 node - Shop logo/);
  await typeAndSend(page, 'make this red sel-e2e-red');
  await waitForAnswer(alex, id, 'Edited v1 -> v2', 60_000);
  await expect(card(page)).toHaveAttribute('data-version', '2', { timeout: 30_000 });
  await expect(card(page).locator('[data-sel-path="node/sun"]')).toHaveAttribute('fill', '#f66');
  expect(await receivedPrompt('sel-e2e-red')).toContain('svg "Shop logo"');

  await card(page).getByTestId('svg-edit-open').click();
  const stage = page.getByTestId('svg-edit-stage');
  const sun = stage.locator('[data-sel-path="node/sun"]');
  const b = (await sun.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 + 10, { steps: 6 });
  await page.mouse.up();
  await page.getByTestId('svg-edit-fill').click();
  await page.getByTestId('svg-edit-swatch-0090ff').click();
  await stage.locator('[data-sel-path="label/name"]').click();
  await page.getByTestId('svg-edit-words').fill('Sam shop');
  await page.getByTestId('svg-edit-words-apply').click();
  await shotOf(page, testInfo, 'editor');
  await expect(page.getByTestId('svg-edit-save')).toHaveText('Save as v3');
  await page.getByTestId('svg-edit-save').click();
  await expect(page.getByTestId('svg-edit-dialog')).toHaveCount(0, { timeout: 30_000 });
  await expect(card(page)).toHaveAttribute('data-version', '3', { timeout: 30_000 });
  const moved = card(page).locator('[data-sel-path="node/sun"]');
  await expect(moved).toHaveAttribute('fill', '#0090ff');
  await expect(moved).toHaveAttribute('transform', /^translate\(/);
  await expect(card(page).locator('[data-sel-path="label/name"]')).toHaveText('Sam shop');
  await typeAndSend(page, 'looks good e2e-after-svg');
  await expect
    .poll(() => receivedPrompt('e2e-after-svg'), { timeout: 30_000 })
    .toContain('edited svg "Shop logo" v2 -> v3 (move, fill, text)');

  await card(page).getByTestId('version-older').click();
  await card(page).getByTestId('version-older').click();
  await card(page).getByTestId('version-restore').click();
  await expect(card(page)).toHaveAttribute('data-version', '4', { timeout: 30_000 });
  await expect(card(page).locator('[data-sel-path="node/sun"]')).toHaveAttribute('fill', '#f5a623');
  await page.mouse.move(0, 0);
  await shotOf(page, testInfo, 'restored');
  await close(alex);
});

test('on a phone the editor shows every tool by name at the bottom, and Delete with Undo', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  const { page } = alex;
  await startChat(alex, 'draw a logo e2e-svg', { until: 'Here is the logo' });
  await card(page).getByTestId('svg-edit-open').click();
  const tools = page.getByTestId('svg-edit-tools');
  const box = (await tools.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(812 - 4);
  for (const name of ['Bigger', 'Smaller', 'Fill', 'Outline', 'Text', 'Delete']) {
    await expect(tools.getByRole('button', { name, exact: true })).toHaveText(name);
  }
  await page.getByTestId('svg-edit-stage').locator('[data-sel-path="node/sun"]').click();
  await page.getByTestId('svg-edit-bigger').click();
  await shotOf(page, testInfo, 'phone-editor');
  await page.getByTestId('svg-edit-delete').click();
  await expect(
    page.getByTestId('svg-edit-stage').locator('[data-sel-path="node/sun"]'),
  ).toHaveCount(0);
  await page.getByTestId('svg-edit-undo').click();
  await expect(
    page.getByTestId('svg-edit-stage').locator('[data-sel-path="node/sun"]'),
  ).toHaveCount(1);
  await close(alex);
});
