import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { conversationId, messageBodies, open, close, send, viewports } from './helpers';
import type { Session } from './helpers';

/**
 * A chat of replies, background runs and daemon notices reads dense: inline code is set in a
 * smaller face with no chip, turns sit close, and a notice or a folded run carries no action row.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const DEADLINE = "no turn end before the stream's deadline";
const SHOTS =
  process.env.E2E_SHOTS_DIR ?? path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'density');
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'density-chat.json');

/** Bounds: with the wake run folded into the reply it continues, the one gap between turns on a
 *  pointer is the prompt to that reply (51px; the hover strip hidden under the bubble lies in it). */
const TURN_GAP = 56;
const TURN_GAP_TOUCH = 18;
const HEADER_GAP = 4;
const CHIP_PAD = 1.5;
const CHIP_ALPHA = 0.4;
const TAP = 40;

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

const REPLY =
  '`letibot@box1` landed artifactd `main` to `3deac6a` (fast-forward `dc9915c..3deac6a`), ' +
  'including the viewer-identity and max-files work. `go vet` and `go test ./...` are green; ' +
  'nothing of ours is left unmerged.';
const ROOM = (seq: number, text: string) =>
  `#${seq} [host] from letibot@staging (external) to all, announce\n> ${text}`;

async function deadlineChat(alex: Session, prompt: string): Promise<string> {
  const page = alex.page;
  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, prompt);
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  await expect(page.getByText(DEADLINE, { exact: false })).toBeVisible({ timeout: 60_000 });
  return conversationId(page);
}

/** The shot's chat: a reply full of inline code, folded background runs, daemon restarts. */
async function seed(mock: APIRequestContext, prompt: string) {
  const now = Date.now();
  const at = (seq: number) => now - 60_000 + seq * 1000;
  const record = [
    { seq: 0, kind: 'user', speaker: 'operator', text: prompt },
    { seq: 1, kind: 'assistant', text: REPLY },
    { seq: 2, kind: 'user', speaker: 'agent', text: ROOM(9246, 'landed artifactd main') },
    { seq: 3, kind: 'assistant', text: 'Nothing pending.' },
    {
      seq: 4,
      kind: 'user',
      speaker: 'agent',
      text: '[restart] The daemon restarted (down 1s). Nothing was running.',
    },
    { seq: 5, kind: 'user', speaker: 'agent', text: ROOM(9301, 'stack 12 deployed') },
    { seq: 6, kind: 'assistant', text: 'Standing by.' },
    {
      seq: 7,
      kind: 'user',
      speaker: 'agent',
      text: '[restart] The daemon restarted (down 1s). Nothing was running.',
    },
  ].map((row) => ({ ...row, ts: at(row.seq) }));
  expect((await mock.post('/_mock/head/history', { data: { [SESSION]: record } })).ok()).toBe(true);
  const idle = await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } });
  expect(idle.ok()).toBe(true);
}

async function login(browser: Browser, viewport: { width: number; height: number }, theme: string) {
  const touch = viewport.width < 1024;
  const s = await open(browser, 'alex', { viewport, hasTouch: touch });
  await s.page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
  return s;
}

type Gaps = {
  turns: { from: number; gap: number }[];
  headers: number[];
  quietActions: number[];
  replyActions: { opacity: number; height: number }[];
};

/** Empty space the reader sees: from a turn's last painted line to the next turn's first. */
async function measure(page: Page): Promise<Gaps> {
  return page.evaluate(() => {
    const shown = (el: Element) => {
      if (getComputedStyle(el).visibility === 'hidden') {
        return false;
      }
      for (let e: Element | null = el; e; e = e.parentElement) {
        if (Number(getComputedStyle(e).opacity) < 0.05) {
          return false;
        }
      }
      return true;
    };
    /** Ink: text, icons, pictures, tap targets and boxes with a fill or an edge; never an empty
     *  layout box. */
    const inked = (el: Element) => {
      if (el.matches('svg, img, canvas, video, button, summary, [role="button"]')) {
        return true;
      }
      const s = getComputedStyle(el);
      const fill = !/^(transparent|rgba\(.*,\s*0\))$/.test(s.backgroundColor);
      return fill || parseFloat(s.borderTopWidth) > 0 || parseFloat(s.borderBottomWidth) > 0;
    };
    const painted = (root: Element) => {
      const out: DOMRect[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        if (!n.textContent?.trim() || !el || !shown(el)) {
          continue;
        }
        const range = document.createRange();
        range.selectNodeContents(n);
        out.push(...range.getClientRects());
      }
      for (const el of root.querySelectorAll('*')) {
        if (!el.closest('svg') || el.matches('svg')) {
          if (inked(el) && shown(el)) {
            out.push(el.getBoundingClientRect());
          }
        }
      }
      return out.filter((r) => r.width > 2 && r.height > 2);
    };
    const rows = [...document.querySelectorAll('.message-render')];
    const bodies = rows.map((row) => row.querySelector('[data-testid="message-body"]'));
    const turns: { from: number; gap: number }[] = [];
    for (let i = 0; i + 1 < rows.length; i++) {
      const body = bodies[i];
      if (!body) {
        continue;
      }
      const footer = body.nextElementSibling;
      const mine = [...painted(body), ...(footer ? painted(footer) : [])];
      const next = painted(rows[i + 1]);
      if (mine.length === 0 || next.length === 0) {
        continue;
      }
      const bottom = Math.max(...mine.map((r) => r.bottom));
      const top = Math.min(...next.map((r) => r.top));
      turns.push({ from: i, gap: Math.round(top - bottom) });
    }
    const headers = rows.flatMap((row, i) => {
      const h = row.querySelector('h2:not(.sr-only)');
      const body = bodies[i];
      if (!h || !body) {
        return [];
      }
      const text = painted(h).filter((r) => r.height < 30);
      const first = painted(body);
      if (text.length === 0 || first.length === 0) {
        return [];
      }
      return [
        Math.round(Math.min(...first.map((r) => r.top)) - Math.max(...text.map((r) => r.bottom))),
      ];
    });
    const quiet = rows.filter((row) => {
      const body = row.querySelector('[data-testid="message-body"]');
      if (!body) {
        return false;
      }
      const prose = body.querySelector('.markdown, [data-testid="text-part"]');
      return prose == null;
    });
    const quietActions = quiet.map((row) => row.querySelectorAll('.hover-button').length);
    const replyActions = rows
      .filter((row) => !quiet.includes(row) && row.querySelector('.agent-turn'))
      .flatMap((row) =>
        [...row.querySelectorAll<HTMLElement>('.hover-button')].map((b) => ({
          opacity: Number(getComputedStyle(b).opacity),
          height: Math.round(b.getBoundingClientRect().height),
        })),
      );
    return { turns, headers, quietActions, replyActions };
  });
}

