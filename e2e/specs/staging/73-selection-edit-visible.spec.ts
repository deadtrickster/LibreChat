import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { close, MOCK_URL, open, startChat, typeAndSend, waitForAnswer } from './helpers';
import { shoot } from './reflow';

/**
 * The model's picture edit shows in its own reply in a native chat, not only on the picture far
 * up the chat: the new version with Before one tap away, on a phone and on a desktop, light and
 * dark, and still there after a reload. A failed edit shows its error in the reply, and the
 * model is told the same error.
 */

async function imagegen(body: Record<string, unknown> = {}) {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    await mock.post('/_mock/imagegen', { data: body });
  } finally {
    await mock.dispose();
  }
}

const picture = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ }).first();

/** The street picture with a rectangle round the car, the editor closed again. */
async function selectCar(page: Page) {
  const pic = picture(page);
  await pic.scrollIntoViewIfNeeded();
  await expect
    .poll(() => pic.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await pic.hover();
  await page.getByTestId('image-select-open').first().click();
  await page.getByTestId('image-tool-rect').click();
  const b = (await page.getByTestId('image-select-box').boundingBox())!;
  const at = (x: number, y: number): [number, number] => [
    b.x + (x / 480) * b.width,
    b.y + (y / 300) * b.height,
  ];
  await page.mouse.move(...at(190, 170));
  await page.mouse.down();
  await page.mouse.move(...at(330, 250), { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('image-select-label')).toContainText('region');
  await page.getByTestId('image-select-done').click();
  await expect(page.getByTestId('selection-chip')).toBeVisible();
}

/** The last message on screen: the model's reply to the edit. */
const reply = (page: Page) => page.locator('[data-testid="message-body"]').last();

async function drawn(page: Page) {
  const card = reply(page).getByTestId('selection-edit-picture');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  await expect
    .poll(
      () =>
        card
          .getByTestId('selection-edit-picture-img')
          .evaluate((img: HTMLImageElement) => (img.complete ? img.naturalWidth : 0))
          .catch(() => 0),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  return card;
}

const shotOf = (page: Page, testInfo: TestInfo, state: string) =>
  shoot(page, 'selection-edit-visible', state, testInfo);

test.beforeEach(async () => {
  await imagegen({ down: false, reset: true });
});

for (const size of [
  { width: 390, height: 844, phone: true },
  { width: 1440, height: 900, phone: false },
]) {
  test(`an applied picture edit shows in the reply at ${size.width}x${size.height}`, async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex', {
      viewport: { width: size.width, height: size.height },
      hasTouch: size.phone,
    });
    const { page } = alex;
    await alex.context.addInitScript(() => localStorage.setItem('color-theme', 'light'));
    const id = await startChat(alex, 'draw a street e2e-street', { until: 'Tool finished' });
    await selectCar(page);
    await typeAndSend(page, 'replace the car with a bicycle sel-e2e-bicycle');
    await waitForAnswer(alex, id, 'Edited v1 -> v2', 60_000);

    const card = await drawn(page);
    await expect(card).toHaveAttribute('data-version', '2');
    await expect(card).toContainText('v1 to v2');
    await expect(card).toBeInViewport();
    /* The picture itself sits in the first reply; the edit is shown in this one too. */
    await expect(page.locator('[data-testid="message-body"]').last()).toContainText(
      'Edited v1 -> v2',
    );
    await page.mouse.move(0, 0);
    await shotOf(page, testInfo, 'edited');

    const after = await card.getByTestId('selection-edit-picture-img').getAttribute('src');
    await card.getByTestId('selection-edit-picture-before').click();
    await expect(card.getByTestId('selection-edit-picture-before')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect
      .poll(() => card.getByTestId('selection-edit-picture-img').getAttribute('src'), {
        timeout: 30_000,
      })
      .not.toBe(after);
    await shotOf(page, testInfo, 'edited-before');

    await page.evaluate(() => localStorage.setItem('color-theme', 'dark'));
    await alex.context.addInitScript(() => localStorage.setItem('color-theme', 'dark'));
    await page.reload();
    const again = await drawn(page);
    await expect(again).toHaveAttribute('data-version', '2');
    await page.mouse.move(0, 0);
    await shotOf(page, testInfo, 'edited');
    await close(alex);
  });
}

test('a failed picture edit shows its error in the reply, and the model is told it', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const { page } = alex;
  const id = await startChat(alex, 'draw a street e2e-street', { until: 'Tool finished' });
  await selectCar(page);
  await imagegen({ down: true });
  await typeAndSend(page, 'replace the car with a bicycle sel-e2e-bicycle');
  await waitForAnswer(alex, id, 'The edit did not apply', 60_000);
  const failed = reply(page).getByTestId('selection-edit-picture-failed');
  await expect(failed).toBeVisible({ timeout: 30_000 });
  await expect(failed).toContainText('the image editor is unreachable');
  await expect(reply(page).getByTestId('selection-edit-picture')).toHaveCount(0);
  await expect(reply(page)).toContainText(
    'The edit did not apply: the image editor is unreachable',
  );
  await failed.scrollIntoViewIfNeeded();
  await shotOf(page, testInfo, 'failed');
  await imagegen({ down: false });
  await close(alex);
});
