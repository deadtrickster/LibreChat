import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, open, testPng } from './helpers';

/**
 * A picture pasted into a room dm shows as the picture in its line. A read of its bytes that
 * drops (the server restarting, a reader leaving) is asked again, so the line never settles on
 * "The picture could not be read." while the room holds the picture.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SEAT = 'letibot@box1';
const SHOTS = process.env.E2E_SHOTS_DIR ?? '';

async function seed(session: Awaited<ReturnType<typeof open>>, mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [{ room: 'host', members: 3, lines: [{ text: 'the gate is green', unread: false }] }],
      seats: [
        { name: SEAT, id: 'box1/cc-1', kind: 'external', doing: 'coordinating the fleet' },
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
      ],
    },
  });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

async function openDm(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  if ((page.viewportSize()?.width ?? 1440) <= 768) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    await page.locator('[role^="menuitem"]', { hasText: 'Rooms' }).click();
  } else {
    const button = page.getByTestId('nav-panel-letibot-rooms');
    await expect(button).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await button.click();
    }
  }
  await expect(panel).toBeVisible();
  await panel
    .locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT}"]`)
    .getByTestId('letibot-seat-message')
    .click();
  return panel;
}

test('a picture pasted into a dm shows as the picture, even when its first read drops', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await seed(alex, mock);
    const page = alex.page;
    const panel = await openDm(page);
    const composer = panel.getByTestId('letibot-room-composer');

    /* The first read of the picture's bytes drops, as it does when the server restarts. */
    let dropped = 0;
    await page.route('**/api/letibot/rooms/blobs/*', async (route) => {
      if (route.request().method() === 'GET' && dropped === 0) {
        dropped += 1;
        return route.abort('connectionreset');
      }
      return route.continue();
    });

    const png = testPng(640, 360, [40, 120, 200]).toString('base64');
    await composer.getByTestId('letibot-room-input').evaluate((field, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
      field.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, png);
    await expect(
      composer.locator('[data-testid="letibot-room-pending-picture"][data-state="ready"]'),
    ).toHaveCount(1, { timeout: 30_000 });
    await composer.getByTestId('letibot-room-input').fill('this is what i mean');
    await composer.getByTestId('letibot-room-send').click();

    const line = panel.getByTestId('letibot-room-message').last();
    const thumb = line.getByTestId('letibot-room-picture');
    await expect(thumb).toHaveCount(1, { timeout: 30_000 });
    await expect
      .poll(
        () =>
          thumb.evaluate(
            (b) => ((b.querySelector('img') as HTMLImageElement | null)?.naturalWidth ?? 0) > 0,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    expect(dropped).toBe(1);
    await expect(line.getByText('The picture could not be read.')).toHaveCount(0);
    await expect(line.getByTestId('letibot-room-picture-name')).toHaveText('image.png');
  } finally {
    await mock.dispose();
    await close(alex);
  }
});

for (const [width, height] of [
  [320, 640],
  [390, 844],
  [844, 390],
  [1440, 900],
] as const) {
  for (const theme of ['light', 'dark']) {
    test(`the dm composer's emoji picker ${width}x${height} ${theme}`, async ({ browser }) => {
      const alex = await open(browser, 'alex', {
        viewport: { width, height },
        hasTouch: width < 1024,
      });
      const mock = await pwRequest.newContext({ baseURL: MOCK });
      try {
        await seed(alex, mock);
        const page = alex.page;
        await page.evaluate((chosen) => localStorage.setItem('color-theme', chosen), theme);
        await page.reload();
        const panel = await openDm(page);
        const composer = panel.getByTestId('letibot-room-composer');
        const field = composer.getByTestId('letibot-room-input');
        await field.fill('so ');
        await composer.getByTestId('letibot-room-emoji-open').click();
        const picker = composer.getByTestId('letibot-room-emoji-picker');
        await expect(picker).toBeVisible();
        await expect(picker.getByTestId('letibot-room-emoji-search')).toBeFocused();
        if (SHOTS !== '') {
          await page.waitForTimeout(500);
          await page.screenshot({
            path: path.join(SHOTS, `emoji-picker-${width}x${height}-${theme}.png`),
          });
        }
        await picker.getByTestId('letibot-room-emoji-search').fill('clap');
        await picker.getByTestId('letibot-room-emoji-pick').first().click();
        await expect(picker).toHaveCount(0);
        await expect(field).toHaveValue('so 👏');
        await expect(field).toBeFocused();
      } finally {
        await mock.dispose();
        await close(alex);
      }
    });
  }
}
