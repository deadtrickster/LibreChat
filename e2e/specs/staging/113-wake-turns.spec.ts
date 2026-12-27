import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, conversationId, expectAlive, messageBodies, open, send } from './helpers';
import type { Session } from './helpers';

/**
 * Wake turns: the session answering a delivery (a restart, a room message) after the chat's turn
 * ended. The TUI draws each as its own reply. The chat used to glue them onto the recovered
 * reply, fold the model's answers into a background line by their words, and never see later ones.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const DEADLINE = "no turn end before the stream's deadline";
const REPLY = 'Touch scroll report: the list scrolls under a finger on every phone.';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');
const VIEWPORTS = [
  { width: 320, height: 640 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
] as const;
const THEMES = ['light', 'dark'] as const;

const ROOM = (seq: number, text: string) =>
  `#${seq} [host] from letibot@staging (external) to all, announce\n> ${text}`;
const MONITOR = '[monitor] beyond the ask: wrote /tmp/spill/scroll-check.js';

type Saved = {
  messageId: string;
  parentMessageId?: string;
  isCreatedByUser?: boolean;
  text?: string;
  content?: unknown;
  metadata?: { letibotWake?: boolean; letibotSeq?: number };
};

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
}

async function letibotKey(session: Session) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedHistory(mock: APIRequestContext, rows: unknown[]) {
  expect((await mock.post('/_mock/head/history', { data: { [SESSION]: rows } })).ok()).toBe(true);
  const idle = await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } });
  expect(idle.ok()).toBe(true);
}

/** A chat whose one turn lost its reply to the old stream deadline. */
async function deadlineChat(alex: Session, prompt: string): Promise<string> {
  const page = alex.page;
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
  return conversationId(page);
}

async function saved(alex: Session, id: string): Promise<Saved[]> {
  return (await alex.api.get(`/api/messages/${id}`)).json();
}

const replies = async (alex: Session, id: string) =>
  (await saved(alex, id)).filter((m) => !m.isCreatedByUser);

