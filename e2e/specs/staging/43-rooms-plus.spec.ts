import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { close, conversationId, open, openChat, send, unfoldDock, waitForAnswer } from './helpers';

/**
 * The gaps the flowy and oracle review named, on the operator's side of letichat: the guard's
 * verdict on an approval card, whether a seat can act, a room line filed onto a seat's board with
 * a link each way, and pins, reactions and search in a room.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SESSION = 'artifacts@staging';
const SEAT_CC = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';
const SEAT_SESSION = 'box2/s-head-seats';

type LogRow = { t: number; method: string; path: string; body?: Record<string, unknown> };

const ADVICE = {
  consulted: true,
  would: 'admit',
  by: 'guard-model',
  basis:
    'The operator asked for the push to the fork. The command writes nothing outside the worktree.',
  cites: ['push the branch to the fork when the gate is green'],
  unsure: null,
  latency_ms: 840,
};

const PERMISSION_FENCE = {
  version: 1,
  kind: 'permission',
  title: 'bash wants to run a command',
  body: 'git push fork ik/rooms-plus',
  because: '',
  target: '',
  options: [
    { number: 1, label: 'Yes', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'No', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
  advice: ADVICE,
};

const OPEN_PERMISSION = {
  req_id: 'req-e2e-1',
  kind: 'permission',
  title: PERMISSION_FENCE.title,
  body: PERMISSION_FENCE.body,
  choices: [
    { index: 1, label: 'Yes' },
    { index: 2, label: 'No' },
  ],
  free_reply: true,
  created_ms: 1734567890000,
  owner: 'session',
  advice: ADVICE,
};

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

/** Open one of the letibot sidebar panels, by the switcher on a phone and the rail above it. */
async function openPanel(page: Page, id: 'letibot-rooms' | 'letibot-boards', label: string) {
  await page.goto('/c/new');
  const panel = page.getByTestId(`${id}-panel`);
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: label });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
    await expect(page.locator('[role="menu"]').filter({ hasText: label })).toBeHidden();
  } else {
    const button = page.getByTestId(`nav-panel-${id}`);
    await expect(button).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await button.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

const roomLine = (panel: Locator, seq: number) =>
  panel.locator(`[data-testid="letibot-room-message"][data-seq="${seq}"]`);

async function calls(
  mock: APIRequestContext,
  method: string,
  want: string,
  since: number,
): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) => row.t >= since && row.method === method && row.path.split('?')[0] === want,
  );
}

/** The host room with a decision, a finding and a question, and two seats with boards. */
async function seedBox(mock: APIRequestContext) {
  const now = Math.floor(Date.now() / 1000);
  const rooms = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        {
          room: 'host',
          members: 12,
          lines: [
            {
              text: 'we ship rc-33 tonight, after the reflow gate',
              ts: now - 3000,
              unread: false,
              pinned: { by: 'operator', ms: Date.now() - 3_000_000 },
            },
            {
              text: 'the gate is red on box2: the link step ran out of disk\nfull log in the row',
              author: 'cc@box2',
              kind: 'external',
              ts: now - 1200,
              unread: false,
              refs: [{ kind: 'evidence', id: 'c159203cf3' }],
              reactions: { '\u{1F440}': ['sess@box2'] },
            },
            { text: 'who takes the gate rerun?', ts: now - 600, unread: false },
          ],
        },
      ],
      seats: [
        {
          name: 'cc@box2',
          id: SEAT_CC,
          kind: 'external',
          box: 'box2',
          doing: 'reviewing the routes',
          state: null,
          can_act: null,
        },
        {
          name: 'sess@box2',
          id: SEAT_SESSION,
          kind: 'session',
          box: 'box2',
          state: 'rate_limited',
          can_act: false,
          until_ms_in: 12 * 60_000,
          says: 'rate-limited, paused until the provider window opens',
        },
        {
          name: 'wall@box2',
          id: 'box2/s-wall',
          kind: 'session',
          box: 'box2',
          state: 'idle',
          can_act: true,
          says: 'idle 3m',
          at_wall: true,
          ctx: { resident: 191000, window: 200000 },
        },
        {
          name: 'busy@box2',
          id: 'box2/s-busy',
          kind: 'session',
          box: 'box2',
          state: 'in_turn',
          can_act: true,
          says: 'in turn 4m',
        },
      ],
    },
  });
  expect(rooms.ok(), `seed rooms: ${rooms.status()}`).toBeTruthy();
  const seats = await mock.post('/_mock/head/seats', {
    data: {
      seats: [
        { id: SEAT_CC, name: 'cc@box2', kind: 'cc-seat', box: 'box2', live: true },
        {
          id: SEAT_SESSION,
          name: 'sess@box2',
          kind: 'session',
          box: 'box2',
          live: true,
          state: 'provider_error',
          can_act: false,
          error: '529 overloaded',
          says: 'provider error 3m ago: 529 overloaded',
        },
      ],
      boards: { [SEAT_CC]: [], [SEAT_SESSION]: [] },
    },
  });
  expect(seats.ok(), `seed seats: ${seats.status()}`).toBeTruthy();
}

