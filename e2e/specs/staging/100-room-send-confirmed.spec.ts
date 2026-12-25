import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, open, testPng } from './helpers';

/**
 * A room that answers a post with an older line's seq (a request id replayed after a head-api
 * restart) said nothing. The composer shows the failure and keeps the words and the picture; Retry
 * sends them once the room takes lines again.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SEAT = 'letibot@box1';
const THEMES = ['light', 'dark'] as const;
const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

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

async function replay(mock: APIRequestContext, on: boolean) {
  const set = await mock.post('/_mock/head/rooms/replay', { data: { replay: on } });
  expect(set.ok(), `replay ${on}: ${set.status()}`).toBeTruthy();
}

async function openDm(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  const button = page.getByTestId('nav-panel-letibot-rooms');
  const drawer = page.getByTestId('header-open-sidebar-button');
  await expect
    .poll(async () => (await button.isVisible()) || (await drawer.isVisible()))
    .toBe(true);
  if (!(await button.isVisible())) {
    await drawer.click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
  } else if (!(await panel.isVisible().catch(() => false))) {
    await button.click();
  }
  await expect(panel).toBeVisible();
  await panel
    .locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT}"]`)
    .getByTestId('letibot-seat-message')
    .click();
  return panel;
}

test('a dm the room answers with an older seq is a failure the composer keeps, and Retry sends it', async ({
  browser,
}, testInfo) => {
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
      const page = alex.page;
      const panel = await openDm(page);
      const composer = panel.getByTestId('letibot-room-composer');

      // One line goes through first, so the room has an older seq to answer with.
      await composer.getByTestId('letibot-room-input').fill('an earlier line');
      await composer.getByTestId('letibot-room-send').click();
      await expect(composer.getByTestId('letibot-room-input')).toHaveValue('');
      await expect(panel.getByTestId('letibot-room-message').last()).toContainText(
        'an earlier line',
      );

      await replay(mock, true);
      await composer
        .getByTestId('letibot-room-file')
        .setInputFiles([{ name: 'image.png', mimeType: 'image/png', buffer: testPng(640, 360) }]);
      await expect(
        composer.locator('[data-testid="letibot-room-pending-picture"][data-state="ready"]'),
      ).toHaveCount(1);
      await composer.getByTestId('letibot-room-input').fill('mjs files are not colored');
      await composer.getByTestId('letibot-room-send').click();

      const error = composer.getByTestId('letibot-room-error');
      await expect(error).toContainText('was not said');
      await expect(composer.getByTestId('letibot-room-input')).toHaveValue(
        'mjs files are not colored',
      );
      await expect(composer.getByTestId('letibot-room-pending-picture')).toHaveCount(1);
      await expect(panel.getByTestId('letibot-room-message').last()).toContainText(
        'an earlier line',
      );
      const retry = composer.getByTestId('letibot-room-send-retry');
      await expect(retry).toBeVisible();
      const box = await retry.boundingBox();
      expect(box, 'retry has a box').not.toBeNull();
      expect(box!.x + box!.width, `retry inside ${size.width}px`).toBeLessThanOrEqual(size.width);
      await shot(page, testInfo, `room-dm-unconfirmed-${theme}-${size.width}x${size.height}`);

      await replay(mock, false);
      await retry.click();
      await expect(error).toHaveCount(0);
      await expect(composer.getByTestId('letibot-room-input')).toHaveValue('');
      const line = panel.getByTestId('letibot-room-message').last();
      await expect(line).toContainText('mjs files are not colored');
      await expect(line.getByTestId('letibot-room-picture')).toHaveCount(1);
      await shot(page, testInfo, `room-dm-sent-${theme}-${size.width}x${size.height}`);
      await close(alex);
      await mock.dispose();
    }
  }
});