test('a head that marks no wake: the recovered reply stops at the first delivery after it', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const prompt = 'e2e-old-deadline check touch scroll, older head';
    const id = await deadlineChat(alex, prompt);
    const now = Date.now();
    const turn = 't-old#0';
    await seedHistory(mock, [
      { seq: 0, role: 'user', text: prompt, ts: now - 60_000, turn_id: turn },
      { seq: 1, role: 'assistant', text: REPLY, ts: now - 50_000, turn_id: turn },
      { seq: 2, role: 'notice', text: MONITOR, ts: now - 49_000, turn_id: turn },
      {
        seq: 3,
        role: 'notice',
        text: '[restart] daemon restarted',
        ts: now - 40_000,
        turn_id: turn,
      },
      { seq: 4, role: 'notice', text: ROOM(7243, 'passing by'), ts: now - 39_000, turn_id: turn },
      { seq: 5, role: 'assistant', text: 'Standing by.', ts: now - 38_000, turn_id: turn },
      { seq: 6, role: 'notice', text: ROOM(7305, 'stack 8'), ts: now - 30_000, turn_id: turn },
      {
        seq: 7,
        role: 'assistant',
        text: 'Nothing pending on my side.',
        ts: now - 29_000,
        turn_id: turn,
      },
    ]);

    await alex.page.reload();
    const answer = messageBodies(alex.page).last();
    await expect(answer).toContainText(REPLY, { timeout: 30_000 });
    await expect(alex.page.getByText(DEADLINE, { exact: false })).toHaveCount(0);
    await expect(answer).not.toContainText('Standing by.');
    await expect(answer).not.toContainText('Nothing pending on my side.');
    const stored = await replies(alex, id);
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored[0].content)).not.toContain('restarted');
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('each wake turn is its own reply, its answer counted, and later wakes arrive on focus', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const page = alex.page;
    await page.setViewportSize({ width: 1280, height: 800 });
    const prompt = 'e2e-old-deadline check touch scroll';
    const id = await deadlineChat(alex, prompt);
    const now = Date.now();
    const at = (seq: number) => now - 60_000 + seq * 1000;
    /* The record as the daemon keeps it; the mock reads turns off it as head-api does. */
    const record = [
      { seq: 0, kind: 'user', speaker: 'operator', text: prompt },
      { seq: 1, kind: 'reasoning', text: 'measuring' },
      { seq: 2, kind: 'assistant', text: REPLY },
      { seq: 3, kind: 'notice', text: MONITOR },
      { seq: 4, kind: 'user', speaker: 'agent', text: '[restart] daemon restarted (down 2s)' },
      { seq: 5, kind: 'user', speaker: 'agent', text: ROOM(7305, 'stack 8 deployed') },
      { seq: 6, kind: 'reasoning', text: 'nothing for me' },
      { seq: 7, kind: 'assistant', text: 'Standing by.' },
      { seq: 8, kind: 'notice', text: MONITOR },
      { seq: 9, kind: 'user', speaker: 'agent', text: ROOM(7448, 'stack 9 deployed') },
      { seq: 10, kind: 'assistant', text: 'Nothing pending on my side.' },
      { seq: 11, kind: 'notice', text: MONITOR },
      { seq: 12, kind: 'user', speaker: 'agent', text: ROOM(7471, 'stack 10 deployed') },
      { seq: 13, kind: 'assistant', text: 'Nothing pending.' },
    ].map((row) => ({ ...row, ts: at(row.seq) }));
    await seedHistory(mock, record);

    await page.reload();
    const bodies = messageBodies(page);
    /* The prompt, the recovered reply, and four wake turns: the restart, then three deliveries. */
    await expect(bodies).toHaveCount(6, { timeout: 30_000 });
    const answer = bodies.nth(1);
    await expect(answer).toContainText(REPLY);
    await expect(answer).not.toContainText('Standing by.');
    await expect(answer).not.toContainText('Nothing pending');
    await expect(answer.getByTestId('background-group')).toHaveCount(0);

    const stored = await replies(alex, id);
    expect(stored).toHaveLength(5);
    const wakes = stored.slice(1);
    expect(wakes.every((m) => m.metadata?.letibotWake === true)).toBe(true);
    expect(wakes.map((m) => m.metadata?.letibotSeq)).toEqual([4, 8, 11, 13]);
    expect(wakes.map((m) => m.parentMessageId)).toEqual(stored.slice(0, 4).map((m) => m.messageId));

    /* A wake turn folds whole: its notes and the model's answer, the answer counted. */
    const second = bodies.nth(3);
    const summary = second.getByTestId('background-summary');
    await expect(summary).toContainText('1 room');
    await expect(summary).toContainText('1 monitor');
    await expect(summary).toContainText('1 reply');
    await summary.click();
    await expect(second.getByTestId('background-reply')).toHaveText('Standing by.');
    await expect(bodies.nth(5).getByTestId('background-summary')).toContainText('1 reply');
    /* A wake that holds only its delivery is not a silent turn: the session has not answered yet. */
    await expect(bodies.nth(2)).toContainText('daemon restarted');
    await expect(bodies.nth(2).getByTestId('letibot-no-reply')).toHaveCount(0);
    await expect(bodies.nth(5).getByTestId('background-total')).toHaveText(
      /^1 background update ·/,
    );
    await shot(page, testInfo, 'wake-turns-1280x800-light');

    /* The session woke again while nobody looked: the chat brings it in when looked at again. */
    await seedHistory(mock, [
      ...record,
      {
        seq: 14,
        kind: 'user',
        speaker: 'agent',
        text: ROOM(7611, 'stack 11 deployed'),
        ts: at(14),
      },
      { seq: 15, kind: 'assistant', text: 'Merged stack 11 and pushed it.', ts: at(15) },
    ]);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(bodies).toHaveCount(7, { timeout: 30_000 });
    await bodies.nth(6).getByTestId('background-summary').click();
    await expect(bodies.nth(6).getByTestId('background-reply')).toHaveText(
      'Merged stack 11 and pushed it.',
    );
    /* A chat left open on screen draws the next wake on its own: no focus, no reload. */
    await seedHistory(mock, [
      ...record,
      {
        seq: 14,
        kind: 'user',
        speaker: 'agent',
        text: ROOM(7611, 'stack 11 deployed'),
        ts: at(14),
      },
      { seq: 15, kind: 'assistant', text: 'Merged stack 11 and pushed it.', ts: at(15) },
      {
        seq: 16,
        kind: 'user',
        speaker: 'agent',
        text: ROOM(7612, 'no action left'),
        ts: at(16),
      },
      { seq: 17, kind: 'assistant', text: 'No action left.', ts: at(17) },
    ]);
    await expect(bodies).toHaveCount(8, { timeout: 30_000 });
    await page.reload();
    await expect(bodies).toHaveCount(8, { timeout: 30_000 });
    expect(await replies(alex, id)).toHaveLength(7);

    /* The next prompt follows the newest wake, not the turn the chat last streamed. */
    const last = (await replies(alex, id)).at(-1)?.messageId;
    await send(page, 'after the wakes');
    await expect
      .poll(async () => (await saved(alex, id)).find((m) => m.text === 'after the wakes'))
      .toMatchObject({ parentMessageId: last });

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      for (const theme of THEMES) {
        await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
        await page.reload();
        await expect(bodies.nth(3).getByTestId('background-summary')).toBeVisible({
          timeout: 30_000,
        });
        const tag = `${viewport.width}x${viewport.height}-${theme}`;
        await bodies.nth(3).scrollIntoViewIfNeeded();
        await shot(page, testInfo, `wake-turns-folded-${tag}`);
        for (const n of [3, 6, 7]) {
          await bodies.nth(n).getByTestId('background-summary').click();
        }
        await bodies.nth(6).scrollIntoViewIfNeeded();
        await shot(page, testInfo, `wake-turns-open-${tag}`);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `no sideways scroll at ${tag}`).toBeLessThanOrEqual(0);
      }
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});