test('an approval card shows the guard verdict collapsed, and opens to what it cited', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/card', { data: PERMISSION_FENCE });
  await letibotKey(alex);

  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'advice e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(alex, id, 'One question before I go on');
  await mock.post('/_mock/head/cards', { data: { [SESSION]: [OPEN_PERMISSION] } });
  await openChat(alex, id, true);
  await unfoldDock(page);

  const dock = page.getByTestId('card-dock');
  const advice = dock.getByTestId('card-advice');
  await expect(advice).toHaveAttribute('data-would', 'admit');
  await expect(advice.getByTestId('card-advice-toggle')).toContainText('Oracle would allow');
  await expect(advice.getByTestId('card-advice-basis')).toContainText(
    'The operator asked for the push to the fork.',
  );
  await expect(advice.getByTestId('card-advice-detail')).toHaveCount(0);
  /* The transcript's line carries the verdict too, where there is room for it. */
  const line = page.getByTestId('card').last();
  if ((page.viewportSize()?.width ?? 1440) >= 640) {
    await expect(line.getByTestId('card-advice-chip')).toHaveText('Oracle would allow');
  }
  await shot(page, testInfo, 'advice-collapsed-1440x900-light');

  await advice.getByTestId('card-advice-toggle').click();
  await expect(advice.getByTestId('card-advice-by')).toHaveText('guard-model, 840 ms');
  await expect(advice.getByTestId('card-advice-cites')).toContainText(
    'push the branch to the fork when the gate is green',
  );
  await shot(page, testInfo, 'advice-open-1440x900-light');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dock.getByTestId('card-advice')).toBeVisible();
  await shot(page, testInfo, 'advice-open-390x844-light');
  await close(alex);
  await mock.dispose();
});

test('people and boards say whether a seat can act, not only that it is here', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);

  const rooms = await openPanel(alex.page, 'letibot-rooms', 'Rooms');
  /* The box's seats are on another box here, so they fold under it: open the fold. */
  const fold = rooms.getByTestId('letibot-people-box');
  if ((await fold.count()) > 0 && (await fold.getAttribute('data-open')) !== 'true') {
    await fold.getByRole('button').first().click();
  }
  const person = (name: string) =>
    rooms.locator(`[data-testid="letibot-seat-row"][data-seat="${name}"]`);
  const chip = (name: string) => person(name).getByTestId('letibot-seat-capability');
  await expect(chip('sess@box2')).toContainText('rate limited');
  await expect(chip('sess@box2')).toHaveAttribute('data-tone', 'warn');
  await expect(person('sess@box2')).toContainText('rate-limited, paused');
  await expect(chip('wall@box2')).toHaveText('at the wall');
  await expect(chip('busy@box2')).toHaveText('working');
  await expect(chip('cc@box2')).toHaveCount(0);
  await shot(alex.page, testInfo, 'capability-people-1440x900-light');

  const boards = await openPanel(alex.page, 'letibot-boards', 'Boards');
  const row = boards.locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT_SESSION}"]`);
  await expect(row.getByTestId('letibot-seat-capability')).toHaveText('provider out');
  await expect(row.getByTestId('letibot-seat-says')).toContainText('529 overloaded');
  await expect(row).toHaveAttribute('data-can-act', 'false');
  await shot(alex.page, testInfo, 'capability-boards-1440x900-light');
  await close(alex);
  await mock.dispose();
});

