import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, open, testPng } from './helpers';

/**
 * A long room opens on its newest line, or on the first line from someone else after the reader's
 * mark. Scrolled up, a new line does not move the reader: a pill offers the way down.
 *
 * Pictures in the rooms: the composer attaches them from the picker, a drop or a paste, shows them
 * before Send and uploads each at once; the line names them, draws them as thumbnails, and a tap
 * opens the app's own full-screen viewer. A phone photo over the room's 8 MiB is drawn smaller in
 * the browser, so the room only ever sees a JPEG under the cap. A dm carries pictures the same way.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SEAT = 'letibot@box1';
const CAP = 8 * 1024 * 1024;

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

/** A PNG of noise: it does not compress, so a phone-sized one is over the room's cap. */
function noisePng(width: number, height: number): Buffer {
  const rows = crypto.randomBytes((1 + width * 3) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (1 + width * 3)] = 0;
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedBox(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        {
          room: 'host',
          members: 3,
          lines: [{ text: 'the gate is green', unread: false }],
        },
      ],
      seats: [
        { name: SEAT, id: 'box1/cc-1', kind: 'external', doing: 'coordinating the fleet' },
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
      ],
    },
  });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

async function openRooms(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'letibot rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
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

type LogRow = { t: number; method: string; path: string; body?: Record<string, unknown> };

async function posts(mock: APIRequestContext, room: string, since: number) {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) =>
      row.t >= since &&
      row.method === 'POST' &&
      row.path.split('?')[0] === `/head/v1/rooms/${room}/messages`,
  );
}

/** Every thumbnail of the newest line has its bytes on screen. */
async function picturesDrawn(page: Page, count: number) {
  const thumbs = page
    .getByTestId('letibot-room-message')
    .last()
    .getByTestId('letibot-room-picture');
  await expect(thumbs).toHaveCount(count);
  await expect
    .poll(() =>
      thumbs.evaluateAll((all) =>
        all.every(
          (b) => ((b.querySelector('img') as HTMLImageElement | null)?.naturalWidth ?? 0) > 0,
        ),
      ),
    )
    .toBe(true);
}

test('pictures picked, dropped and pasted go up at once and the line draws and opens them', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);
  const page = alex.page;

  const panel = await openRooms(page);
  await panel.locator('[data-testid="letibot-room-row"][data-room="host"]').click();
  const composer = panel.getByTestId('letibot-room-composer');
  await expect(composer.getByTestId('letibot-room-attach')).toBeVisible();

  /* The picker: two pictures, shown before anything is said. */
  await composer.getByTestId('letibot-room-file').setInputFiles([
    { name: 'dashboard.png', mimeType: 'image/png', buffer: testPng(640, 360, [40, 120, 220]) },
    { name: 'phone.png', mimeType: 'image/png', buffer: testPng(300, 600, [200, 80, 40]) },
  ]);
  const ready = composer.locator(
    '[data-testid="letibot-room-pending-picture"][data-state="ready"]',
  );
  await expect(ready).toHaveCount(2);

  /* A drop on the composer, as a desktop drag of a file does it. */
  const dropped = testPng(200, 200, [60, 160, 90]).toString('base64');
  const transfer = await page.evaluateHandle((b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'dropped.png', { type: 'image/png' }));
    return data;
  }, dropped);
  await composer.dispatchEvent('dragover', { dataTransfer: transfer });
  await composer.dispatchEvent('drop', { dataTransfer: transfer });
  await expect(ready).toHaveCount(3);

  /* A paste into the field: the picture is attached and the field keeps no text for it. */
  await composer.getByTestId('letibot-room-input').evaluate((field, b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }));
    field.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    );
  }, dropped);
  await expect(ready).toHaveCount(4);
  await expect(composer.getByTestId('letibot-room-attach')).toBeDisabled();
  await shot(page, testInfo, 'room-pictures-pending-1440x900-light');

  /* One removed, then said with words: the line names the three left, in order. */
  await composer.getByTestId('letibot-room-pending-remove').last().click();
  await expect(ready).toHaveCount(3);
  await composer.getByTestId('letibot-room-input').fill('three screens');
  const sentAt = Date.now() / 1000;
  await composer.getByTestId('letibot-room-send').click();
  await expect.poll(async () => (await posts(mock, 'host', sentAt)).length).toBe(1);
  const [said] = await posts(mock, 'host', sentAt);
  const named = said.body?.attachments as { id: string; name: string }[];
  expect(named.map((a) => a.name)).toEqual(['dashboard.png', 'phone.png', 'dropped.png']);
  expect(named.every((a) => /^[0-9a-f]{64}$/.test(a.id))).toBe(true);
  await expect(composer.getByTestId('letibot-room-pending-picture')).toHaveCount(0);

  /* The line: its words without the references, three thumbnails, and the viewer on a tap. */
  const row = panel.getByTestId('letibot-room-message').last();
  await expect(row).toContainText('three screens');
  await expect(row).not.toContainText('blob:');
  await picturesDrawn(page, 3);
  await shot(page, testInfo, 'room-pictures-line-1440x900-light');
  await row.getByTestId('letibot-room-picture').nth(1).click();
  const viewer = page.getByRole('dialog');
  await expect(viewer).toBeVisible();
  await expect
    .poll(() =>
      viewer
        .locator('img')
        .evaluateAll((imgs) => imgs.some((i) => (i as HTMLImageElement).naturalWidth === 300)),
    )
    .toBe(true);
  await shot(page, testInfo, 'room-pictures-viewer-1440x900-light');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await close(alex);
  await mock.dispose();
});

