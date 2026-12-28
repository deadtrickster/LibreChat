import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { ensureSessionChat, PASSWORD, USERS, viewports } from './helpers';
import { BOARD_CARD, notesHistory, SEED_SEAT } from './head-seeds';

/**
 * A block brought into view in the middle of a chat lands clear of the bottom stack (the notice,
 * the card strip, the session line and the composer), with room above it, and the edge where the
 * column meets the stack fades instead of cutting text flush against the notice.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS =
  process.env.E2E_SHOTS_DIR ?? path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'room-shots');
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'ugly-chat.json');
/** The least room between a landed block and the stack. */
const ROOM = 16;

const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [320, 640],
  [412, 915],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
];
const THEMES = (process.env.E2E_THEMES ?? 'light,dark').split(',') as ('light' | 'dark')[];
const STACKS = ['stack', 'bare'] as const;

const NOTICE = {
  version: 1,
  level: 'info',
  kind: 'provider',
  text: 'deepseek41 is back: the outage wait ended and the session resumed',
  since_ms: 90_000,
  model: SEED_SEAT,
};

async function seedStack(mock: APIRequestContext, on: boolean) {
  await mock.post('/_mock/head/cards', { data: { [SEED_SEAT]: on ? [BOARD_CARD] : [] } });
  await mock.post('/_mock/head/notice', { data: { [SEED_SEAT]: on ? NOTICE : null } });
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
  return { context, page };
}

async function shoot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

type Landing = { index: number; bottom: number; stackTop: number; fits: boolean };

/**
 * Brings each payload block into view from above, the way a jump to a block does
 * (`scrollIntoView` with `nearest`), and reports where its bottom lands against the stack's top:
 * the highest painted box inside the composer band. A block taller than the column cannot clear
 * it and is reported as not fitting.
 */
async function landEachBlock(page: Page): Promise<Landing[]> {
  return page.evaluate(async () => {
    const blocks = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid="file-diff"], [data-testid="message-body"] img',
      ),
    ].filter((el) => el.getBoundingClientRect().height >= 20);
    const scrollerOf = (el: HTMLElement) => {
      let s = el.parentElement;
      while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) {
        s = s.parentElement;
      }
      return s;
    };
    const stackTop = () =>
      Math.min(
        ...[...document.querySelectorAll('[data-composer-band] *')]
          .map((e) => e.getBoundingClientRect())
          .filter((b) => b.width > 0 && b.height > 0)
          .map((b) => b.top),
      );
    const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)));
    const out: Landing[] = [];
    for (const [index, el] of blocks.entries()) {
      const scroller = scrollerOf(el);
      if (!scroller) {
        continue;
      }
      scroller.scrollTop = 0;
      await frame();
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      await frame();
      await frame();
      const top = stackTop();
      const rect = el.getBoundingClientRect();
      const header = document.querySelector('[data-testid="chat-header"]');
      const ceiling = Math.max(
        scroller.getBoundingClientRect().top,
        header?.getBoundingClientRect().bottom ?? 0,
      );
      out.push({
        index,
        bottom: Math.round(rect.bottom),
        stackTop: Math.round(top),
        fits: rect.height + 32 < top - ceiling,
      });
    }
    return out;
  });
}

let chatId = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  chatId = await ensureSessionChat(browser, mock, CHAT_FILE, notesHistory);
  await mock.dispose();
});

for (const stack of STACKS) {
  for (const [width, height] of VIEWPORTS) {
    for (const theme of THEMES) {
      const tag = `${width}x${height}-${theme}-${stack}`;
      test(`bottom room ${tag}`, async ({ browser }) => {
        test.setTimeout(120_000);
        const mock = await pwRequest.newContext({ baseURL: MOCK });
        await seedStack(mock, stack === 'stack');
        const { context, page } = await login(browser, { width, height }, theme);
        try {
          await page.goto(`/c/${chatId}`);
          await expect(page.getByTestId('message-body').first()).toBeVisible({ timeout: 30_000 });
          await expect(page.locator('[data-testid="file-diff"]').first()).toBeAttached({
            timeout: 30_000,
          });
          if (stack === 'stack') {
            await expect(page.getByTestId('letibot-dock-row')).toContainText('deepseek41 is back', {
              timeout: 15_000,
            });
          }
          await page.waitForTimeout(1_000);

          const landings = await landEachBlock(page);
          expect(landings.length, 'payload blocks found').toBeGreaterThan(1);
          for (const l of landings.filter((x) => x.fits)) {
            expect(
              l.bottom,
              `block ${l.index} lands ${l.stackTop - l.bottom}px above the stack`,
            ).toBeLessThanOrEqual(l.stackTop - ROOM);
          }

          /* The reported screen: the second diff brought up from above, mid-conversation. */
          const second = page.locator('[data-testid="file-diff"]').nth(1);
          await second.evaluate((el) => {
            let s = el.parentElement;
            while (s && !/(auto|scroll)/.test(getComputedStyle(s).overflowY)) {
              s = s.parentElement;
            }
            if (s) s.scrollTop = 0;
            el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
          });
          await shoot(page, `chat-mid-${tag}`);

          /* The files-changed jump: its card lands under the header and clear of the stack. */
          const rows = page.locator('button[data-testid="file-change-row"]');
          if ((await rows.count()) > 0) {
            await page.getByTestId('file-changes').first().scrollIntoViewIfNeeded();
            const path0 = await rows.first().getAttribute('data-file-path');
            await rows.first().click();
            const target = path0
              ? page.locator(`[data-testid="file-diff"][data-file-path="${path0}"]`).first()
              : page.locator('[data-testid="file-diff"]').first();
            const clear = () =>
              target.evaluate((el) => {
                const band = [...document.querySelectorAll('[data-composer-band] *')]
                  .map((e) => e.getBoundingClientRect())
                  .filter((b) => b.width > 0 && b.height > 0)
                  .map((b) => b.top);
                return Math.round(Math.min(...band) - el.getBoundingClientRect().bottom);
              });
            await expect.poll(clear, { timeout: 5_000 }).toBeGreaterThanOrEqual(0);
            await shoot(page, `chat-jump-${tag}`);
          }

          /* At the end the last message clears the stack as before. */
          await page.evaluate(() => {
            const end = document.getElementById('messages-end');
            end?.scrollIntoView({ block: 'end', behavior: 'instant' });
          });
          await shoot(page, `chat-end-${tag}`);
        } finally {
          await context.close();
          await mock.dispose();
        }
      });
    }
  }
}
