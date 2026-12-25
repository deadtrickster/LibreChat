import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { apiAs, conversationId, PASSWORD, send, USERS, viewports, waitForAnswer } from './helpers';
import { BOARDS_SEED, BOARD_CARD, PINNED_ROOM, ROOM_LINES, SEED_SEAT, SPILL } from './head-seeds';

/**
 * Shots of one letibot session as the operator lives in it, for a judge that reads pictures: a
 * long mixed turn (thoughts, reads, edits with diffs, pictures), a recovered turn full of harness
 * notes and relayed room lines, a pinned notice, a waiting card, the rooms and the boards.
 * Nothing here asserts the look; the shots are the output.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SEAT = SEED_SEAT;
const SHOTS =
  process.env.E2E_SHOTS_DIR ?? path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'ugly-shots');
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'ugly-chat.json');

/** E2E_VIEWPORTS narrows a run to a slice of the audit matrix; unset, every width is shot. */
const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [320, 640],
  [375, 667],
  [390, 844],
  [844, 390],
  [768, 1024],
  [900, 1000],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
];
/** Panels are shot at a phone, the tablet and a desktop, or wherever E2E_PANEL_VIEWPORTS says. */
const PANEL_VIEWPORTS = new Set(
  (process.env.E2E_PANEL_VIEWPORTS ?? '390x844,900x1000,1440x900').split(','),
);
const THEMES = (process.env.E2E_THEMES ?? 'light,dark').split(',') as ('light' | 'dark')[];

const NOTES_HISTORY = () => {
  const now = Date.now();
  const turn = 't-ugly#1';
  const row = (seq: number, role: string, text: string) => ({
    seq,
    role,
    text,
    ts: now - (20 - seq) * 1_000,
    turn_id: turn,
  });
  return [
    row(0, 'user', 'e2e-old-deadline what is pending'),
    row(
      1,
      'notice',
      '#7470 [host] from letibot@box1 (external) to all, evidence 24f7b60c0, announce\n> "stack 9 (24f7b60c0) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. New: self-hosted outage wait + auto-resume, provider notices lift on recovery."',
    ),
    row(2, 'assistant', 'Nothing pending.'),
    row(
      3,
      'notice',
      `[monitor] beyond the ask: wrote ${SPILL}/touch-image-test.js outside the worktree; added a skip to ${SPILL}/touch-image-area.js; added a skip to ${SPILL}/old-layout-test.js, and 3 more`,
    ),
    row(
      4,
      'notice',
      '#7471 [host] from letibot@box1 (external) to all, evidence 535414944, announce\n> "stack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. TUI user-story fixes, head-api `held` + board answer route."',
    ),
    row(5, 'notice', '[meanwhile] cc@box2 finished the reflow gate: 114 passed'),
    row(6, 'assistant', 'Nothing pending.'),
  ];
};

async function letibotKey(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function login(browser: Browser, viewport: { width: number; height: number }, theme: string) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 1024 });
  await context.addInitScript(
    ({ nav, chosen }) => {
      try {
        localStorage.setItem('navVisible', nav);
        localStorage.setItem('color-theme', chosen);
      } catch {
        /* a sandboxed frame */
      }
    },
    { nav: String(viewport.width >= 768), chosen: theme },
  );
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function seedSurroundings(mock: APIRequestContext) {
  await mock.post('/_mock/head/cards', { data: { [SEAT]: [BOARD_CARD] } });
  await mock.post('/_mock/head/notice', {
    data: {
      [SEAT]: {
        version: 1,
        level: 'info',
        kind: 'provider',
        text: 'deepseek41 is back: the outage wait ended and the session resumed',
        since_ms: 90_000,
        model: SEAT,
      },
    },
  });
  /* A pinned announcement, as the coordinator pins one after a deploy: the banner over the app. */
  await mock.post('/_mock/head/rooms', { data: { rooms: [PINNED_ROOM] } });
  for (const line of ROOM_LINES) {
    await mock.post('/_mock/head/rooms/say', { data: { room: 'host', ...line } });
  }
  await mock.post('/_mock/head/seats', { data: BOARDS_SEED });
}

async function shoot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function openPanel(page: Page, rail: string, label: string, panel: string) {
  const button = page.getByTestId(rail);
  const mounted = await button
    .waitFor({ state: 'attached', timeout: 10_000 })
    .then(() => true)
    .catch(() => false);
  if (mounted && (await button.isVisible().catch(() => false))) {
    if (
      !(await page
        .getByTestId(panel)
        .isVisible()
        .catch(() => false))
    ) {
      await button.click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    await page.locator('[role^="menuitem"]', { hasText: label }).first().click();
  }
  await expect(page.getByTestId(panel)).toBeVisible({ timeout: 15_000 });
}

/** The composer chips' controls as laid out: a picture shows the glyph, not the hit box. */
async function recordHitBoxes(page: Page, tag: string) {
  const boxes = await page.locator('[data-testid^="composer-active-"] button').evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return {
        label: el.getAttribute('aria-label') ?? '',
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    }),
  );
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, `hits-${tag}.json`), JSON.stringify(boxes));
}

