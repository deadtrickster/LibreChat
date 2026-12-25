import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, landingSettled, open } from './helpers';

/**
 * A room line that carries a text file (a page the browser extension sent) draws it as a chip with
 * its name and size, never as a broken picture; a tap opens the text in a viewer that offers the
 * download. In a room and in a dm, on a phone and a desktop, light and dark.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS = process.env.E2E_SHOTS_DIR ?? '';
const SEAT = 'letibot@box1';
const PAGE = 'URL: https://example.org/article\n\nThe article as the extension read it.\n';

const VIEWPORTS = [
  { width: 390, height: 844, phone: true },
  { width: 1440, height: 900, phone: false },
];
const THEMES = ['light', 'dark'] as const;

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await landingSettled(page);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function seed(mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  const line = {
    author: SEAT,
    kind: 'external',
    unread: false,
    text: 'the page you sent',
    pictures: [
      { name: 'page.txt', text: PAGE },
      { name: 'shot.png', w: 320, h: 200 },
    ],
  };
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        { room: 'host', members: 3, lines: [line] },
        { room: 'dm', members: 2, lines: [{ ...line, to: 'operator' }] },
      ],
      seats: [
        { name: SEAT, id: 'box1/cc-1', kind: 'external', doing: 'reading pages' },
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
      ],
    },
  });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

async function openRooms(page: Page, phone: boolean) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Rooms' });
    await expect(item).toBeVisible();
    if (await panel.isVisible().catch(() => false)) {
      // Already the open panel: close the switcher's menu so it does not cover the list.
      await page.keyboard.press('Escape');
      await expect(item).toHaveCount(0);
    } else {
      await item.click();
    }
  } else {
    const button = page.getByTestId('nav-panel-letibot-rooms');
    await expect(button).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await button.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

async function checkLine(page: Page, panel: ReturnType<Page['getByTestId']>, name: string) {
  const line = panel.getByTestId('letibot-room-message').last();
  const chip = line.getByTestId('letibot-room-filechip');
  await expect(chip).toHaveCount(1);
  await expect(chip.getByTestId('letibot-room-filechip-name')).toHaveText('page.txt');
  await expect(chip.getByTestId('letibot-room-filechip-size')).toHaveText(/\d+ B/);
  await expect(chip).toHaveAttribute('data-mime', 'text/plain');
  // The picture beside it is still a picture, and the text file is never one.
  await expect(line.getByTestId('letibot-room-picture')).toHaveCount(1);
  await expect(line.locator('img[alt="page.txt"]')).toHaveCount(0);
  const box = (await chip.boundingBox())!;
  const width = page.viewportSize()!.width;
  expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  await shot(page, `${name}-line`);
  await chip.click();
  const viewer = page.getByTestId('letibot-room-filechip-viewer');
  await expect(viewer).toBeVisible();
  await expect(viewer).toContainText('The article as the extension read it.');
  await expect(viewer.getByTestId('letibot-room-filechip-download')).toBeVisible();
  // The dialog fades in: shoot it once its animations are done.
  await page.evaluate(() =>
    Promise.race([
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished.catch(() => null)),
      ),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]),
  );
  await shot(page, `${name}-viewer`);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
}

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${viewport.width}x${viewport.height}-${theme}`;
    test(`a text file on a room line and in a dm is a chip that opens as text ${tag}`, async ({
      browser,
    }) => {
      const alex = await open(browser, 'alex', {
        viewport: { width: viewport.width, height: viewport.height },
        ...(viewport.phone ? { hasTouch: true, isMobile: true } : {}),
      });
      const mock = await pwRequest.newContext({ baseURL: MOCK });
      try {
        await alex.page.context().addInitScript((chosen) => {
          localStorage.setItem('color-theme', chosen);
        }, theme);
        const key = await alex.api.put('/api/keys', {
          data: {
            name: 'letibot',
            value: JSON.stringify({ apiKey: 'e2e-token' }),
            expiresAt: null,
          },
        });
        expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
        await seed(mock);
        const page = alex.page;

        let panel = await openRooms(page, viewport.phone);
        await panel.locator('[data-testid="letibot-room-row"][data-room="host"]').click();
        await checkLine(page, panel, `room-file-${tag}`);

        // The panel reopens on the room it last showed; the dm list is one level up.
        await page.evaluate(() => sessionStorage.removeItem('letibot:open-room'));
        panel = await openRooms(page, viewport.phone);
        await panel.locator(`[data-testid="letibot-dm-row"][data-peer="${SEAT}"]`).click();
        await checkLine(page, panel, `dm-file-${tag}`);
        expect(alex.errors, 'no page errors').toEqual([]);
      } finally {
        await close(alex);
        await mock.dispose();
      }
    });
  }
}
