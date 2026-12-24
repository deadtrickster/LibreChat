import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { close, open } from './helpers';

/**
 * R734 seats boards: the coordinator's roster across boxes in a sidebar panel, one seat's board as
 * the `todos` tool shows it, and the operator's DM thread with it. A key that is not the owner's
 * is not shown the area; the board and thread follow the seats stream while the panel is open.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SEAT_CC = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';
const SEAT_SESSION = 'box2/s-head-seats';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

type LogRow = { t: number; method: string; path: string; body?: Record<string, unknown> };

function todo(
  content: string,
  status = 'pending',
  by = 'model',
  needs: { kind: string; content: string }[] = [],
) {
  return { content, status, by, when: null, needs };
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>, apiKey = 'e2e-token') {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedSeats(mock: APIRequestContext, payload: Record<string, unknown>) {
  const seeded = await mock.post('/_mock/head/seats', { data: payload });
  expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
}

const DEFAULT_SEATS = {
  seats: [
    {
      id: SEAT_CC,
      name: 'cc@box2',
      kind: 'cc-seat',
      box: 'box2',
      live: true,
      who: 'cc@box2 · reviewing the routes',
    },
    {
      id: SEAT_SESSION,
      name: 'sess@box2',
      kind: 'session',
      box: 'box2',
      live: false,
      who: 'sess@box2 · shipping the seats',
    },
  ],
  boards: {
    [SEAT_CC]: [
      todo('review the routes', 'in_progress', 'model', [
        { kind: 'row', content: 'write the golden' },
      ]),
      todo('write the doc', 'completed', 'operator'),
    ],
    [SEAT_SESSION]: [todo('ship the seats list', 'pending', 'model')],
  },
  messages: {
    [SEAT_CC]: [
      {
        author: 'operator',
        kind: 'operator',
        to: 'cc@box2',
        text: 'the gate is green',
        ts: 1766412345,
      },
    ],
  },
};

/** A screenshot in the test's own output dir, and beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

/** The boards panel at one size and theme, freshly loaded: the roster, as the user first sees it. */
async function openBoards(
  page: Page,
  viewport?: { width: number; height: number },
  theme?: string,
) {
  if (viewport != null) {
    await page.setViewportSize(viewport);
  }
  if (theme != null) {
    await page
      .context()
      .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
  }
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-boards-panel');
  const phone = (viewport?.width ?? 1440) < 768;
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Boards' });
    await expect(item).toBeVisible();
    await item.click();
    /* The popover fades out rather than leaving at once, and Playwright ignores opacity: wait
     * for it to leave the DOM, or the shot carries the menu painted over the panel. */
    await expect(page.locator('[role="menu"]').filter({ hasText: 'Boards' })).toBeHidden();
  } else {
    const button = page.getByTestId('nav-panel-letibot-boards');
    await expect(button).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await button.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

function seatRow(panel: Locator, seatId: string) {
  return panel.locator(`[data-testid="letibot-seat-row"][data-seat="${seatId}"]`);
}

/** From the roster into a seat: the composer is what says the seat is open. */
async function openSeat(panel: Locator, seatId: string) {
  await seatRow(panel, seatId).click();
  await expect(panel.getByTestId('letibot-seat-composer')).toBeVisible();
  return panel.getByTestId('letibot-seat-messages');
}

/** What the mock took for a seat's messages since `since` (epoch seconds). */
async function seatCalls(
  mock: APIRequestContext,
  method: string,
  seatId: string,
  since: number,
): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  const want = `/head/v1/seats/${encodeURIComponent(seatId)}/messages`;
  return log.filter(
    (row) => row.t >= since && row.method === method && row.path.split('?')[0] === want,
  );
}

test('the boards panel lists the seats with their live state and open rows, and a non-owner is not shown the area', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSeats(mock, DEFAULT_SEATS);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const panel = await openBoards(alex.page, viewport, theme);
      await expect(panel.locator('[data-testid="letibot-seat-row"]')).toHaveCount(2);
      const cc = seatRow(panel, SEAT_CC);
      await expect(cc).toContainText('cc@box2');
      await expect(cc).toHaveAttribute('data-live', 'true');
      await expect(cc.getByTestId('letibot-seat-live')).toHaveText('live');
      await expect(cc.getByTestId('letibot-seat-row-count')).toHaveText('1 open row');
      await expect(cc.getByTestId('letibot-seat-open-row')).toContainText('review the routes');
      const sess = seatRow(panel, SEAT_SESSION);
      await expect(sess).toContainText('sess@box2');
      await expect(sess).toHaveAttribute('data-live', 'false');
      await expect(sess.getByTestId('letibot-seat-live')).toHaveText('offline');
      await expect(sess.getByTestId('letibot-seat-row-count')).toHaveText('1 open row');
      await shot(alex.page, testInfo, `boards-list-${viewport.width}x${viewport.height}-${theme}`);
    }
  }

  /* A valid key the head does not mark owner: the area is not offered at all, not offered empty. */
  const kid = await open(browser, 'kid');
  await letibotKey(kid, 'e2e-viewer-key');
  await kid.page.goto('/c/new');
  await expect(kid.page.getByTestId('text-input')).toBeVisible();
  await expect(kid.page.getByTestId('nav-panel-letibot-boards')).toHaveCount(0);
  await shot(kid.page, testInfo, 'boards-list-1440x900-light-not-owner');

  await close(alex, kid);
  await mock.dispose();
});

