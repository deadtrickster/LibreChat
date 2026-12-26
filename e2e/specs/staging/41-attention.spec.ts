import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, open } from './helpers';
import type { Session } from './helpers';

/**
 * One "waiting on me" list across the box, the schedule each signal follows with a morning digest,
 * and room read marks the head keeps so two devices of one account agree.
 *
 * Every item is answered by its own buttons. A digest is built from data, pinned on the list and
 * pushed; the push service is the staging mock, so the assertion is the encrypted POST it receives.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SEAT = 'artifacts@staging';
const MOCK_PUSH_TARGET = 'mock:8000';

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

async function letibotKey(session: Session) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** The host room's third line, said as a blocker; the list keeps it until the operator answers it. */
const BLOCKER = {
  kind: 'blocker',
  id: 'blocker:host:3',
  seq: 3,
  since_ms: Date.now() - 2 * 3_600_000,
  title: 'db-fuzz@box2 is blocked',
  body: 'Which port does the staging arango listen on?',
  answer: 'room',
  room: 'host',
  author: 'db-fuzz@box2',
};
const EXTERNAL = {
  kind: 'external',
  id: 'external:cc@letibot:1',
  since_ms: Date.now() - 26 * 3_600_000,
  title: 'Land the deploy',
  body: 'the forge review',
  answer: 'none',
  seat: 'letibot@staging',
};

async function seedBox(mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  const cards = await mock.post('/_mock/head/cards', {
    data: {
      [SEAT]: [
        {
          req_id: 'req-41',
          title: 'The session asks a question',
          body: 'Which database should the e2e migration target?',
          choices: ['postgres', 'sqlite'],
        },
      ],
    },
  });
  expect(cards.ok(), `seed cards: ${cards.status()}`).toBeTruthy();
  const seeded = await mock.post('/_mock/head/attention', { data: { items: [BLOCKER, EXTERNAL] } });
  expect(seeded.ok(), `seed attention: ${seeded.status()}`).toBeTruthy();
  const rooms = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        {
          room: 'host',
          members: 4,
          lines: [
            { text: 'the gate is green', unread: false },
            { text: 'ship the rooms fix', say: 'decision', unread: false },
            {
              text: BLOCKER.body,
              author: BLOCKER.author,
              say: 'blocker',
              unread: false,
            },
          ],
        },
      ],
    },
  });
  expect(rooms.ok(), `seed rooms: ${rooms.status()}`).toBeTruthy();
}

