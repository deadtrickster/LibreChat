import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { close, open } from './helpers';

/**
 * The box's rooms in the chat: an area only the owner's key opens, the rooms it reads, the lines
 * said in one with their threads, and a composer that says a line as the operator. These are the
 * BOX's rooms — the host room, a project room — read through the fork's own route to head-api, and
 * followed live while the panel is open.
 *
 * Numbered 32: 31 is taken by a sibling branch.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const HOST_ROOM = 'host';
const PROJECT_ROOM = 'project/a156c9c34c8e';
/** The room's own sentence for a line one byte over its cap, as the room says it. */
const TOO_LONG =
  'a message is at most 4000 bytes and this is 4001 - say it shorter, or file the long part as a row and send its id';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

type LogRow = { t: number; method: string; path: string; body?: Record<string, unknown> };

async function letibotKey(session: Awaited<ReturnType<typeof open>>, apiKey = 'e2e-token') {
  const key = await session.api.put('/api/keys', {
    data: {
      name: 'letibot',
      value: JSON.stringify({ apiKey }),
      expiresAt: null,
    },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedRooms(
  mock: APIRequestContext,
  rooms: Record<string, unknown>[],
  foreign: string[] = [],
) {
  const seeded = await mock.post('/_mock/head/rooms', { data: { rooms, foreign } });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

/** A line said by another seat while the spec watches: into the room and onto every open stream. */
async function sayLine(mock: APIRequestContext, room: string, text: string, thread?: number) {
  const said = await mock.post('/_mock/head/rooms/say', {
    data: { room, text, author: 'writer@box2', kind: 'session', thread },
  });
  expect(said.ok(), `say: ${said.status()}`).toBeTruthy();
  return said.json() as Promise<{ seq: number }>;
}

/**
 * What the mock took for the rooms since `since` (epoch seconds), so the spec reads the call and not
 * only the screen. Its log keeps the last 200 lines for the whole suite, so a plain count would find
 * another test's post.
 */
async function roomCalls(
  mock: APIRequestContext,
  method: string,
  room: string,
  since: number,
): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  const want = `/head/v1/rooms/${room}/messages`;
  // The mock logs the whole request line, query included: `?last=50` is part of a read's path.
  return log.filter(
    (row) => row.t >= since && row.method === method && row.path.split('?')[0] === want,
  );
}

/** A screenshot in the test's own output dir, and beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

/** The rooms panel at one size and theme, freshly loaded: the list, as the user first sees it. */
async function openRooms(page: Page, viewport?: { width: number; height: number }, theme?: string) {
  if (viewport != null) {
    await page.setViewportSize(viewport);
  }
  if (theme != null) {
    /* Init scripts run in the order added, so the last one sets the theme this load reads. */
    await page
      .context()
      .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
  }
  /* A reload returns to the room left open in this tab; these checks start on the list. */
  await page.evaluate(() => sessionStorage.removeItem('letibot:open-room')).catch(() => undefined);
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  /* The rail's button only exists once the head has answered who this key is, so wait for it before
   * deciding anything. The sidebar also remembers which panel was open, and the button is a toggle:
   * a panel restored by that memory is already the selected one, and clicking its button would shut
   * it — which is why the click is conditional on the panel still being hidden after the wait. */
  const phone = (viewport?.width ?? 1440) < 768;
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'letibot rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    } else {
      /* A reload already landed on the rooms panel; shut the switcher it was read from. */
      await page.keyboard.press('Escape');
      await expect(item).toBeHidden();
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

function roomRow(panel: Locator, room: string) {
  return panel.locator(`[data-testid="letibot-room-row"][data-room="${room}"]`);
}

/**
 * From the list into a room. The composer is what says the room is open: it is there whether the
 * room has lines or none, and the panel's own back button is the way out again.
 */
async function openRoom(panel: Locator, room: string) {
  await roomRow(panel, room).click();
  const composer = panel.locator('[data-testid="letibot-room-composer"]');
  await expect(composer).toBeVisible();
  return panel.locator('[data-testid="letibot-room-messages"]');
}

/** The author's group a line sits in: its name, avatar and time are the group's. */
function groupOf(messages: Locator, seq: number) {
  return messages.locator(`[data-testid="letibot-room-group"]:has([data-seq="${seq}"])`);
}

function lineOf(messages: Locator, seq: number) {
  return messages.locator(`[data-testid="letibot-room-message"][data-seq="${seq}"]`);
}

test('the owner reads the box’s rooms and a key that is not the owner’s is not shown the area', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedRooms(mock, [
    {
      room: HOST_ROOM,
      members: 3,
      lines: [
        { text: 'the gate is green', unread: false },
        { text: 'the image is built', unread: false },
      ],
    },
    { room: PROJECT_ROOM, members: 5, lines: [] },
  ]);
  /* Unread is this person's: a first visit counts from here, and what is said after it is mail. */
  const first = await openRooms(alex.page);
  await expect(roomRow(first, HOST_ROOM)).toContainText('3 members');
  await expect(first.getByTestId('letibot-rooms-unread')).toHaveCount(0);
  await sayLine(mock, HOST_ROOM, 'and it is live on box1');
  await sayLine(mock, PROJECT_ROOM, 'the rooms are in the chat now');

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const name = `rooms-list-${viewport.width}x${viewport.height}-${theme}`;
      const panel = await openRooms(alex.page, viewport, theme);
      await expect(roomRow(panel, HOST_ROOM)).toContainText('3 members');
      await expect(roomRow(panel, HOST_ROOM).getByTestId('letibot-room-unread')).toHaveText('1');
      await expect(roomRow(panel, PROJECT_ROOM)).toContainText('5 members');
      /* A project room id holds a slash: it is one row, and it is read by that whole id. */
      await expect(panel.getByTestId('letibot-rooms-unread')).toHaveText('2');
      await shot(alex.page, testInfo, name);
    }
  }

  /* A valid key the head does not mark owner: the area is not offered at all, not offered empty. */
  const kid = await open(browser, 'kid');
  await letibotKey(kid, 'e2e-viewer-key');
  await kid.page.goto('/c/new');
  await expect(kid.page.getByTestId('text-input')).toBeVisible();
  await expect(kid.page.getByTestId('nav-panel-letibot-rooms')).toHaveCount(0);
  await shot(kid.page, testInfo, 'rooms-list-1440x900-light-not-owner');

  await close(alex, kid);
  await mock.dispose();
});

test('a room shows its lines oldest first, its threads under their root, and the composer below', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedRooms(mock, [
    {
      room: HOST_ROOM,
      members: 3,
      lines: [
        { text: 'the gate is red', unread: false },
        { text: 'say it again', thread: 1, unread: false },
        { text: 'and once more', thread: 1, unread: false },
        { text: 'https://example.test/build for the log', unread: false },
      ],
    },
  ]);

  const panel = await openRooms(alex.page);
  const messages = await openRoom(panel, HOST_ROOM);
  await expect(messages.locator('[data-testid="letibot-room-message"]')).toHaveCount(4);
  /* Oldest first, newest at the bottom, where a chat puts what just arrived. */
  await expect(lineOf(messages, 1)).toContainText('the gate is red');
  await expect(lineOf(messages, 4)).toContainText('example.test/build');
  await expect(lineOf(messages, 2)).toHaveAttribute('data-thread', '1');
  /* A reply quotes its root rather than being indented under it. */
  await expect(lineOf(messages, 2).getByTestId('letibot-room-reply-to')).toBeVisible();
  /* The root of two replies offers them; the link in a line is a link, and tells the target nothing. */
  await expect(messages.getByTestId('letibot-room-thread')).toHaveText('2 replies');
  const link = lineOf(messages, 4).getByRole('link', { name: 'https://example.test/build' });
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  await shot(alex.page, testInfo, 'rooms-room-1440x900-light');

  await messages.getByTestId('letibot-room-thread').click();
  const thread = panel.locator('[data-testid="letibot-room-messages"]');
  await expect(thread.locator('[data-testid="letibot-room-message"]')).toHaveCount(3);
  await expect(lineOf(thread, 4)).toHaveCount(0);
  await expect(panel.getByTestId('letibot-room-composer')).toBeVisible();
  await shot(alex.page, testInfo, 'rooms-thread-1440x900-light');

  /* A phone, with the composer and the reply indentation. */
  const phone = await openRooms(alex.page, { width: 390, height: 844 }, 'dark');
  const phoneMessages = await openRoom(phone, HOST_ROOM);
  await expect(phoneMessages.locator('[data-testid="letibot-room-message"]')).toHaveCount(4);
  await shot(alex.page, testInfo, 'rooms-room-390x844-dark');

  await close(alex);
  await mock.dispose();
});

