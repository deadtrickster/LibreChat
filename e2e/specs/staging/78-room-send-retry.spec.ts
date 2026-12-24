import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, open, testPng } from './helpers';

/**
 * A room line that does not go keeps its words and pictures in the composer, says why under them
 * and offers Retry. Words typed in a room survive a reload of the page, and the update watcher
 * does not reload under a rooms draft.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SEAT = 'letibot@box1';
const THEMES = ['light', 'dark'] as const;
const SIZES = [
  { width: 320, height: 640 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 844, height: 390 },
];
const UNREACHABLE = {
  error: { code: 'head_unreachable', message: 'letibot head-api is unreachable' },
};

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, `${name}.png`));
  }
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedBox(mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [{ room: 'host', members: 2, lines: [{ text: 'the gate is green', unread: false }] }],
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
  const button = page.getByTestId('nav-panel-letibot-rooms');
  const drawer = page.getByTestId('header-open-sidebar-button');
  await expect
    .poll(async () => (await button.isVisible()) || (await drawer.isVisible()))
    .toBe(true);
  // The rail's button is drawn only in the desktop layout; anything narrower uses the drawer.
  if (!(await button.isVisible())) {
    await drawer.click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'letibot rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
  } else {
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

/** Fail the next `count` room posts as a restarting head-api does; later ones go through. */
async function failPosts(page: Page, count: number) {
  let left = count;
  await page.route('**/api/letibot/rooms/*/messages', async (route) => {
    if (route.request().method() === 'POST' && left > 0) {
      left -= 1;
      return route.fulfill({ status: 502, json: UNREACHABLE });
    }
    return route.fallback();
  });
}

test('a failed room line keeps its words and picture, says why and goes on Retry', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await letibotKey(alex);
  await seedBox(mock);
  const page = alex.page;
  await failPosts(page, 1);

  const panel = await openDm(page);
  const composer = panel.getByTestId('letibot-room-composer');
  await composer
    .getByTestId('letibot-room-file')
    .setInputFiles([{ name: 'shot.png', mimeType: 'image/png', buffer: testPng(640, 360) }]);
  await expect(
    composer.locator('[data-testid="letibot-room-pending-picture"][data-state="ready"]'),
  ).toHaveCount(1);
  await composer.getByTestId('letibot-room-input').fill('look at this');
  await expect(composer).toHaveAttribute('data-draft', 'true');
  await composer.getByTestId('letibot-room-send').click();

  const error = composer.getByTestId('letibot-room-error');
  await expect(error).toContainText('letibot head-api is unreachable');
  await expect(composer.getByTestId('letibot-room-input')).toHaveValue('look at this');
  await expect(composer.getByTestId('letibot-room-pending-picture')).toHaveCount(1);
  await expect(composer).toHaveAttribute('data-draft', 'true');
  await shot(page, testInfo, 'room-send-failed-1440x900-light');

  await composer.getByTestId('letibot-room-send-retry').click();
  await expect(error).toHaveCount(0);
  await expect(composer.getByTestId('letibot-room-input')).toHaveValue('');
  await expect(composer.getByTestId('letibot-room-pending-picture')).toHaveCount(0);
  await expect(composer).not.toHaveAttribute('data-draft', 'true');
  const line = panel.getByTestId('letibot-room-message').last();
  await expect(line).toContainText('look at this');
  await expect(line.getByTestId('letibot-room-picture')).toHaveCount(1);
  await close(alex);
  await mock.dispose();
});

test('words typed in a room come back after the page reloads', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await letibotKey(alex);
  await seedBox(mock);
  const page = alex.page;

  let panel = await openDm(page);
  await panel.getByTestId('letibot-room-input').fill('half a sentence');
  await page.reload();
  // The panel may come back open on the same dm; otherwise the dm is opened again.
  panel = page.getByTestId('letibot-rooms-panel');
  const input = panel.getByTestId('letibot-room-input');
  const restored = await input
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!restored) {
    panel = await openDm(page);
  }
  await expect(panel.getByTestId('letibot-room-input')).toHaveValue('half a sentence');
  await close(alex);
  await mock.dispose();
});

test('the failed-send line at every width, light and dark', async ({ browser }, testInfo) => {
  test.setTimeout(240_000);
  for (const theme of THEMES) {
    for (const size of SIZES) {
      const phone = size.width < 768;
      const alex = await open(browser, 'alex', {
        viewport: size,
        ...(phone ? { hasTouch: true, isMobile: true } : {}),
      });
      await alex.context.addInitScript(
        (value) => localStorage.setItem('color-theme', value),
        theme,
      );
      const mock = await pwRequest.newContext({ baseURL: MOCK });
      await letibotKey(alex);
      await seedBox(mock);
      await failPosts(alex.page, 1);
      const panel = await openDm(alex.page);
      const composer = panel.getByTestId('letibot-room-composer');
      await composer.getByTestId('letibot-room-input').fill('a line the room did not take');
      await composer.getByTestId('letibot-room-send').click();
      const retry = composer.getByTestId('letibot-room-send-retry');
      await expect(retry).toBeVisible();
      const box = await retry.boundingBox();
      expect(box, 'retry has a box').not.toBeNull();
      expect(box!.x + box!.width, `retry inside ${size.width}px`).toBeLessThanOrEqual(size.width);
      expect(box!.height, 'retry is a 40px target').toBeGreaterThanOrEqual(40);
      await shot(alex.page, testInfo, `room-send-failed-${theme}-${size.width}x${size.height}`);
      await close(alex);
      await mock.dispose();
    }
  }
});