async function openPanel(page: Page, testId: string, label: string) {
  const panel = page.getByTestId(testId);
  const rail = page.getByTestId(`nav-panel-${testId.replace(/-panel$/, '')}`);
  /* A desktop always has the rail; its letibot entries arrive once the head answers, so it is
   * waited for there and never swapped for the phone's header menu. */
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  if (!phone) {
    await expect(rail).toBeVisible({ timeout: 30_000 });
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else if (await rail.isVisible().catch(() => false)) {
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else {
    /* The drawer stays open across a reload now, over the header's own button, and may already
     * show the panel: wait for the page to settle on one of the three before acting. */
    const switcher = page.getByTestId('panel-switcher-button');
    const header = page.getByTestId('header-open-sidebar-button');
    const shown = (l: typeof panel) => l.isVisible().catch(() => false);
    await expect
      .poll(async () => (await shown(panel)) || (await shown(switcher)) || (await shown(header)))
      .toBe(true);
    await page.waitForTimeout(500);
    if (await panel.isVisible().catch(() => false)) {
      return panel;
    }
    if (!(await switcher.isVisible().catch(() => false))) {
      await header.click();
    }
    await switcher.click();
    const item = page.locator('[role^="menuitem"]', { hasText: label });
    await expect(item).toBeVisible();
    // Picked even when its panel is already the active one: the pick is what closes the menu.
    await item.click();
  }
  // The switcher fades out after a pick; the shot waits until it has left.
  await expect(page.locator('[role="menu"][data-leave]')).toHaveCount(0);
  await expect(panel).toBeVisible();
  return panel;
}

const openAttention = (page: Page) => openPanel(page, 'letibot-attention-panel', 'Waiting on you');
const openRooms = (page: Page) => openPanel(page, 'letibot-rooms-panel', 'Rooms');

test('every card, blocker and outside wait in one list, oldest first, each answered by its own buttons', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await seedBox(mock);
  await letibotKey(alex);
  await alex.page.reload();

  const panel = await openAttention(alex.page);
  const items = panel.getByTestId('letibot-attention-item');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toHaveAttribute('data-kind', 'external');
  await expect(items.nth(1)).toHaveAttribute('data-kind', 'blocker');
  await expect(items.nth(2)).toHaveAttribute('data-kind', 'card');
  await expect(items.nth(0).getByTestId('letibot-attention-age')).toHaveText('26h');
  await expect(alex.page.getByTestId('letibot-attention-badge').first()).toHaveText('3');
  await shot(alex.page, testInfo, 'attention-list-1440x900-light');

  /* Typed words are not an answer until the blocker's own button sends them, into its thread. */
  const since = Date.now() / 1000;
  const blocker = items.nth(1);
  await blocker.getByTestId('letibot-attention-reply-input').fill('8531');
  await blocker.getByTestId('letibot-attention-reply-send').click();
  await expect
    .poll(async () => {
      const log = await (await mock.get('/_log')).json();
      return log
        .filter(
          (row: { t: number; method: string; path: string }) =>
            row.t >= since && row.method === 'POST' && row.path === '/head/v1/rooms/host/messages',
        )
        .map((row: { body?: unknown }) => row.body);
    })
    .toEqual([{ text: '8531', thread: 3 }]);
  await expect(items).toHaveCount(2);

  /* The card's choice goes through the cards route, to the session that raised it. */
  await items.nth(1).getByTestId('letibot-attention-choice').first().click();
  await expect
    .poll(async () => {
      const state = await (await mock.get('/_mock/head/state')).json();
      return (state.answers ?? []).map((a: { req_id?: string }) => a.req_id);
    })
    .toContain('req-41');

  /* The phone: the same list, through the panel switcher. */
  await alex.page.setViewportSize({ width: 390, height: 844 });
  await openAttention(alex.page);
  await shot(alex.page, testInfo, 'attention-list-390x844-light');

  await close(alex);
  await mock.dispose();
});

test('a push opens the list, and a new card reaches a subscribed device', async ({ browser }) => {
  const alex = await open(browser, 'alex', { permissions: ['notifications'] });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await seedBox(mock);
  await letibotKey(alex);

  /* The tap target of every letibot push. */
  await alex.page.goto('/c/new?panel=letibot-attention');
  await expect(alex.page.getByTestId('letibot-attention-panel')).toBeVisible({ timeout: 20_000 });
  await expect(alex.page).not.toHaveURL(/panel=/);

  /* A device subscribed through the API, as Settings would; the push service is the mock. */
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const endpoint = `/push/e2e-attention-${Date.now()}`;
  const subscribed = await alex.api.post('/api/push/subscribe', {
    data: {
      endpoint: `http://${MOCK_PUSH_TARGET}${endpoint}`,
      keys: {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: crypto.randomBytes(16).toString('base64url'),
      },
    },
  });
  expect(subscribed.ok(), `subscribe: ${subscribed.status()}`).toBeTruthy();
  /* Daytime everywhere: the push is not held back for the digest by quiet hours. */
  await alex.api.post('/api/letibot/signals/prefs', {
    data: { endpoint: 'letibot', prefs: { quiet: { on: false } } },
  });

  /* The watcher's first pass learns where things stand; a card raised after it is new. */
  await expect
    .poll(
      async () => {
        const log = await (await mock.get('/_log')).json();
        return log.filter((row: { path: string }) => row.path === '/head/v1/sessions').length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const raised = Date.now() / 1000;
  await mock.post('/_mock/head/cards', {
    data: {
      [SEAT]: [
        { req_id: 'req-41', title: 'The session asks a question', body: 'q', choices: ['a'] },
        { req_id: 'req-42', title: 'A second card', body: 'push me', choices: ['yes', 'no'] },
      ],
    },
  });
  await expect
    .poll(
      async () => {
        const log = await (await mock.get('/_log')).json();
        return log.filter(
          (row: { t: number; method: string; path: string }) =>
            row.t >= raised && row.method === 'POST' && row.path === endpoint,
        ).length;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);

  await close(alex);
  await mock.dispose();
});

test('the schedule is saved per kind, and a digest sent now is pinned with what waited and what was decided', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await seedBox(mock);
  await letibotKey(alex);
  await alex.page.reload();
  await expect(alex.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });

  await alex.page.getByTestId('nav-user').click();
  await alex.page.getByTestId('nav-settings').click();
  const schedules = alex.page.getByTestId('letibot-signal-schedules');
  await expect(schedules).toBeVisible({ timeout: 15_000 });
  await schedules.getByTestId('letibot-signal-done').selectOption('off');
  await schedules.getByTestId('letibot-digest-at').fill('06:45');
  await expect
    .poll(
      async () => await (await alex.api.get('/api/letibot/signals/prefs?endpoint=letibot')).json(),
    )
    .toMatchObject({ kinds: { done: 'off' }, digest: { at: '06:45' } });
  await shot(alex.page, testInfo, 'attention-signals-1440x900-light');
  await schedules.getByTestId('letibot-digest-now').click();
  await expect(schedules.getByTestId('letibot-digest-sent')).toBeVisible({ timeout: 20_000 });
  await alex.page.keyboard.press('Escape');

  const panel = await openAttention(alex.page);
  const digest = panel.getByTestId('letibot-attention-digest');
  await expect(digest).toContainText('Morning digest: 3 waiting');
  await expect(digest).toContainText('Which port does the staging arango listen on?');
  await shot(alex.page, testInfo, 'attention-digest-1440x900-light');
  await digest.getByTestId('letibot-attention-digest-dismiss').click();
  await expect(digest).toHaveCount(0);

  await close(alex);
  await mock.dispose();
});

/** A seat question with a long row, listed by an older head both as its card and as its board row. */
const WALL_SEAT_ID = 'staging/cc-0d1e2f3a';
const WALL_QUESTION =
  'Stack 11 landed long ago. Type a dummy word into a secret card this morning, or move the probe to tonight?';
const WALL_ROW =
  'Secret-card e2e probe \u2014 after stack 11: an allow-all top-level session runs the probe, the operator types one fresh dummy word, then compare the sha prefix before marking it done';

test('the morning digest has each question once, question first, repeats counted, DMs as a count, answered from the card', async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/cards', {
    data: {
      [SEAT]: [
        {
          req_id: `seat-ask:${WALL_SEAT_ID}:1`,
          title: 'Board question from letibot@staging',
          body: WALL_QUESTION,
          choices: ['this morning', 'tonight'],
          owner: 'board',
          seat: 'letibot@staging',
          seat_id: WALL_SEAT_ID,
          board_row: 'Secret-card e2e probe',
          created_ms: Date.now() - 6 * 3_600_000,
        },
      ],
    },
  });
  await mock.post('/_mock/head/attention', {
    data: {
      items: [
        {
          kind: 'board',
          id: `board:${WALL_SEAT_ID}:1`,
          since_ms: 0,
          title: WALL_ROW,
          body: WALL_QUESTION,
          answer: 'seat',
          seat: 'letibot@staging',
          seat_id: WALL_SEAT_ID,
          options: ['this morning', 'tonight'],
        },
        BLOCKER,
      ],
    },
  });
  const art = (state: string) =>
    mock.post('/_mock/head/sessions', {
      data: {
        sessions: [
          {
            id: 's-art',
            model_id: 'letibot-artifacts',
            title: 'letibot-artifacts',
            state,
            live: true,
            remote_control: true,
          },
        ],
      },
    });
  await art('running');
  await letibotKey(alex);
  await alex.api.post('/api/letibot/signals/prefs', {
    data: {
      endpoint: 'letibot',
      prefs: { kinds: { done: 'digest', mention: 'digest' }, quiet: { on: false } },
    },
  });
  /* Reading the list puts the head under the watcher; each step waits two of its passes. */
  await alex.api.get('/api/letibot/attention?endpoint=letibot');
  /* The mock keeps its last 200 requests, so a pass is told by its time, not by a count. */
  const lastRead = async () => {
    const log = await (await mock.get('/_log')).json();
    return log
      .filter((row: { path: string }) => row.path === '/head/v1/sessions')
      .reduce((max: number, row: { t: number }) => Math.max(max, row.t), 0);
  };
  const passes = async () => {
    for (let i = 0; i < 2; i++) {
      const since = Date.now() / 1000;
      await expect.poll(lastRead, { timeout: 30_000 }).toBeGreaterThan(since);
    }
  };
  await passes();
  for (let turn = 0; turn < 4; turn++) {
    await art('idle');
    await passes();
    await art('running');
    await passes();
  }
  for (let n = 0; n < 33; n++) {
    await mock.post('/_mock/head/rooms/say', {
      data: {
        room: 'dm',
        to: 'operator',
        author: 'letibot@staging',
        text: `Reply ${n}: a long direct message the DM pane already shows in full, every word of it.`,
      },
    });
  }
  await passes();
  const sent = await alex.api.post('/api/letibot/digest/now', { data: { endpoint: 'letibot' } });
  expect(sent.ok(), `digest: ${sent.status()}`).toBeTruthy();

  await alex.page.reload();
  const panel = await openAttention(alex.page);
  const digest = panel.getByTestId('letibot-attention-digest');
  const waiting = digest.getByTestId('letibot-digest-waiting');
  await expect(waiting).toHaveCount(2);
  await expect(digest).not.toContainText('Board question from');
  await expect(waiting.nth(0)).toContainText(WALL_QUESTION);
  await expect(waiting.nth(0).getByTestId('letibot-attention-choice')).toHaveCount(2);
  await expect(digest.getByTestId('letibot-digest-done')).toContainText(
    'letibot-artifacts finished',
  );
  await expect(digest.getByTestId('letibot-digest-times')).toHaveText('x4');
  await expect(digest.getByTestId('letibot-digest-dms')).toContainText('33 direct messages');
  await expect(digest).not.toContainText('a long direct message');
  /* Nothing the digest already answers is listed again under it. */
  await expect(panel.getByTestId('letibot-attention-item')).toHaveCount(0);
  await shot(alex.page, testInfo, 'digest-1440x900-light');
  await waiting.nth(0).locator('summary').click();
  await expect(waiting.nth(0)).toContainText('compare the sha prefix');
  await shot(alex.page, testInfo, 'digest-row-open-1440x900-light');

  for (const theme of ['dark', 'light', 'dark'] as const) {
    if (theme === 'light') {
      await alex.page.setViewportSize({ width: 390, height: 844 });
    }
    await alex.page.evaluate((chosen) => localStorage.setItem('color-theme', chosen), theme);
    await alex.page.reload();
    const again = await openAttention(alex.page);
    await expect(again.getByTestId('letibot-digest-waiting')).toHaveCount(2);
    const size = alex.page.viewportSize();
    await shot(alex.page, testInfo, `digest-${size?.width}x${size?.height}-${theme}`);
  }

  /* The card's choice, pressed in the digest, goes to the session that holds it. */
  await alex.page
    .getByTestId('letibot-digest-waiting')
    .nth(0)
    .getByTestId('letibot-attention-choice')
    .first()
    .click();
  await expect
    .poll(async () => {
      const state = await (await mock.get('/_mock/head/state')).json();
      return (state.answers ?? []).map((a: { req_id?: string }) => a.req_id);
    })
    .toContain(`seat-ask:${WALL_SEAT_ID}:1`);

  await close(alex);
  await mock.dispose();
});