test('a seat opens its board and DM thread, and a DM is sent as the operator', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSeats(mock, DEFAULT_SEATS);

  const panel = await openBoards(alex.page, { width: 1440, height: 900 }, 'light');
  const messages = await openSeat(panel, SEAT_CC);

  // The board as the `todos` tool shows it: the open row, its state, author and wait; the finished
  // row is history and is not drawn.
  const rows = panel.locator('[data-testid="letibot-seat-todo-row"]');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('review the routes');
  await expect(rows.first().getByTestId('letibot-seat-todo-status')).toHaveText('In progress');
  await expect(rows.first().getByTestId('letibot-seat-todo-by')).toHaveText('by the model');
  await expect(rows.first().getByTestId('letibot-seat-todo-needs')).toHaveText(
    'waiting on: write the golden',
  );
  await expect(panel.getByTestId('letibot-seat-board')).not.toContainText('write the doc');

  // The operator's DM thread with this seat, oldest first.
  await expect(messages.locator('[data-testid="letibot-seat-message"]')).toHaveCount(1);
  await expect(messages.locator('[data-testid="letibot-seat-message"]').first()).toContainText(
    'the gate is green',
  );
  await shot(alex.page, testInfo, 'boards-seat-1440x900-light');

  const typedAt = Date.now() / 1000 - 1;
  await panel.getByTestId('letibot-seat-input').fill('the board is clear');
  await panel.getByTestId('letibot-seat-send').click();

  await expect(messages.locator('[data-testid="letibot-seat-message"]')).toHaveCount(2);
  const said = messages.locator('[data-testid="letibot-seat-message"]').last();
  await expect(said).toContainText('the board is clear');
  await expect(said).toHaveAttribute('data-kind', 'operator');
  await expect(panel.getByTestId('letibot-seat-input')).toHaveValue('');

  const posts = await seatCalls(mock, 'POST', SEAT_CC, typedAt);
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toEqual({ text: 'the board is clear' });
  await shot(alex.page, testInfo, 'boards-dm-sent-1440x900-light');

  await close(alex);
  await mock.dispose();
});

/** Wait until the head has a seats stream open: an event posted before that reaches nobody. */
async function waitForSeatStream(mock: APIRequestContext, since: number) {
  await expect
    .poll(
      async () => {
        const log: LogRow[] = await (await mock.get('/_log')).json();
        return log.some(
          (row) =>
            row.t >= since &&
            row.method === 'GET' &&
            row.path.split('?')[0] === '/head/v1/seats/events',
        );
      },
      { timeout: 20_000, message: 'the seats stream is open' },
    )
    .toBe(true);
}

test('a board that moved and a DM the seat says arrive without a reload', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSeats(mock, DEFAULT_SEATS);
  const watching = Date.now() / 1000 - 1;

  const panel = await openBoards(alex.page, { width: 1440, height: 900 }, 'light');
  const messages = await openSeat(panel, SEAT_CC);
  await expect(panel.locator('[data-testid="letibot-seat-todo-row"]')).toHaveCount(1);
  await waitForSeatStream(mock, watching);

  // The board moves on the box: the panel reads the stream and draws the new row, open rows only.
  await mock.post('/_mock/head/seat-board', {
    data: {
      seat: SEAT_CC,
      rows: [
        todo('review the routes', 'completed', 'model'),
        todo('second row', 'in_progress', 'model'),
      ],
    },
  });
  const rows = panel.locator('[data-testid="letibot-seat-todo-row"]');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('second row');
  await expect(rows.first().getByTestId('letibot-seat-todo-status')).toHaveText('In progress');
  await shot(alex.page, testInfo, 'boards-live-board-1440x900-light');

  // The seat says a DM back: it joins the thread in this panel without a reload.
  await mock.post('/_mock/head/seat-message', {
    data: { seat: SEAT_CC, text: 'the board is clear' },
  });
  await expect(messages.locator('[data-testid="letibot-seat-message"]')).toHaveCount(2);
  const reply = messages.locator('[data-testid="letibot-seat-message"]').last();
  await expect(reply).toContainText('the board is clear');
  await expect(reply).toContainText('cc@box2');
  await shot(alex.page, testInfo, 'boards-live-dm-1440x900-light');

  // Back to the roster: the open rows the stream carried are in the row as well.
  await panel.getByTestId('letibot-seat-back').click();
  await expect(seatRow(panel, SEAT_CC).getByTestId('letibot-seat-open-row')).toContainText(
    'second row',
  );

  await close(alex);
  await mock.dispose();
});