test('reading older widens the window the room was asked for', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedRooms(mock, [
    {
      room: HOST_ROOM,
      members: 2,
      lines: Array.from({ length: 60 }, (_, index) => ({
        text: `line ${index + 1}`,
        unread: false,
      })),
    },
  ]);

  const panel = await openRooms(alex.page);
  const messages = await openRoom(panel, HOST_ROOM);
  /* The window is the newest 50: the room's first line is not on screen yet. */
  await expect(messages.locator('[data-testid="letibot-room-message"]')).toHaveCount(50);
  await expect(lineOf(messages, 1)).toHaveCount(0);
  await expect(lineOf(messages, 60)).toBeVisible();

  await panel.getByTestId('letibot-room-older').click();
  await expect(messages.locator('[data-testid="letibot-room-message"]')).toHaveCount(60);
  await expect(lineOf(messages, 1)).toBeVisible();
  /* The room is wider now, so there is nothing older left to ask for. */
  await expect(panel.getByTestId('letibot-room-older')).toHaveCount(0);

  await close(alex);
  await mock.dispose();
});

test('the operator says a line and it stands in the room as theirs', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedRooms(mock, [
    { room: HOST_ROOM, members: 3, lines: [{ text: 'the gate is green', unread: false }] },
  ]);

  const panel = await openRooms(alex.page);
  const messages = await openRoom(panel, HOST_ROOM);
  const typedAt = Date.now() / 1000;
  await panel.getByTestId('letibot-room-input').fill('the rooms are in the chat');
  await panel.getByTestId('letibot-room-send').click();

  const said = lineOf(messages, 2);
  await expect(said).toContainText('the rooms are in the chat');
  /* The author is the operator's seat: head-api's own, so nothing named anyone else. */
  await expect(said).toHaveAttribute('data-kind', 'operator');
  /* The reader's own line reads You. */
  await expect(groupOf(messages, 2).getByTestId('letibot-room-author')).toHaveText('You');
  await expect(panel.getByTestId('letibot-room-input')).toHaveValue('');

  const posts = await roomCalls(mock, 'POST', HOST_ROOM, typedAt);
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toEqual({ text: 'the rooms are in the chat' });
  await shot(alex.page, testInfo, 'rooms-posted-1440x900-light');

  await close(alex);
  await mock.dispose();
});

