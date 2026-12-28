import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ensureSessionChat, PASSWORD, USERS, viewports } from './helpers';
import {
  BOARDS_SEED,
  BOARD_CARD,
  notesHistory,
  PINNED_ROOM,
  ROOM_LINES,
  SEED_SEAT,
} from './head-seeds';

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

async function login(browser: Browser, viewport: { width: number; height: number }, theme: string) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 1024 });
  await context.addInitScript(
    ({ nav, chosen }) => {
      try {
        /* v0.9 keeps the sidebar under its own key; `navVisible` is the older name. */
        localStorage.setItem('unifiedSidebarExpanded', nav);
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

/** Says a shot is due before it is taken, so `check-shots.py` can tell a missing one. */
function plan(name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.appendFileSync(path.join(SHOTS, 'planned.txt'), `${name}\n`);
}

async function shoot(page: Page, name: string) {
  plan(name);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Scrolls the transcript, the element that actually scrolls, to `to` (a number, or the first
 *  diff card's top); answers where it landed and how far it can go. */
async function scrollTranscript(page: Page, to: number | 'diff') {
  return page.evaluate((target) => {
    const body = document.querySelector('[data-testid="message-body"]');
    let el: HTMLElement | null = body as HTMLElement | null;
    while (el) {
      const { overflowY } = getComputedStyle(el);
      if (
        (overflowY === 'auto' || overflowY === 'scroll') &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        break;
      }
      el = el.parentElement;
    }
    if (el == null) {
      return null;
    }
    if (target === 'diff') {
      const diff = document.querySelector('[data-testid="file-diff"]');
      if (diff == null) {
        return null;
      }
      el.scrollTop += diff.getBoundingClientRect().top - el.getBoundingClientRect().top;
    } else {
      el.scrollTop = target;
    }
    return { top: Math.round(el.scrollTop), max: Math.round(el.scrollHeight - el.clientHeight) };
  }, to);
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
  chatId = await ensureSessionChat(browser, mock, CHAT_FILE, notesHistory);
  await seedSurroundings(mock);
  await mock.dispose();
});

for (const [width, height] of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${width}x${height}-${theme}`;
    test(`ugly ${tag}`, async ({ browser }) => {
      test.setTimeout(180_000);
      /* Every shot this width owes, said first: a step that throws leaves its shot missing. */
      plan(`chat-end-${tag}`);
      if (PANEL_VIEWPORTS.has(`${width}x${height}`)) {
        for (const pane of ['rooms-list', 'rooms-room', 'boards-seat', 'boards-page']) {
          plan(`${pane}-${tag}`);
        }
      }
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
        /* Top and middle are shot only where they are other frames than the end: a chat that
           fits its view has one frame, and a middle that lands on the top or the end is that one. */
        const top = await scrollTranscript(page, 0);
        if (top != null && top.max > 0) {
          await page.waitForTimeout(800);
          await shoot(page, `chat-top-${tag}`);
          const mid = await scrollTranscript(page, 'diff');
          if (mid != null && mid.top > 0 && mid.top < mid.max) {
            await page.waitForTimeout(800);
            await shoot(page, `chat-mid-${tag}`);
          }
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
