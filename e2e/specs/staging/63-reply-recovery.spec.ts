import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  pinnedNotice,
  send,
} from './helpers';
import type { Session } from './helpers';

/**
 * A reply lost to a stream deadline, and a notice with no time. head-api before R734 ended a turn
 * that outlived its stream with an error, though the session went on and finished it: the chat
 * kept the error. Opened again, the chat reads the turn back from the session's history and puts
 * the real reply in the error's place, and says so plainly when the history has none. A notice
 * whose `since_ms` is zero says no "since" at all, and one with an age says how long it has stood.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const PROMPT = 'e2e-old-deadline measure the header';
const DEADLINE = "no turn end before the stream's deadline";
const REPLY = 'The header is 52px tall on a phone and 56px on a tablet.';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');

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

type Saved = { isCreatedByUser?: boolean; error?: boolean; text?: string; content?: unknown };

test('an old deadline error is replaced on open with the reply the session kept', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const page = alex.page;
    await page.setViewportSize({ width: 884, height: 1104 });
    await page.context().addInitScript(() => localStorage.setItem('color-theme', 'dark'));

    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, PROMPT);
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(page);

    // The stored ending is the old error. The history has nothing yet, so the chat says so.
    const recovery = page.getByTestId('letibot-reply-recovery');
    await expect(page.getByText(DEADLINE, { exact: false })).toBeVisible({ timeout: 60_000 });
    await expect(recovery).toHaveAttribute('data-phase', 'missing', { timeout: 30_000 });
    await expect(recovery).toContainText('The session has no reply for this turn.');
    await expect(recovery.getByRole('button', { name: 'Load the reply' })).toBeVisible();
    await expect(messageBodies(page).last()).not.toContainText(REPLY);
    await shot(page, testInfo, 'reply-missing-884x1104-dark');

    // The session finished the turn: its history has the prompt and the reply.
    const now = Date.now();
    const rows = [
      { seq: 0, role: 'user', text: PROMPT, ts: now - 5_000, turn_id: 't-old#0' },
      {
        seq: 1,
        role: 'assistant',
        text: 'Measuring the header first.',
        ts: now - 4_000,
        turn_id: 't-old#0',
      },
      { seq: 2, role: 'assistant', text: REPLY, ts: now - 1_000, turn_id: 't-old#0' },
    ];
    const seeded = await mock.post('/_mock/head/history', { data: { [SESSION]: rows } });
    expect(seeded.ok()).toBeTruthy();
    /* Done with it: a session still on that turn is answered as running, and nothing is written. */
    const idle = await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } });
    expect(idle.ok()).toBeTruthy();

    // Opened again, the chat fetches the reply on its own and the error is gone.
    await page.reload();
    const answer = messageBodies(page).last();
    await expect(answer).toContainText(REPLY, { timeout: 30_000 });
    await expect(answer).toContainText('Measuring the header first.');
    await expect(page.getByText(DEADLINE, { exact: false })).toHaveCount(0);
    await expect(page.getByTestId('letibot-reply-recovery')).toHaveCount(0);
    await shot(page, testInfo, 'reply-recovered-884x1104-dark');

    // The reply is saved over the error, so it stays after the next open too.
    const saved: Saved[] = await (await alex.api.get(`/api/messages/${id}`)).json();
    const answers = saved.filter((m) => !m.isCreatedByUser);
    expect(answers).toHaveLength(1);
    expect(answers[0].error).not.toBe(true);
    expect(JSON.stringify([answers[0].text, answers[0].content])).toContain(REPLY);
    expect(JSON.stringify([answers[0].text, answers[0].content])).not.toContain(DEADLINE);

    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('a notice with no time says no since, and one with an age says how long', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const page = alex.page;
    await page.setViewportSize({ width: 884, height: 1104 });
    await page.context().addInitScript(() => localStorage.setItem('color-theme', 'dark'));
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, 'hello before the notice');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });

    const notice = (since_ms: number) => ({
      [SESSION]: {
        version: 1,
        level: 'error',
        code: 'endpoint_refused',
        text: 'deepseek41/deepseek-v4.1-flash refused the connection: nothing listens on its port, so the session waits for it to come back.',
        model: 'deepseek41/deepseek-v4.1-flash',
        since_ms,
      },
    });

    await mock.post('/_mock/head/notice', { data: notice(0) });
    await page.reload();
    const banner = pinnedNotice(page);
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner.getByTestId('notice-since')).toHaveCount(0);
    await expect(banner).not.toContainText('20811d');
    // Two lines before it is cut, so the provider's name and what it did both show on a tablet.
    const sentence = banner.getByTestId('notice-body').locator('span').first();
    const lines = await sentence.evaluate((node) => {
      const el = node as HTMLElement;
      return Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight));
    });
    expect(lines).toBe(2);
    await expect(sentence).toContainText('refused the connection');
    await shot(page, testInfo, 'notice-no-since-884x1104-dark');

    await mock.post('/_mock/head/notice', { data: notice(5 * 60_000) });
    await page.reload();
    await expect(pinnedNotice(page).getByTestId('notice-since')).toHaveText('since 5m', {
      timeout: 30_000,
    });
    await shot(page, testInfo, 'notice-since-5m-884x1104-dark');

    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});