test('a room line is filed onto a seat board, and the row and the line link to each other', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);

  const panel = await openPanel(page, 'letibot-rooms', 'Rooms');
  await panel.locator('[data-testid="letibot-room-row"][data-room="host"]').click();
  const finding = roomLine(panel, 2);
  await expect(finding.getByTestId('letibot-room-ref-evidence')).toHaveText('c159203cf3');
  await finding.getByTestId('letibot-room-line-menu').click();
  await finding.getByTestId('letibot-room-file-open').click();
  const form = finding.getByTestId('letibot-room-file');
  await expect(form.getByTestId('letibot-room-file-seat')).toHaveValue(SEAT_CC);
  await expect(form.getByTestId('letibot-room-file-row')).toHaveValue(
    'the gate is red on box2: the link step ran out of disk',
  );
  await shot(page, testInfo, 'file-form-1440x900-light');

  const filedAt = Date.now() / 1000;
  await form
    .getByTestId('letibot-room-file-row')
    .fill('rerun the gate on box2 with a clean target');
  await form.getByTestId('letibot-room-file-send').click();
  await expect
    .poll(async () =>
      (
        await calls(mock, 'POST', `/head/v1/seats/${encodeURIComponent(SEAT_CC)}/todos`, filedAt)
      ).map((row) => row.body),
    )
    .toEqual([{ content: 'rerun the gate on box2 with a clean target', room: 'host', seq: 2 }]);

  /* The line now says which row it became; the thread reply carries the same link. */
  const filed = finding.getByTestId('letibot-room-filed');
  await expect(filed).toContainText('rerun the gate on box2 with a clean target (from host#2)');
  const reply = roomLine(panel, 4);
  await expect(reply).toContainText("filed on cc@box2's board");
  await shot(page, testInfo, 'file-linked-1440x900-light');

  /* The link opens the Boards panel on that seat, where the row is. */
  await filed.getByTestId('letibot-room-ref-todo').click();
  const boards = page.getByTestId('letibot-boards-panel');
  await expect(boards).toBeVisible();
  await expect(boards).toContainText('rerun the gate on box2 with a clean target (from host#2)');
  await shot(page, testInfo, 'file-board-1440x900-light');
  await close(alex);
  await mock.dispose();
});

test('a room has its pins on top, reactions under a line, and a search over its log', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);

  const panel = await openPanel(page, 'letibot-rooms', 'Rooms');
  await panel.locator('[data-testid="letibot-room-row"][data-room="host"]').click();
  const pins = panel.getByTestId('letibot-room-pins');
  await expect(pins).toContainText('we ship rc-33 tonight');
  await expect(roomLine(panel, 1).getByTestId('letibot-room-pinned-mark')).toBeVisible();

  /* Pin the question too: the strip folds under the newest pin, and opens to both. */
  const since = Date.now() / 1000;
  const question = roomLine(panel, 3);
  await question.getByTestId('letibot-room-line-menu').click();
  await question.getByTestId('letibot-room-pin').click();
  await expect(pins).toHaveAttribute('data-count', '2');
  await expect(pins.getByTestId('letibot-room-pin-row')).toHaveCount(1);
  await expect(pins).toContainText('who takes the gate rerun?');
  await pins.getByTestId('letibot-room-pins-toggle').click();
  await expect(pins.getByTestId('letibot-room-pin-row')).toHaveCount(2);

  /* A reaction is a one-tap ack; the seat's own reaction stays beside it. */
  const finding = roomLine(panel, 2);
  await finding.getByTestId('letibot-room-line-menu').click();
  await finding.locator('[data-testid="letibot-room-react"][data-emoji="\u2705"]').click();
  const mine = finding.locator('[data-testid="letibot-room-reaction"][data-emoji="\u2705"]');
  await expect(mine).toHaveAttribute('aria-pressed', 'true');
  await expect(
    finding.locator('[data-testid="letibot-room-reaction"][data-emoji="\u{1F440}"]'),
  ).toHaveAttribute('aria-pressed', 'false');
  await expect
    .poll(async () =>
      (await calls(mock, 'POST', '/head/v1/rooms/host/reactions', since)).map((r) => r.body),
    )
    .toEqual([{ seq: 2, emoji: '\u2705', on: true }]);
  await shot(page, testInfo, 'pins-reactions-1440x900-light');

  /* Search asks the log; a hit closes the search and brings its line into view. */
  await panel.getByTestId('letibot-room-search-toggle').click();
  await panel.getByTestId('letibot-room-search-input').fill('gate');
  await panel.getByTestId('letibot-room-search-input').press('Enter');
  const hits = panel.getByTestId('letibot-room-search-hit');
  await expect(hits).toHaveCount(3);
  await expect(hits.first()).toContainText('who takes the gate rerun?');
  await shot(page, testInfo, 'search-1440x900-light');
  await hits.nth(1).click();
  await expect(panel.getByTestId('letibot-room-search')).toHaveCount(0);
  await expect(finding).toBeInViewport();

  /* Unpin from the strip. */
  await pins.getByTestId('letibot-room-pin-unpin').first().click();
  await expect(pins.getByTestId('letibot-room-pin-row')).toHaveCount(1);
  await close(alex);
  await mock.dispose();
});