async function shoot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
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
    const prompt = 'e2e-old-deadline did artifactd land';
    chatId = await deadlineChat(alex, prompt);
    await seed(mock, prompt);
    await alex.page.reload();
    await expect(messageBodies(alex.page)).toHaveCount(2, { timeout: 30_000 });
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
    test(`density ${tag}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const s = await login(browser, { width, height }, theme);
      try {
        const page = s.page;
        await page.goto(`/c/${chatId}`);
        const bodies = messageBodies(page);
        await expect(bodies).toHaveCount(2, { timeout: 30_000 });
        const reply = bodies.nth(1);
        const chip = reply.locator('code', { hasText: '3deac6a' }).first();
        await expect(chip).toBeVisible();

        const look = await chip.evaluate((el) => {
          const own = getComputedStyle(el);
          const text = getComputedStyle(el.parentElement as HTMLElement);
          const alpha = (c: string) => {
            const m = c.match(/rgba?\(([^)]+)\)/);
            if (!m) {
              return c === 'transparent' ? 0 : 1;
            }
            const parts = m[1].split(/[\s,/]+/).filter(Boolean);
            return parts.length > 3 ? Number(parts[3]) : 1;
          };
          return {
            alpha: alpha(own.backgroundColor),
            padStart: parseFloat(own.paddingLeft),
            padEnd: parseFloat(own.paddingRight),
            ratio: parseFloat(own.fontSize) / parseFloat(text.fontSize),
            colour: own.color,
            textColour: text.color,
            mono: /mono|courier|consol/i.test(own.fontFamily),
          };
        });
        test.info().annotations.push({ type: 'chip', description: JSON.stringify(look) });
        expect.soft(look.alpha, 'chip tint').toBeLessThanOrEqual(CHIP_ALPHA);
        expect.soft(look.padStart, 'chip padding').toBeLessThanOrEqual(CHIP_PAD);
        expect.soft(look.padEnd, 'chip padding').toBeLessThanOrEqual(CHIP_PAD);
        expect.soft(look.ratio).toBeGreaterThan(0.82);
        expect.soft(look.ratio).toBeLessThan(0.875);
        expect.soft(look.colour, 'code reads apart from prose').not.toBe(look.textColour);
        expect.soft(look.mono).toBe(true);

        await reply.scrollIntoViewIfNeeded();
        await page.mouse.move(1, 1);
        await page.waitForTimeout(300);
        const gaps = await measure(page);
        test.info().annotations.push({ type: 'gaps', description: JSON.stringify(gaps) });
        const touch = width < 1024;
        for (const turn of gaps.turns) {
          expect
            .soft(turn.gap, `gap after turn ${turn.from}`)
            .toBeLessThanOrEqual(touch ? TURN_GAP_TOUCH : TURN_GAP);
        }
        for (const gap of gaps.headers) {
          expect.soft(gap, 'header to first part').toBeLessThanOrEqual(HEADER_GAP);
        }
        const quietParts = page.locator(
          '[data-testid="message-body"] [data-testid="notice"], [data-testid="message-body"] [data-testid="background-group"]',
        );
        const quietActions = await quietParts.evaluateAll((els) =>
          els.map((el) => el.querySelectorAll('.hover-button').length),
        );
        expect.soft(quietActions.length, 'notice and background parts').toBeGreaterThanOrEqual(3);
        for (const n of quietActions) {
          expect.soft(n, 'a notice or a folded run has no action row').toBe(0);
        }
        for (const b of gaps.replyActions) {
          if (touch) {
            expect.soft(b.height, 'tap target on touch').toBeGreaterThanOrEqual(TAP);
          }
        }

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect.soft(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
        await shoot(page, `density-${tag}`);
        if (!touch) {
          /* The floating actions come up under the hovered reply, over the gap. */
          await reply.hover();
          const copy = page.locator('.message-render').nth(1).locator('.hover-button').first();
          await expect.soft(copy).toHaveCSS('opacity', '1');
          await page.waitForTimeout(300);
          await page.screenshot({ path: path.join(SHOTS, `density-hover-${tag}.png`) });
        }
      } finally {
        await close(s);
      }
    });
  }
}