test('a line over the room’s cap is refused in the room’s words before anything is sent', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedRooms(mock, [{ room: HOST_ROOM, members: 2, lines: [] }]);

  const panel = await openRooms(alex.page);
  await openRoom(panel, HOST_ROOM);
  const typedAt = Date.now() / 1000;
  await panel.getByTestId('letibot-room-input').fill('x'.repeat(4000));
  await expect(panel.getByTestId('letibot-room-send')).toBeEnabled();
  await panel.getByTestId('letibot-room-input').fill('x'.repeat(4001));
  await expect(panel.getByTestId('letibot-room-refusal')).toHaveText(TOO_LONG);
  /* Disabled, so there is nothing to click: the line cannot leave the page over the cap. */
  await expect(panel.getByTestId('letibot-room-send')).toBeDisabled();
  await shot(alex.page, testInfo, 'rooms-too-long-1440x900-light');
  expect(await roomCalls(mock, 'POST', HOST_ROOM, typedAt)).toHaveLength(0);

  /* And when the room itself refuses, its sentence is what the chat says: the area stays, because
   * a coordinator that is not answering is the box's fault and not a reason to hide the box. */
  await mock.post('/_mock/head/rooms', { data: { rooms: [], unreachable: true } });
  const broken = await openRooms(alex.page);
  await expect(broken.getByTestId('letibot-rooms-refusal')).toContainText('/run/letibot/room.sock');
  await shot(alex.page, testInfo, 'rooms-unreachable-1440x900-light');

  await close(alex);
  await mock.dispose();
});

test('a line said while the panel is open arrives without a reload', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedRooms(mock, [
    { room: HOST_ROOM, members: 3, lines: [{ text: 'the gate is green', unread: false }] },
  ]);

  const panel = await openRooms(alex.page);
  const messages = await openRoom(panel, HOST_ROOM);
  await expect(messages.locator('[data-testid="letibot-room-message"]')).toHaveCount(1);

  await sayLine(mock, HOST_ROOM, 'said while you were watching');
  const arrived = lineOf(messages, 2);
  await expect(arrived).toContainText('said while you were watching');
  await expect(arrived).toHaveAttribute('data-kind', 'session');
  /* Its group names the author without the box; the handle is the name's tooltip. */
  const author = groupOf(messages, 2).getByTestId('letibot-room-author');
  await expect(author).toHaveText('writer');
  await expect(author).toHaveAttribute('title', /^writer@box2 /);
  await shot(alex.page, testInfo, 'rooms-live-1440x900-light');

  /* Back out: the line arrived while this room was on screen, so it was read here. */
  await panel.getByTestId('letibot-room-back').click();
  await expect(roomRow(panel, HOST_ROOM)).toHaveAttribute('data-unread', '0');
  await expect(roomRow(panel, HOST_ROOM).getByTestId('letibot-room-unread')).toHaveCount(0);

  await close(alex);
  await mock.dispose();
});