test('a pin and a reaction made outside the chat show on the open room live, with no reread', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);
  const opened = Date.now() / 1000;

  const panel = await openPanel(page, 'letibot-rooms', 'Rooms');
  await panel.locator('[data-testid="letibot-room-row"][data-room="host"]').click();
  const pins = panel.getByTestId('letibot-room-pins');
  await expect(pins).toHaveAttribute('data-count', '1');
  await expect
    .poll(async () => (await calls(mock, 'GET', '/head/v1/rooms/events', opened)).length)
    .toBeGreaterThan(0);
  /* A reload would drop this; the marks must arrive on the page as it is. */
  await page.evaluate(() => {
    (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
  });

  /* The TUI pins the question and reacts to the finding; the chat made neither call. */
  const since = Date.now() / 1000;
  const tui = (data: Record<string, unknown>) =>
    mock.post('/_mock/head/rooms/mark', { data: { room: 'host', by: 'tui@box1', ...data } });
  expect((await tui({ seq: 3, pin: true })).ok()).toBeTruthy();
  await expect(pins).toHaveAttribute('data-count', '2');
  await expect(pins.getByTestId('letibot-room-pin-row').first()).toContainText(
    'who takes the gate rerun?',
  );
  await expect(roomLine(panel, 3).getByTestId('letibot-room-pinned-mark')).toBeVisible();

  expect((await tui({ seq: 2, react: { emoji: '\u2705' } })).ok()).toBeTruthy();
  const check = roomLine(panel, 2).locator(
    '[data-testid="letibot-room-reaction"][data-emoji="\u2705"]',
  );
  await expect(check).toHaveText(/1/);
  await expect(check).toHaveAttribute('aria-pressed', 'false');
  await shot(page, testInfo, 'live-marks-1440x900-light');

  expect((await tui({ seq: 1, pin: false })).ok()).toBeTruthy();
  await expect(pins).toHaveAttribute('data-count', '1');
  await expect(roomLine(panel, 1).getByTestId('letibot-room-pinned-mark')).toHaveCount(0);

  expect(
    await page.evaluate(
      () => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true,
    ),
  ).toBe(true);
  expect(await calls(mock, 'GET', '/head/v1/rooms/host/messages', since)).toEqual([]);
  expect(await calls(mock, 'GET', '/head/v1/rooms/host/pins', since)).toEqual([]);
  expect(await calls(mock, 'POST', '/head/v1/rooms/host/pins', since)).toEqual([]);
  expect(await calls(mock, 'POST', '/head/v1/rooms/host/reactions', since)).toEqual([]);

  /* With the search open, its hits are the room's lines too: the marks show on them, pinned the
     line of the room, and a mark made outside lands on the hit in place, with no reread of the log. */
  await panel.getByTestId('letibot-room-search-toggle').click();
  await panel.getByTestId('letibot-room-search-input').fill('gate');
  await panel.getByTestId('letibot-room-search-input').press('Enter');
  const hits = panel.getByTestId('letibot-room-search-hit');
  await expect(hits).toHaveCount(3);
  const hit = (seq: number) =>
    panel.locator(`[data-testid="letibot-room-search-hits"] li[data-seq="${seq}"]`);
  await expect(hit(3).getByTestId('letibot-room-pinned-mark')).toBeVisible();
  await expect(
    hit(2).locator('[data-testid="letibot-room-reaction"][data-emoji="\u2705"]'),
  ).toHaveText(/1/);
  await expect(hit(1).getByTestId('letibot-room-pinned-mark')).toHaveCount(0);
  const during = Date.now() / 1000;

  expect((await tui({ seq: 1, pin: true, react: { emoji: '\u{1F680}' } })).ok()).toBeTruthy();
  await expect(hit(1).getByTestId('letibot-room-pinned-mark')).toBeVisible();
  await expect(
    hit(1).locator('[data-testid="letibot-room-reaction"][data-emoji="\u{1F680}"]'),
  ).toHaveText(/1/);
  expect((await tui({ seq: 3, pin: false })).ok()).toBeTruthy();
  await expect(hit(3).getByTestId('letibot-room-pinned-mark')).toHaveCount(0);
  await shot(page, testInfo, 'live-marks-search-1440x900-light');

  expect(
    await page.evaluate(
      () => (window as unknown as { __sameDocument?: boolean }).__sameDocument === true,
    ),
  ).toBe(true);
  expect(await calls(mock, 'GET', '/head/v1/rooms/host/search', during)).toEqual([]);
  expect(await calls(mock, 'GET', '/head/v1/rooms/host/messages', during)).toEqual([]);
  expect(await calls(mock, 'GET', '/head/v1/rooms/host/pins', during)).toEqual([]);
  expect(await calls(mock, 'POST', '/head/v1/rooms/host/pins', during)).toEqual([]);
  expect(await calls(mock, 'POST', '/head/v1/rooms/host/reactions', during)).toEqual([]);
  await close(alex);
  await mock.dispose();
});
