import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  close,
  conversationId,
  messageBodies,
  open,
  send,
  viewports,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * Two operator reports on one chat. A lone call's diff card (no reasoning, so no tool group around
 * it) touched the text under it. A run of wake turns from one session drew a row per turn, each with
 * its header and spacing: the run draws inside the reply it continues, as one message.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const SHOTS =
  process.env.E2E_SHOTS_DIR ?? path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'diff-gap');
/** The two chats, kept for a worker restarted after a failure. */
const CHATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'diff-gap-chats.json');
/** The least clear space between a card and the text under it, and the most before it reads loose. */
const CLEAR = 16;
const LOOSE = 24;
/** The most clear space between two lines of one reply (prose and note lines). */
const NOTE_GAP = 8;
const DEADLINE = "no turn end before the stream's deadline";

const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [320, 640],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1280, 800],
  [1920, 1080],
];
const THEMES = (process.env.E2E_THEMES ?? 'light').split(',') as ('light' | 'dark')[];

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** The clear space between each diff card and the first line of text under it. */
async function diffGaps(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('[data-testid="file-diff"]')).map(
      (el) => el.getBoundingClientRect().bottom,
    );
    const gaps: number[] = [];
    for (const text of document.querySelectorAll('.markdown')) {
      const top = (text.firstElementChild ?? text).getBoundingClientRect().top;
      const above = cards.filter((bottom) => bottom <= top + 1);
      if (above.length > 0) {
        gaps.push(Math.round(top - Math.max(...above)));
      }
    }
    return gaps;
  });
}

/**
 * The clear space between the reply's lines after its first one (prose, note lines, folded runs),
 * top to bottom, across every answer row: one reply with its wakes inside keeps one rhythm.
 */
async function runGaps(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const picked = Array.from(
      document.querySelectorAll(
        '.agent-turn .markdown, .agent-turn [data-testid="notice"], .agent-turn [data-testid="background-group"]',
      ),
    ).filter((el) => el.getBoundingClientRect().height > 0);
    const top = picked.filter((el) => !picked.some((other) => other !== el && other.contains(el)));
    const boxes = top.map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
    return boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index].bottom));
  });
}

/** Author headers a sighted reader sees on each message row, oldest first. */
async function shownHeaders(page: Page): Promise<number[]> {
  return page
    .locator('.message-render')
    .evaluateAll((rows) =>
      rows.map(
        (row) =>
          Array.from(row.querySelectorAll('h2')).filter(
            (h) => !h.classList.contains('sr-only') && h.getBoundingClientRect().height > 0,
          ).length,
      ),
    );
}

async function seedHistory(mock: APIRequestContext, rows: unknown[]) {
  expect((await mock.post('/_mock/head/history', { data: { [SESSION]: rows } })).ok()).toBe(true);
  const idle = await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } });
  expect(idle.ok()).toBe(true);
}

