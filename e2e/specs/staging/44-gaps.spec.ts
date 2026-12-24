import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, open } from './helpers';

/**
 * Gap rows 4, 5 and 6: a line pushed to an open room is filed in without reading the room again,
 * a pinned room announcement is a banner at the top until it is unpinned, a head key that stopped
 * working is one banner instead of failed panels, and this server going away says "back soon".
 * Row 10, search in a room, is spec 43's.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

type LogRow = { t: number; method: string; path: string };

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function reads(mock: APIRequestContext, want: string, since: number): Promise<number> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) => row.t >= since && row.method === 'GET' && row.path.split('?')[0] === want,
  ).length;
}

async function openRooms(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  const rail = page.getByTestId('nav-panel-letibot-rooms');
  await expect(rail).toBeVisible();
  if (!(await panel.isVisible().catch(() => false))) {
    await rail.click();
  }
  await expect(panel).toBeVisible();
  return panel;
}

const banner = (page: Page, kind: string) =>
  page.locator(`[data-testid="letibot-top-banner"][data-banner="${kind}"]`);

test('a line pushed to the open room is filed in without reading the room again', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        { room: 'host', members: 3, lines: [{ text: 'the gate is green', unread: false }] },
        { room: 'project/abc', members: 2, label: 'artifacts', lines: [] },
      ],
    },
  });
  expect(seeded.ok()).toBeTruthy();

  const panel = await openRooms(alex.page);
  await panel.locator('[data-testid="letibot-room-row"][data-room="host"]').click();
  const lines = panel.getByTestId('letibot-room-message');
  await expect(lines).toHaveCount(1);
  /* The stream is open once the coordinator holds a subscriber; give the first frame a moment. */
  await alex.page.waitForTimeout(1_000);

  const since = Date.now() / 1000;
  for (const [room, text] of [
    ['host', 'pushed into the open room'],
    ['project/abc', 'said in another room'],
  ]) {
    const said = await mock.post('/_mock/head/rooms/say', { data: { room, text } });
    expect(said.status()).toBe(201);
  }
  await expect(lines).toHaveCount(2);
  await expect(lines.last()).toContainText('pushed into the open room');
  await expect(panel).not.toContainText('said in another room');
  await alex.page.waitForTimeout(1_500);
  expect(await reads(mock, '/head/v1/rooms/host/messages', since)).toBe(0);
  expect(await reads(mock, '/head/v1/rooms', since)).toBeGreaterThan(0);
  await shot(alex.page, testInfo, 'pushed-line-1440x900-light');
  await close(alex);
  await mock.dispose();
});

test('a pinned announcement is a banner with no dismiss until it is unpinned', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  const pinned = { by: 'operator', ms: Date.now() - 60_000 };
  await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        {
          room: 'host',
          lines: [
            {
              text: 'the chat moves to a new build at 21:00, back by 21:10',
              author: 'deploy@box2',
              say: 'announce',
              pinned,
            },
            { text: 'a decision, pinned, is not a banner', say: 'decision', pinned },
            {
              text: 'box2 reboots for a kernel update tonight',
              author: 'ops@box2',
              say: 'announce',
              pinned: { by: 'operator', ms: Date.now() - 120_000 },
            },
          ],
        },
      ],
    },
  });

  const { page } = alex;
  await page.goto('/c/new');
  const first = banner(page, 'announce');
  await expect(first).toHaveCount(1);
  await expect(first.getByTestId('letibot-banner-text')).toHaveText(
    'the chat moves to a new build at 21:00, back by 21:10',
  );
  await expect(first.getByTestId('letibot-banner-meta')).toHaveText(
    'deploy@box2 in host, pinned by operator',
  );
  await expect(first.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('letibot-banner-more')).toHaveText('1 more announcement');
  await shot(page, testInfo, 'announce-1440x900-light');
  await page.getByTestId('letibot-banner-more').click();
  await expect(banner(page, 'announce')).toHaveCount(2);
  await expect(page.getByTestId('letibot-top-banners')).not.toContainText('a decision, pinned');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, testInfo, 'announce-open-390x844-light');

  const off = await alex.api.post('/api/letibot/rooms/host/pins', {
    data: { endpoint: 'letibot', seq: 1, on: false },
  });
  expect(off.ok(), `unpin: ${off.status()}`).toBeTruthy();
  await page.reload();
  await expect(banner(page, 'announce')).toHaveCount(1);
  await expect(page.getByTestId('letibot-banner-text')).toHaveText(
    'box2 reboots for a kernel update tonight',
  );
  await close(alex);
  await mock.dispose();
});

test('a head key that stopped working is one banner, and the panels do not refresh the login', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await mock.post('/_mock/head/rooms', { data: { rooms: [{ room: 'host', lines: [] }] } });
  const { page } = alex;
  await page.goto('/c/new');
  await expect(page.getByTestId('nav-panel-letibot-rooms')).toBeVisible();
  await expect(banner(page, 'key')).toHaveCount(0);

  await mock.post('/_mock/head/key', { data: { rejected: true } });
  const refreshes: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/auth/refresh')) {
      refreshes.push(r.url());
    }
  });
  const read = await alex.api.get('/api/letibot/rooms?endpoint=letibot');
  expect(read.status()).toBe(502);
  await page.reload();
  await expect(banner(page, 'key')).toBeVisible();
  await expect(banner(page, 'key')).toContainText('Your letibot key stopped working');
  await expect(banner(page, 'head')).toHaveCount(0);
  await shot(page, testInfo, 'key-rejected-1440x900-light');
  await page.getByTestId('letibot-banner-pair').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1_000);
  expect(refreshes.length, `token refreshes: ${refreshes.join(', ')}`).toBeLessThanOrEqual(1);

  await mock.post('/_mock/head/key', { data: { rejected: false } });
  await page.reload();
  await expect(page.getByTestId('nav-panel-letibot-rooms')).toBeVisible();
  await expect(banner(page, 'key')).toHaveCount(0);
  await close(alex);
  await mock.dispose();
});

test('this server going away says back soon, and the banner leaves when it answers', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await page.goto('/c/new');
  await page.route('**/health', (r) => r.fulfill({ status: 503, body: 'down' }));
  await page.route('**/api/letibot/banners**', (r) => r.abort());
  await page.route('**/api/convos**', (r) => r.abort());
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(banner(page, 'restarting')).toBeVisible({ timeout: 20_000 });
  await expect(banner(page, 'restarting')).toContainText('The chat server is restarting');
  await shot(page, testInfo, 'restarting-1440x900-light');
  await page.unroute('**/health');
  await page.unroute('**/api/letibot/banners**');
  await page.unroute('**/api/convos**');
  await expect(banner(page, 'restarting')).toHaveCount(0, { timeout: 15_000 });
  await close(alex);
});