test('a phone photo over the cap is drawn smaller first, and a dm carries pictures too', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);
  const page = alex.page;
  const huge = noisePng(2400, 1500);
  expect(huge.length).toBeGreaterThan(CAP);

  const panel = await openRooms(page);
  await panel
    .locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT}"]`)
    .getByTestId('letibot-seat-message')
    .click();
  const composer = panel.getByTestId('letibot-room-composer');
  await composer
    .getByTestId('letibot-room-file')
    .setInputFiles([{ name: 'IMG_0001.png', mimeType: 'image/png', buffer: huge }]);
  await expect(
    composer.locator('[data-testid="letibot-room-pending-picture"][data-state="ready"]'),
  ).toHaveCount(1, { timeout: 60_000 });
  await shot(page, testInfo, 'room-pictures-dm-pending-390x844-light');

  const sentAt = Date.now() / 1000;
  await composer.getByTestId('letibot-room-send').click();
  await expect.poll(async () => (await posts(mock, 'dm', sentAt)).length).toBe(1);
  const [said] = await posts(mock, 'dm', sentAt);
  expect(said.body?.to).toBe(SEAT);
  expect((said.body?.attachments as { name: string }[])[0].name).toBe('IMG_0001.jpg');

  /* What the room stored: a JPEG under the cap, no wider than 2560 px. */
  const read = await mock.get('/head/v1/rooms/dm/messages?last=1', {
    headers: { authorization: 'Bearer e2e-token' },
  });
  const line = (await read.json()).messages[0];
  const stored = line.attachments[0];
  expect(stored.mime).toBe('image/jpeg');
  expect(stored.bytes).toBeLessThan(CAP);
  expect(line.to).toBe(SEAT);

  await picturesDrawn(page, 1);
  await shot(page, testInfo, 'room-pictures-dm-line-390x844-light');
  await panel.getByTestId('letibot-room-picture').last().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, testInfo, 'room-pictures-dm-viewer-390x844-light');

  await close(alex);
  await mock.dispose();
});

test('a long room opens on its newest line, then on the first unread, and holds a reader who scrolled up', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', { viewport: { width: 390, height: 844 } });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  const lines: Record<string, unknown>[] = Array.from({ length: 30 }, (_, i) => ({
    text: `line ${i + 1} of a long room`,
    unread: false,
  }));
  lines.splice(26, 0, {
    text: 'the two screens',
    unread: false,
    pictures: [
      { w: 640, h: 360, name: 'wide.png' },
      { w: 300, h: 600, name: 'tall.png' },
    ],
  });
  const seeded = await mock.post('/_mock/head/rooms', {
    data: { rooms: [{ room: 'host', members: 3, lines }] },
  });
  expect(seeded.ok()).toBeTruthy();
  const page = alex.page;
  const panel = await openRooms(page);
  const host = panel.locator('[data-testid="letibot-room-row"][data-room="host"]');
  const rows = panel.getByTestId('letibot-room-message');
  const scroller = panel.getByTestId('letibot-room-messages').locator('..');

  /* First visit: everything is read, so the room opens on its newest line. */
  await host.click();
  await expect(rows.last()).toBeInViewport();
  await expect(rows.first()).not.toBeInViewport();
  /* The pictures above it load into boxes already their size: the newest line stays put. */
  await expect
    .poll(() =>
      panel
        .getByTestId('letibot-room-picture')
        .evaluateAll((all) =>
          all.every(
            (b) => ((b.querySelector('img') as HTMLImageElement | null)?.naturalWidth ?? 0) > 0,
          ),
        ),
    )
    .toBe(true);
  await expect(rows.last()).toBeInViewport();
  expect(
    await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
  ).toBeLessThan(40);
  await shot(page, testInfo, 'room-long-newest-390x844-light');

  /* Thirty lines while away, more than a screen even grouped: the room opens on the first. */
  await panel.getByTestId('letibot-room-back').click();
  for (let n = 1; n <= 30; n++) {
    await mock.post('/_mock/head/rooms/say', { data: { room: 'host', text: `missed ${n}` } });
  }
  await expect(host.getByTestId('letibot-room-unread')).toHaveText('30');
  await host.click();
  const missed = rows.filter({ hasText: /missed 1$/ });
  await expect(missed).toBeInViewport();
  await expect(rows.last()).not.toBeInViewport();
  const [top, at] = await Promise.all([scroller.boundingBox(), missed.boundingBox()]);
  expect(Math.abs((at?.y ?? 0) - (top?.y ?? 0))).toBeLessThan(4);
  await shot(page, testInfo, 'room-long-first-unread-390x844-light');

  /* Scrolled up, a new line leaves the reader where they are and shows the pill. */
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
  await mock.post('/_mock/head/rooms/say', {
    data: { room: 'host', text: 'said while reading up' },
  });
  const pill = panel.getByTestId('letibot-room-new-lines');
  await expect(pill).toBeVisible();
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(0);
  await shot(page, testInfo, 'room-long-pill-390x844-light');
  await pill.click();
  await expect(rows.last()).toContainText('said while reading up');
  await expect(rows.last()).toBeInViewport();
  await expect(pill).toHaveCount(0);

  /* At the newest line, the next one is simply followed. */
  await mock.post('/_mock/head/rooms/say', { data: { room: 'host', text: 'and one more' } });
  await expect(rows.last()).toContainText('and one more');
  await expect(rows.last()).toBeInViewport();
  await expect(pill).toHaveCount(0);

  await close(alex);
  await mock.dispose();
});