let editChat = '';
let wakeChat = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  if (fs.existsSync(CHATS_FILE)) {
    ({ editChat, wakeChat } = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')) as {
      editChat: string;
      wakeChat: string;
    });
    return;
  }
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const page = alex.page;

    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, 'e2e-lone-edit write it down');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    editChat = conversationId(page);
    await waitForAnswer(alex, editChat, 'nothing of ours is left unmerged');

    /* A turn that lost its reply to the stream deadline, then the session's record after it. */
    const prompt = 'e2e-old-deadline land the viewer branch';
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, prompt);
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    await expect(page.getByText(DEADLINE, { exact: false })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('letibot-reply-recovery')).toHaveAttribute(
      'data-phase',
      'missing',
      { timeout: 30_000 },
    );
    wakeChat = conversationId(page);
    const now = Date.now();
    const at = (seq: number) => now - 60_000 + seq * 1000;
    const room = (seq: number, text: string) =>
      `#${seq} [dm] from letibot@staging (external) to you\n> ${text}`;
    await seedHistory(
      mock,
      [
        { seq: 0, kind: 'user', speaker: 'operator', text: prompt },
        { seq: 1, kind: 'assistant', text: 'Asked letibot@staging whether anything is unmerged.' },
        { seq: 2, kind: 'user', speaker: 'agent', text: room(9246, 'Landed: main is green.') },
        { seq: 3, kind: 'assistant', text: 'Main landed; nothing of ours is left unmerged.' },
        { seq: 4, kind: 'user', speaker: 'agent', text: '[restart] daemon restarted (down 1s)' },
        { seq: 5, kind: 'user', speaker: 'agent', text: '[restart] daemon restarted (down 1s)' },
        {
          seq: 6,
          kind: 'user',
          speaker: 'agent',
          text: '[reseat] your system prompt and tools were updated',
        },
      ].map((row) => ({ ...row, ts: at(row.seq) })),
    );
    await page.reload();
    /* The prompt, the recovered reply, and the four wake turns after it, each stored apart. */
    const stored = async () =>
      ((await (await alex.api.get(`/api/messages/${wakeChat}`)).json()) as unknown[]).length;
    await expect.poll(stored, { timeout: 30_000 }).toBe(6);
    fs.mkdirSync(path.dirname(CHATS_FILE), { recursive: true });
    fs.writeFileSync(CHATS_FILE, JSON.stringify({ editChat, wakeChat }));
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

for (const [width, height] of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${width}x${height}-${theme}`;

    test(`text clears a lone diff card ${tag}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const s = await open(browser, 'alex', {
        viewport: { width, height },
        hasTouch: width < 1024,
      });
      try {
        const page = s.page;
        await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
        await page.goto(`/c/${editChat}`);
        const body = messageBodies(page).last();
        await expect(body).toContainText('nothing of ours is left unmerged', { timeout: 30_000 });
        await expect(body.getByTestId('file-diff')).toBeVisible();
        await page.waitForTimeout(800);
        await body
          .getByTestId('file-diff')
          .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await shot(page, `diff-gap-${tag}`);
        const gaps = await diffGaps(page);
        test.info().annotations.push({ type: 'gaps', description: JSON.stringify(gaps) });
        expect(gaps.length, 'text under the diff card').toBeGreaterThan(0);
        for (const gap of gaps) {
          expect.soft(gap, 'clear space under the diff card').toBeGreaterThanOrEqual(CLEAR);
          expect.soft(gap, 'no loose space under the diff card').toBeLessThanOrEqual(LOOSE);
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect.soft(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
      } finally {
        await close(s);
      }
    });

    test(`a run of wake turns draws as one reply ${tag}`, async ({ browser }) => {
      test.setTimeout(120_000);
      const s = await open(browser, 'alex', {
        viewport: { width, height },
        hasTouch: width < 1024,
      });
      try {
        const page = s.page;
        await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
        await page.goto(`/c/${wakeChat}`);
        const bodies = messageBodies(page);
        await expect(bodies.nth(1)).toContainText('Asked letibot@staging', { timeout: 30_000 });
        await page.waitForTimeout(1500);
        await bodies
          .last()
          .evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await shot(page, `wake-run-${tag}`);
        const headers = await shownHeaders(page);
        const gaps = await runGaps(page);
        test.info().annotations.push({ type: 'headers', description: JSON.stringify(headers) });
        test.info().annotations.push({ type: 'gaps', description: JSON.stringify(gaps) });
        /* The prompt, then the reply with its four wakes inside it as one row. A person-to-session
           chat draws no author header (spec 127). */
        expect
          .soft(headers, 'a row for the prompt, one for the reply and its wakes')
          .toEqual([0, 0]);
        /* Inside one message no line sits further than a paragraph's gap from the next; a row
           per wake leaves ~20px. A room line keeps exactly that gap to text (spec 127). */
        expect.soft(gaps.length, 'lines of the reply').toBeGreaterThanOrEqual(3);
        expect.soft(Math.max(...gaps), 'note spacing').toBeLessThanOrEqual(NOTE_GAP);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect.soft(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
      } finally {
        await close(s);
      }
    });
  }
}
