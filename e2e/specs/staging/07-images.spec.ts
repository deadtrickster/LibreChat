import { expect, test } from '@playwright/test';
import {
  answerOnScreen,
  close,
  conversationId,
  expectAlive,
  expectMessage,
  open,
  openChat,
  send,
  sharedChat,
  swipe,
  testPng,
  typeAndSend,
  waitForAnswer,
} from './helpers';

test("the member sees the owner's uploaded and generated images, gallery swipes", async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam', { hasTouch: true });
  const id = await sharedChat(alex, sam, 'images e2e-img-0');
  await openChat(alex, id, true);

  // An upload posted to the room.
  const uploaded = alex.page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await alex.page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'e2e-photo.png', mimeType: 'image/png', buffer: testPng() });
  expect((await uploaded).ok(), 'image upload').toBeTruthy();
  await typeAndSend(alex.page, 'photo e2e-img-1');
  await expectMessage(alex.page, 'photo e2e-img-1');

  // A generated image: the agent calls the image MCP tool.
  await typeAndSend(alex.page, '@bot e2e-image draw something');
  await answerOnScreen(alex, id, 'Tool finished');
  const alexImages = alex.page.getByRole('button', { name: /^View .* in dialog$/ });
  await expect(alexImages).toHaveCount(2, { timeout: 30_000 });

  await openChat(sam, id);
  const samImages = sam.page.getByRole('button', { name: /^View .* in dialog$/ });
  await expect(samImages, 'Sam sees both images').toHaveCount(2, { timeout: 30_000 });
  for (const img of await samImages.locator('img').all()) {
    await img.scrollIntoViewIfNeeded();
    const src = (await img.getAttribute('src')) ?? '';
    await expect
      .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), {
        message: `image ${src} loads for Sam`,
      })
      .toBeGreaterThan(0);
  }

  // The gallery: open the first, step with the keyboard, swipe both ways.
  await samImages.first().click();
  const counter = sam.page.getByTestId('media-gallery-counter');
  await expect(counter).toHaveText('1 / 2');
  await sam.page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('2 / 2');
  await expect(sam.page.getByRole('button', { name: 'Next' })).toBeDisabled();
  await swipe(sam.page, '[data-testid="dialog-image-surface"]', 220);
  await expect(counter).toHaveText('1 / 2');
  await swipe(sam.page, '[data-testid="dialog-image-surface"]', -220);
  await expect(counter).toHaveText('2 / 2');

  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
});

test('a letibot tool image is the same image attachment, and opens the lightbox', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const key = await alex.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await alex.page.goto('/c/new?endpoint=letibot&model=e2e-session%40staging');
  await expect(alex.page.getByTestId('text-input')).toBeVisible();
  await send(alex.page, 'e2e-media-image');
  await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  await waitForAnswer(alex, conversationId(alex.page), 'done-marker');

  // The fence's picture is the shared image attachment: the button a native tool's picture is, with
  // the item's own name, and it opens the same dialog.
  const picture = alex.page.getByRole('button', { name: 'View shot.png in dialog' });
  await expect(picture).toHaveCount(1, { timeout: 30_000 });
  await picture.scrollIntoViewIfNeeded();
  const img = picture.locator('img');
  await expect
    .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 30_000 })
    .toBe(8);
  await picture.click();
  const dialog = alex.page.getByTestId('dialog-image-surface');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('img').first()).toHaveJSProperty('naturalWidth', 8);
  await alex.page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expectAlive(alex);
  await close(alex);
});