/** A fleet as the panel meets it: work on this box, seats on another, and the plumbing. */
const FLEET_SEATS = {
  seats: [
    ...DEFAULT_SEATS.seats,
    {
      id: 'box2/s-idle',
      name: 'idle@box2',
      kind: 'session',
      box: 'box2',
      live: true,
      who: 'idle@box2 · unknown: its daemon reports no facts',
      state: 'unknown',
      says: 'unknown: its daemon reports no facts',
    },
    { id: 'box2/cc-quiet', name: 'quiet@box2', kind: 'cc-seat', box: 'box2', live: true },
    {
      id: 'box9/s-far',
      name: 'far@box9',
      kind: 'session',
      box: 'box9',
      live: true,
      who: 'far@box9 · unknown: its daemon reports no facts',
      state: 'unknown',
      says: 'unknown: its daemon reports no facts',
    },
    {
      id: 'box2/s-gatekeeper-0a1b2c3d4e5f',
      name: 's-gatekeeper-0a1b2c3d4e5f@box2',
      kind: 'session',
      box: 'box2',
      live: true,
    },
    {
      id: 'box9/s-room-box9-5e1f0c2a',
      name: 's-room-box9-5e1f0c2a@box9',
      kind: 'session',
      box: 'box9',
      live: true,
    },
  ],
  boards: {
    ...DEFAULT_SEATS.boards,
    [SEAT_SESSION]: [
      todo('ship the seats list', 'pending', 'model'),
      todo('which schema for the seats', 'pending', 'model', [{ kind: 'operator', content: '' }]),
    ],
    'box2/s-idle': [],
    'box2/cc-quiet': [],
    'box2/s-gatekeeper-0a1b2c3d4e5f': [],
  },
  messages: DEFAULT_SEATS.messages,
};

test('boards with open rows lead, other boxes and plumbing fold, and a far board is a note', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSeats(mock, FLEET_SEATS);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const panel = await openBoards(alex.page, viewport, theme);
      const open = panel.getByTestId('letibot-boards-open');
      const openSeats = open.locator('[data-testid="letibot-seat-row"]');
      await expect(openSeats).toHaveCount(2);
      // The board waiting on the operator first, with the count.
      await expect(openSeats.nth(0)).toHaveAttribute('data-seat', SEAT_SESSION);
      await expect(openSeats.nth(0).getByTestId('letibot-seat-for-you')).toHaveText('1 for you');
      await expect(openSeats.nth(1)).toHaveAttribute('data-seat', SEAT_CC);

      const seats = panel.getByTestId('letibot-boards-seats');
      const here = seats.locator(':scope > ul > [data-testid="letibot-seat-row"]');
      await expect(here).toHaveCount(2);
      await expect(here.nth(0)).toHaveAttribute('data-seat', 'box2/cc-quiet');
      await expect(here.nth(1)).toHaveAttribute('data-seat', 'box2/s-idle');
      await expect(panel).not.toContainText('reports no facts');

      const box9 = seats.getByTestId('letibot-boards-box');
      await expect(box9).toHaveAttribute('data-open', 'false');
      await expect(box9).toContainText('box9 - 1 seat');
      const infra = seats.getByTestId('letibot-boards-infra');
      await expect(infra).toHaveAttribute('data-open', 'false');
      await expect(infra).toContainText('Infrastructure - 2 seats');
      await expect(panel).not.toContainText('s-gatekeeper-');
      await shot(alex.page, testInfo, `boards-fleet-${viewport.width}x${viewport.height}-${theme}`);
    }
  }

  // A board on another box: a calm note naming the box, no error, no Retry, no board read.
  const since = Date.now() / 1000 - 1;
  const panel = await openBoards(alex.page, { width: 1440, height: 900 }, 'light');
  const box9 = panel.getByTestId('letibot-boards-box');
  await box9.getByRole('button').first().click();
  await box9.locator('[data-testid="letibot-seat-row"][data-seat="box9/s-far"]').click();
  const note = panel.getByTestId('letibot-seat-board-remote');
  await expect(note).toHaveText(
    'This board lives on box9. Open it from a letichat connected to that box.',
  );
  await expect(panel.getByTestId('letibot-seat-board-failed')).toHaveCount(0);
  await expect(panel.getByTestId('letibot-seat-board-retry')).toHaveCount(0);
  await expect(panel.getByTestId('letibot-seat-composer')).toBeVisible();
  const log: LogRow[] = await (await mock.get('/_log')).json();
  expect(
    log.filter(
      (row) =>
        row.t >= since &&
        row.path.split('?')[0].endsWith(`${encodeURIComponent('box9/s-far')}/todos`),
    ),
  ).toHaveLength(0);
  await shot(alex.page, testInfo, 'boards-remote-note-1440x900-light');

  await close(alex);
  await mock.dispose();
});