let chatId = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  if (fs.existsSync(CHAT_FILE)) {
    chatId = (JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')) as { id: string }).id;
  } else {
    await mock.post('/_mock/head/reset');
    const { api } = await apiAs('alex');
    await letibotKey(api);
    const { context, page } = await login(browser, { width: 1280, height: 900 }, 'light');
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEAT)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, 'e2e-mixed-turn change the port');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    chatId = conversationId(page);
    const s = { page, api } as unknown as Parameters<typeof waitForAnswer>[0];
    await waitForAnswer(s, chatId, 'Done: three files changed.');
    await send(page, 'e2e-old-deadline what is pending');
    await waitForAnswer(s, chatId, 'no turn end before').catch(() => undefined);
    await mock.post('/_mock/head/history', { data: { [SEAT]: NOTES_HISTORY() } });
    await mock.post('/_mock/head/status', { data: { [SEAT]: { state: 'idle' } } });
    await page.goto(`/c/${chatId}`);
    await expect(
      page.locator('[data-note="true"], [data-testid="background-group"]').first(),
    ).toBeVisible({ timeout: 30_000 });
    await mock.post('/_mock/head/history', { data: { [SEAT]: [] } });
    /* The notes a live reply carries in its text, as a session relays them. */
    await send(page, 'e2e-live-notes what changed');
    await waitForAnswer(s, chatId, '114 passed');
    await api.post('/api/convos/update', {
      data: { arg: { conversationId: chatId, title: 'touch image tests' } },
    });
    fs.writeFileSync(CHAT_FILE, JSON.stringify({ id: chatId }));
    await context.close();
  }
  await seedSurroundings(mock);
  await mock.dispose();
});

for (const [width, height] of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${width}x${height}-${theme}`;
    test(`ugly ${tag}`, async ({ browser }) => {
      test.setTimeout(180_000);
      const { context, page } = await login(browser, { width, height }, theme);
      try {
        await page.goto(`/c/${chatId}`);
        await expect(page.getByTestId('message-body').first()).toBeVisible({ timeout: 30_000 });
        await expect(
          page.locator('[data-note="true"], [data-testid="background-group"]').first(),
        ).toBeAttached({ timeout: 30_000 });
        await page.waitForTimeout(1_500);
        await shoot(page, `chat-end-${tag}`);
        await recordHitBoxes(page, tag);
        await page.evaluate(() => {
          const body = document.querySelector('[data-testid="message-body"]');
          let el: HTMLElement | null = body as HTMLElement | null;
          while (el && el.scrollHeight <= el.clientHeight + 1) {
            el = el.parentElement;
          }
          if (el) {
            el.scrollTop = 0;
          }
        });
        await page.waitForTimeout(800);
        await shoot(page, `chat-top-${tag}`);
        const middle = page.locator('[data-testid="file-diff"]').first();
        if ((await middle.count()) > 0) {
          await middle.scrollIntoViewIfNeeded();
          await shoot(page, `chat-mid-${tag}`);
        }
        if (PANEL_VIEWPORTS.has(`${width}x${height}`)) {
          await openPanel(page, 'nav-panel-letibot-rooms', 'Rooms', 'letibot-rooms-panel');
          await shoot(page, `rooms-list-${tag}`);
          await page.getByTestId('letibot-room-row').first().click();
          await expect(page.getByTestId('letibot-room-message').last()).toBeVisible();
          await shoot(page, `rooms-room-${tag}`);
          await page.goto(`/c/${chatId}`);
          await expect(page.getByTestId('message-body').first()).toBeVisible({ timeout: 30_000 });
          await openPanel(page, 'nav-panel-letibot-boards', 'Boards', 'letibot-boards-panel');
          await expect(page.getByTestId('letibot-seat-row').first()).toBeVisible();
          const seat = page.locator('[data-testid="letibot-seat-row"][data-seat="box1/cc-1"]');
          await (
            (await seat.count()) > 0 ? seat.first() : page.getByTestId('letibot-seat-row').first()
          ).click();
          await shoot(page, `boards-seat-${tag}`);
          /* The board's own page, as the panel's expand opens it. */
          await page.goto(`/boards?seat=${encodeURIComponent('box1/cc-1')}`);
          await page.waitForTimeout(2_500);
          await shoot(page, `boards-page-${tag}`);
        }
      } finally {
        await context.close();
      }
    });
  }
}
