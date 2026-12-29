import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, open, viewports } from './helpers';
import type { Session } from './helpers';

/**
 * A dm longer than one window. "Load older" in a dm with letibot made the whole conversation
 * disappear: the dm opens at the room's cap, and the wider window it asked for was refused. Older
 * lines are read a page back with `before`, and an empty page keeps every line on screen.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SEAT = 'letibot@box1';
const OTHER = 'other@box2';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'dm-load-older');
const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [390, 844],
  [1280, 800],
];

type Seeded = { author: string; kind: string; to: string; text: string; ts: number };

/** `count` dm lines, every third one in the conversation with letibot, the rest another seat's. */
function dmLines(count: number): Seeded[] {
  const start = Math.floor(Date.now() / 1000) - count * 60;
  return Array.from({ length: count }, (_, index) => {
    const ts = start + index * 60;
    if (index % 3 !== 0) {
      return { author: OTHER, kind: 'session', to: 'operator', text: `other ${index}`, ts };
    }
    return index % 2 === 0
      ? { author: SEAT, kind: 'external', to: 'operator', text: `letibot says ${index}`, ts }
      : { author: 'operator', kind: 'operator', to: SEAT, text: `operator says ${index}`, ts };
  });
}

async function seed(s: Session, mock: APIRequestContext, lines: Seeded[], noBefore = false) {
  await mock.post('/_mock/head/reset');
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        { room: 'host', members: 3, lines: [{ text: 'the gate is green', unread: false }] },
        { room: 'dm', lines: lines.map((line) => ({ ...line, unread: false })) },
      ],
      seats: [
        { name: SEAT, id: 'box1/cc-1', kind: 'external', doing: 'coordinating the fleet' },
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
      ],
      no_before: noBefore,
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
  await expect(panel.getByTestId('letibot-room-message').first()).toBeVisible();
  return panel;
}

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const textsOf = (panel: ReturnType<Page['getByTestId']>) =>
  panel.getByTestId('letibot-room-message').allInnerTexts();

for (const [width, height] of VIEWPORTS) {
  test(`a dm longer than one window reads its earlier lines ${width}x${height}`, async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex', {
      viewport: { width, height },
      hasTouch: width < 1024,
    });
    const mock = await pwRequest.newContext({ baseURL: MOCK });
    try {
      const lines = dmLines(260);
      await seed(alex, mock, lines);
      const page = alex.page;
      const panel = await openDm(page);
      const before = await textsOf(panel);
      expect(before.some((text) => text.includes('letibot says 258'))).toBe(true);
      expect(before.some((text) => text.includes('letibot says 0'))).toBe(false);

      const older = panel.getByTestId('letibot-room-older');
      await older.scrollIntoViewIfNeeded();
      await shot(page, `dm-load-older-${width}x${height}-1-open`);
      await older.click();
      /* The button goes when the start is read, and also when the view lost its lines. */
      await expect(older).toHaveCount(0);
      await shot(page, `dm-load-older-${width}x${height}-2-older`);

      await expect(panel.getByTestId('letibot-room-empty')).toHaveCount(0);
      await expect(panel.getByText('letibot says 0', { exact: true })).toBeVisible();
      const after = await textsOf(panel);
      for (const text of before) {
        expect(after, 'every line shown before is still shown').toContain(text);
      }
      const ours = lines.filter((line) => line.author === SEAT || line.to === SEAT);
      expect(after).toHaveLength(ours.length);
      /* The first page of the conversation is its start: nothing older to offer. */
    } finally {
      await mock.dispose();
      await close(alex);
    }
  });
}

test('an empty older page keeps the dm and only takes the button away', async ({ browser }) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 800 } });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    /* Exactly one window: the window is full, so the button shows, and the page under it is empty. */
    await seed(alex, mock, dmLines(200));
    const page = alex.page;
    const panel = await openDm(page);
    const before = await textsOf(panel);
    await panel.getByTestId('letibot-room-older').click();
    await expect(panel.getByTestId('letibot-room-older')).toHaveCount(0);
    await expect(panel.getByTestId('letibot-room-empty')).toHaveCount(0);
    expect(await textsOf(panel)).toEqual(before);
    await shot(page, 'dm-load-older-empty-page-1280x800');
  } finally {
    await mock.dispose();
    await close(alex);
  }
});

test('a head that ignores `before` keeps the dm and repeats nothing', async ({ browser }) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 800 } });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await seed(alex, mock, dmLines(260), true);
    const page = alex.page;
    const panel = await openDm(page);
    const before = await textsOf(panel);
    await panel.getByTestId('letibot-room-older').click();
    await expect(panel.getByTestId('letibot-room-older')).toHaveCount(0);
    expect(await textsOf(panel)).toEqual(before);
  } finally {
    await mock.dispose();
    await close(alex);
  }
});
