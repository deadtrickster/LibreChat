import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { close, open } from './helpers';

/**
 * The AGENTS list shows the seats a person works with.
 *
 * A seat the coordinator calls its own machinery, and one nobody has heard of for a day, are not in
 * it by default. The packages a seat started ride under it with a count instead of on lines of
 * their own, and one control — kept per browser, per endpoint — asks the head for the whole roster,
 * so what appears is what the box has and not merely what this browser happened to be sent. A head
 * that sends none of those verdicts gets the list it sent, with no control that does nothing.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

const ALICE = 'alice@box2';
const ALICE_ID = 'box2/s-alice';
const PACKAGE = 'pkg-1@box2';
const ORPHAN = 'pkg-3@box2';
const PLUMBING = 'plumb@box2';
const SILENT = 'quiet@box2';

/** The widths the vetting page compares, and the two of them the list is asserted at. */
const SHOT_SIZES: [number, number][] = [
  [1280, 800],
  [390, 844],
];
const CHECK_SIZES: [number, number][] = [
  [1280, 800],
  [390, 844],
];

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

/**
 * One box: a seat that started two packages, a package whose parent is not in the list, the room's
 * own machinery (verdict only: no kind and no id prefix this client knows), and a silent seat.
 */
async function seedSeats(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [{ room: 'host', members: 9, lines: [{ text: 'quiet', unread: false }] }],
      seats: [
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box2' },
        { name: ALICE, id: ALICE_ID, kind: 'external', doing: 'on the fold' },
        { name: PACKAGE, id: 'box2/s-pkg-1', kind: 'session', package: true, parent: ALICE_ID },
        {
          name: 'pkg-2@box2',
          id: 'box2/s-pkg-2',
          kind: 'session',
          package: true,
          parent: ALICE_ID,
        },
        {
          name: ORPHAN,
          id: 'box2/s-pkg-3',
          kind: 'session',
          package: true,
          parent: 'box2/s-nobody-listed',
        },
        { name: PLUMBING, id: 'box2/s-work-7', kind: 'session', infra: true },
        { name: SILENT, id: 'box2/s-quiet', kind: 'session', gone: true },
      ],
    },
  });
  expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
}

async function openRooms(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Rooms' });
    await expect(item).toBeVisible();
    /* Clicked even when the panel is already mounted: an open switcher menu would be in the picture. */
    await item.click();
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

const seatRow = (panel: Locator, name: string) =>
  panel.locator(`[data-testid="letibot-seat-row"][data-seat="${name}"]`);

/** A seat with a tail: the count and its open state ride on the entry that holds the packages. */
const seatEntry = (panel: Locator, name: string) =>
  panel.locator(`[data-testid="letibot-seat-entry"][data-seat="${name}"]`);

/** The `who` calls the relay made after `since`, with their query strings. */
async function whoPaths(mock: APIRequestContext, since: number): Promise<string[]> {
  const log: { t: number; path: string }[] = await (await mock.get('/_log')).json();
  return log
    .filter((row) => row.t >= since && row.path.split('?')[0] === '/head/v1/rooms/who')
    .map((row) => row.path);
}

test('the agents list folds the plumbing, the silent and the packages, and remembers showing all', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSeats(mock);

  /* The pictures first, at every width: a run that fails below still leaves the list it failed on. */
  for (const [width, height] of SHOT_SIZES) {
    await alex.page.setViewportSize({ width, height });
    await openRooms(alex.page);
    await shot(alex.page, testInfo, `agents-default-${width}x${height}-light`);
  }

  /* ---- the list a person works with ---- */
  const askedAt = Date.now() / 1000;
  for (const [width, height] of CHECK_SIZES) {
    await alex.page.setViewportSize({ width, height });
    const panel = await openRooms(alex.page);
    await expect(seatRow(panel, ALICE)).toBeVisible();
    await expect(seatRow(panel, ALICE)).toContainText('on the fold');
    /* A package whose parent is not listed keeps its own line: a fold swallows nothing. */
    await expect(seatRow(panel, ORPHAN)).toBeVisible();
    /* The machinery and the day-silent seat are not here at all, not merely folded. */
    await expect(seatRow(panel, PLUMBING)).toHaveCount(0);
    await expect(seatRow(panel, SILENT)).toHaveCount(0);
    await expect(panel.getByTestId('letibot-agents-infra')).toHaveCount(0);
    /* The packages ride under the seat that started them, counted, unopened. */
    const entry = seatEntry(panel, ALICE);
    await expect(entry).toHaveAttribute('data-children', '2');
    await expect(entry).toHaveAttribute('data-open', 'false');
    await expect(entry.getByTestId('letibot-seat-children')).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(seatRow(panel, PACKAGE)).toHaveCount(0);
    await expect(panel.getByTestId('letibot-agents-folded')).toContainText('2 folded away');
  }
  /* The default list is the head's folded roster: it was asked for without `all`. */
  expect((await whoPaths(mock, askedAt)).some((p) => p.includes('all=1'))).toBe(false);

  /* ---- opening one seat's tail ---- */
  await alex.page.setViewportSize({ width: 1280, height: 800 });
  const panel = await openRooms(alex.page);
  const alice = seatEntry(panel, ALICE);
  await alice.getByTestId('letibot-seat-children').click();
  const children = alice.getByTestId('letibot-seat-children-list');
  await expect(children.getByTestId('letibot-seat-row')).toHaveCount(2);
  await expect(seatRow(panel, PACKAGE)).toBeVisible();
  await expect(alice).toHaveAttribute('data-open', 'true');
  await expect(alice.getByTestId('letibot-seat-children')).toHaveAttribute('aria-expanded', 'true');
  await shot(alex.page, testInfo, 'agents-children-open-1280x800-light');
  /* A package is still somebody to message. */
  await seatRow(panel, PACKAGE).getByTestId('letibot-seat-message').click();
  await expect(panel.getByTestId('letibot-room-empty')).toContainText(PACKAGE);
  await panel.getByTestId('letibot-room-back').click();

  /* ---- the whole roster, on demand ---- */
  const showAll = panel.getByTestId('letibot-agents-show-all');
  await expect(showAll).toHaveAttribute('aria-pressed', 'false');
  const revealedAt = Date.now() / 1000;
  await showAll.click();
  await expect(showAll).toHaveAttribute('aria-pressed', 'true');
  await expect(seatRow(panel, PLUMBING)).toBeVisible();
  await expect(seatRow(panel, SILENT)).toBeVisible();
  /* One control opens one thing: the machinery is a seat like any other, not a second fold. */
  await expect(panel.getByTestId('letibot-agents-infra')).toHaveCount(0);
  /* The revealed seats are the head's roster, not what this browser was sent before. */
  expect((await whoPaths(mock, revealedAt)).some((p) => p.includes('all=1'))).toBe(true);
  await shot(alex.page, testInfo, 'agents-show-all-1280x800-light');

  /* ---- and the browser keeps that: a preference, not a fact ---- */
  await alex.page.reload();
  const again = await openRooms(alex.page);
  await expect(again.getByTestId('letibot-agents-show-all')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(seatRow(again, PLUMBING)).toBeVisible();
  await expect(seatRow(again, SILENT)).toBeVisible();

  await close(alex);
  await mock.dispose();
});