test('a room read on one device is read on the other: the head keeps the marks', async ({
  browser,
}) => {
  const desk = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await seedBox(mock);
  await letibotKey(desk);
  await desk.page.reload();

  /* The first visit counts from where the rooms stand, and says so to the head. */
  const deskRooms = await openRooms(desk.page);
  const deskHost = deskRooms.locator('[data-testid="letibot-room-row"][data-room="host"]');
  await expect(deskHost).toBeVisible();
  await expect
    .poll(async () => (await (await mock.get('/_mock/head/attention')).json()).marks.host)
    .toBe(3);

  /* Two lines arrive; the phone, a second device of the same account, counts them unread. */
  await mock.post('/_mock/head/rooms/say', { data: { room: 'host', text: 'one' } });
  await mock.post('/_mock/head/rooms/say', { data: { room: 'host', text: 'two' } });
  const phone = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const phoneRooms = await openRooms(phone.page);
  const phoneHost = phoneRooms.locator('[data-testid="letibot-room-row"][data-room="host"]');
  await expect(phoneHost.getByTestId('letibot-room-unread')).toHaveText('2');

  /* Read on the desk: on view, the head moves the mark, and the phone's list drops the count. */
  await deskHost.click();
  await expect(deskRooms.getByTestId('letibot-room-messages')).toContainText('two');
  await expect
    .poll(async () => (await (await mock.get('/_mock/head/attention')).json()).marks.host)
    .toBe(5);
  await phone.page.reload();
  const again = await openRooms(phone.page);
  await expect(
    again
      .locator('[data-testid="letibot-room-row"][data-room="host"]')
      .getByTestId('letibot-room-unread'),
  ).toHaveCount(0);

  await close(desk, phone);
  await mock.dispose();
});
