import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { apiAs, MOCK_URL, PASSWORD, USERS } from './helpers';

/**
 * The operator, 12-30 22:2x, on a seat's board page: "on this page swiotching betwenn open and
 * doing shifts the whole thing to right some 2-3 px".
 *
 * The seat board centres one card in a pane that scrolls only when the tab's rows run past the
 * fold. Open (20 rows) overflows it at every width and holds back the app's 0.5rem scrollbar;
 * Doing (1 row) never does — and the centred card moves by half that band between the two.
 * This spec pins the card's box to the same x and width across all five tabs at desktop and
 * phone sizes, and keeps the preconditions the bug needs in sight: Open overflows the pane and
 * its scrollbar takes layout space, Doing does not. It also shoots the Doing tab into
 * E2E_SHOTS_DIR before asserting, so the red run's picture is the before of the triptych.
 *
 * Run it headful under Xvfb — `E2E_HEADED=1 e2e/staging/run.sh <tag> 129-boards-tab-shift
 * --headed` — because headless Chromium draws overlay scrollbars that take no layout space;
 * the band check below fails the run with that instruction rather than pass it blind.
 */

const SEAT = 'box2/cc-7c1e4f09-2b6d-4a83-9f57-6e0d21b4a9c3';
const DAY = 24 * 60 * 60 * 1000;
const VIEWPORTS: [number, number][] = [
  [1280, 800],
  [1920, 1080],
  [390, 844],
  [844, 390],
];
const TABS = ['open', 'doing', 'for_you', 'quiet', 'done'] as const;
type Tab = (typeof TABS)[number];

/** Open shows the question, the doing row, both quiet rows and these: deep past the fold. */
const PLAIN_OPEN = 16;
const QUESTION = 'Cut the release tonight, or hold it for the reflow shots?';

function row(content: string, status = 'pending', by = 'model', needs: Record<string, unknown>[] = []) {
  return { content, status, by, when: null, needs };
}

/** A crowded seat: an Open tab twenty rows deep and a Doing tab one short row deep. */
function crowdedBoard(now: number) {
  return [
    row('Release gate \u2014 the operator picks the night', 'pending', 'model', [
      { kind: 'operator', content: QUESTION, options: ['tonight', 'after the shots'] },
    ]),
    row('Walk the board tabs at four widths', 'in_progress'),
    row('Old note about the compose file', 'pending', 'model', [
      { kind: 'external', content: 'a box reboot', since_ms: now - 3 * DAY },
    ]),
    row('Old note about the seed script', 'pending', 'model', [
      { kind: 'external', content: 'a box reboot', since_ms: now - 2 * DAY },
    ]),
    ...Array.from({ length: PLAIN_OPEN }, (_, i) => row(`Queue row ${100 + i} \u2014 land after the gate`)),
    ...Array.from({ length: 8 }, (_, i) => row(`Shipped last week ${200 + i}`, 'completed')),
  ];
}

async function seed() {
  const head = await pwRequest.newContext({ baseURL: MOCK_URL });
  const seats = await head.post('/_mock/head/seats', {
    data: {
      seats: [
        {
          id: SEAT,
          name: 'crowded@box2',
          kind: 'cc-seat',
          box: 'box2',
          live: true,
          who: 'crowded@box2 \u00b7 holding the board',
          updated_ms: Date.now() - 60_000,
        },
      ],
      boards: { [SEAT]: crowdedBoard(Date.now()) },
    },
  });
  expect(seats.ok(), `seed seats: ${seats.status()}`).toBeTruthy();
  await head.dispose();
}

async function loggedIn(browser: Browser, width: number, height: number) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(() => localStorage.setItem('color-theme', 'dark'));
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/Email/i).fill(USERS.pip.email);
  await page.getByLabel(/Password/i).fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

const card = (page: Page) => page.getByTestId('letibot-boards-page-board');
const board = (page: Page) => page.getByTestId('letibot-seat-board-rows');
const rowsOf = (page: Page) => board(page).locator('[data-testid="letibot-seat-todo-row"]');

/** What each view of the seeded board holds, once its rows settle. */
const SHOWN: Record<Tab, number> = { open: 20, doing: 1, for_you: 1, quiet: 2, done: 8 };

