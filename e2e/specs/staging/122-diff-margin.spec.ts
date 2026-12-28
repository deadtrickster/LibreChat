import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import {
  close,
  conversationId,
  messageBodies,
  open,
  send,
  viewports,
  waitForAnswer,
} from './helpers';

/**
 * Prose after a card (a diff, a tool row or run, a picture) keeps clear of it: the card's edge and
 * the first line of the text never touch.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const SHOTS =
  process.env.E2E_SHOTS_DIR ?? path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'diff-margin');
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'diff-margin-chat.json');
/** The least clear space between a card and the text under it. */
const CLEAR = 16;

const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [320, 640],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
];
const THEMES = (process.env.E2E_THEMES ?? 'light,dark').split(',') as ('light' | 'dark')[];

type Gap = { card: string; text: string; gap: number };

/** Each text part that follows a card, with the clear space above it. */
async function cardToText(body: Locator): Promise<Gap[]> {
  return body.evaluate((root) => {
    const CARDS: [string, string][] = [
      ['[data-testid="file-diff"]', 'diff'],
      ['[data-testid="tool-call"]', 'tool'],
      /* A run of tool rows; one that ends in an edit's diff card is named by the card. */
      ['[data-fold-root]', 'group'],
      ['[data-testid="attachment-images"], [data-testid="tool-attachments"]', 'media'],
    ];
    const cards: { kind: string; bottom: number }[] = [];
    for (const [selector, kind] of CARDS) {
      for (const el of root.querySelectorAll(selector)) {
        const box = el.getBoundingClientRect();
        if (box.height > 0) {
          const holdsDiff = kind === 'group' && el.querySelector('[data-testid="file-diff"]');
          cards.push({ kind: holdsDiff ? 'diff' : kind, bottom: box.bottom });
        }
      }
    }
    const out: Gap[] = [];
    for (const text of root.querySelectorAll('.markdown')) {
      const first = text.firstElementChild ?? text;
      const top = first.getBoundingClientRect().top;
      const above = cards.filter((c) => c.bottom <= top + 1);
      if (above.length === 0) {
        continue;
      }
      const nearest = above.reduce((a, b) => (b.bottom > a.bottom ? b : a));
      out.push({
        card: nearest.kind,
        text: (text.textContent ?? '').trim().slice(0, 24),
        gap: Math.round(top - nearest.bottom),
      });
    }
    return out;
  });
}

let chatId = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  if (fs.existsSync(CHAT_FILE)) {
    chatId = (JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')) as { id: string }).id;
    return;
  }
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  try {
    await mock.post('/_mock/head/reset');
    const key = await alex.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok()).toBeTruthy();
    await alex.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(alex.page.getByTestId('text-input')).toBeVisible();
    await send(alex.page, 'e2e-mixed-turn change the port');
    await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    chatId = conversationId(alex.page);
    await waitForAnswer(alex, chatId, 'Done: three files changed.');
    fs.mkdirSync(path.dirname(CHAT_FILE), { recursive: true });
    fs.writeFileSync(CHAT_FILE, JSON.stringify({ id: chatId }));
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

for (const [width, height] of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${width}x${height}-${theme}`;
    test(`text clears the card above it ${tag}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const s = await open(browser, 'alex', {
        viewport: { width, height },
        hasTouch: width < 1024,
      });
      try {
        const page = s.page;
        await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
        await page.goto(`/c/${chatId}`);
        const body = messageBodies(page).last();
        await expect(body).toContainText('Done: three files changed.', { timeout: 30_000 });
        await page.waitForTimeout(800);
        const gaps = await cardToText(body);
        test.info().annotations.push({ type: 'gaps', description: JSON.stringify(gaps) });
        const afterDiff = gaps.filter((g) => g.card === 'diff');
        expect.soft(afterDiff.length, 'text after a diff card').toBeGreaterThan(0);
        for (const g of gaps) {
          expect.soft(g.gap, `${g.card} > "${g.text}"`).toBeGreaterThanOrEqual(CLEAR);
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect.soft(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
        const text = body.locator('.markdown', { hasText: 'Both files now agree' });
        await text.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await page.mouse.move(1, 1);
        await page.waitForTimeout(300);
        fs.mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(SHOTS, `diff-margin-${tag}.png`) });
      } finally {
        await close(s);
      }
    });
  }
}