async function openTab(page: Page, tab: Tab) {
  await page
    .locator(`[data-testid="letibot-board-filter"][data-filter="${tab}"]`)
    .click();
  await expect(board(page)).toHaveAttribute('data-filter', tab);
  if (tab === 'for_you') {
    await expect(page.getByTestId('letibot-seat-question')).toHaveCount(1);
  }
  await expect(rowsOf(page)).toHaveCount(SHOWN[tab]);
}

/** The card's box, whether the pane it sits in is scrolling, and the band its scrollbar holds. */
async function cardState(page: Page) {
  const box = await card(page).boundingBox();
  expect(box, 'the seat card is on screen').not.toBeNull();
  const state = await page.evaluate(() => {
    const el = document
      .querySelector('[data-testid="letibot-boards-page-board"]')
      ?.closest('.overflow-y-auto');
    if (el == null) {
      return { scrolling: false, band: 0 };
    }
    return {
      scrolling: el.scrollHeight > el.clientHeight + 1,
      band: el.offsetWidth - el.clientWidth,
    };
  });
  return { x: (box as { x: number }).x, width: (box as { width: number }).width, ...state };
}

test.beforeAll(async () => {
  const { api } = await apiAs('pip');
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await api.dispose();
});

test.beforeEach(async () => {
  await seed();
});

for (const [width, height] of VIEWPORTS) {
  test(`the seat card keeps its place across all five tabs at ${width}x${height}`, async ({
    browser,
  }, testInfo) => {
    const { ctx, page } = await loggedIn(browser, width, height);
    try {
      await page.goto(`/boards?seat=${encodeURIComponent(SEAT)}`);
      await expect(card(page)).toBeVisible();
      await expect(rowsOf(page)).toHaveCount(SHOWN.open);

      // The page as the operator reads it: the chat drawer folded back to the rail.
      const fold = page.getByTestId('close-sidebar-button');
      if (await fold.isVisible().catch(() => false)) {
        await fold.click();
        await expect(page.getByTestId('open-sidebar-button')).toBeVisible();
        await page.waitForTimeout(400); // the drawer's own transition, so no box is read mid-flight
      }

      const seen = {} as Record<
        Tab,
        { x: number; width: number; scrolling: boolean; band: number }
      >;
      for (const tab of TABS) {
        await openTab(page, tab);
        seen[tab] = await cardState(page);
      }

      // The Doing tab, and the shot, before any assertion: the red run's picture is the before.
      await openTab(page, 'doing');
      const name = `seat-board-${width}x${height}-dark.png`;
      const file = testInfo.outputPath(name);
      await page.screenshot({ path: file });
      if (process.env.E2E_SHOTS_DIR) {
        const dir = path.join(process.env.E2E_SHOTS_DIR, 'boards-tab-shift');
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(file, path.join(dir, name));
      }

      const table = TABS.map(
        (tab) =>
          `${tab}: x=${seen[tab].x} w=${seen[tab].width} scrolling=${seen[tab].scrolling} band=${seen[tab].band}`,
      ).join(' | ');
      console.log(`${width}x${height} ${table}`);

      // The preconditions the report rests on, so an equal-and-broken run cannot hide.
      expect(
        seen.open.band,
        `Open's scrollbar must take layout space at ${width}x${height} — run headful under Xvfb (E2E_HEADED=1 with --headed); headless Chromium draws overlay scrollbars: ${table}`,
      ).toBeGreaterThan(0);
      expect(seen.open.scrolling, `Open must overflow the pane at ${width}x${height}: ${table}`).toBe(
        true,
      );
      expect(
        seen.doing.scrolling,
        `Doing must not overflow the pane at ${width}x${height}: ${table}`,
      ).toBe(false);

      for (const tab of TABS) {
        expect(
          seen[tab].x,
          `the card sits at x=${seen[tab].x} on ${tab}, open keeps x=${seen.open.x} (${table})`,
        ).toBeCloseTo(seen.open.x, 2);
        expect(
          seen[tab].width,
          `the card is ${seen[tab].width} wide on ${tab}, open keeps ${seen.open.width} (${table})`,
        ).toBeCloseTo(seen.open.width, 2);
      }
    } finally {
      await ctx.close();
    }
  });
}
