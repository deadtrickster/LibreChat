import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  send,
  waitForAnswer,
} from './helpers';

/**
 * R734 long turns: a completion that outlives head-api's stream deadline ends on a `turn_continues`
 * notice and `finish_reason: stop`, never an error. The chat shows the notice line, calls the
 * `follow` route head-api named with the same session model and the same identity, and appends what
 * streams into the SAME assistant message - repeating while the turn keeps saying it goes on.
 *
 * The mock's `e2e-turn-continues-twice` prompt is a turn with two notices and three parts: the
 * browser must end up with one assistant message holding all three parts and both notices, and
 * nothing that reads as a provider failure.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');
const NOTICE_TEXT = 'the session is still working; the rest of this turn arrives in the chat';
const PROVIDER_ERROR = 'The model provider could not complete this request';

function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  return page.screenshot({ path: file }).then(() => {
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      return page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
    }
    return undefined;
  });
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>, apiKey = 'e2e-token') {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** The completions the mock saw on the head's chat route, and which carried the follow marker. */
async function headCompletions(mock: APIRequestContext, since: number) {
  const log: {
    t: number;
    method: string;
    path: string;
    body?: { model?: string; letibot?: { follow?: boolean } };
  }[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) =>
      row.t >= since &&
      row.method === 'POST' &&
      row.path.split('?')[0] === '/head/v1/chat/completions',
  );
}

function lastAnswer(page: Page): Locator {
  return messageBodies(page).last();
}

test('a long turn that continues twice stays one message, shows both notices, and never reads as a provider failure', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const startedAt = Date.now() / 1000 - 1;

    await alex.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(alex.page.getByTestId('text-input')).toBeVisible();
    await send(alex.page, 'e2e-turn-continues-twice start the long turn');
    await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(alex.page);
    await waitForAnswer(alex, id, 'part-three', 90_000);

    // One assistant message holds every part and both notices, in the order they arrived.
    const answer = lastAnswer(alex.page);
    await expect(answer).toContainText('part-one');
    await expect(answer).toContainText('part-two');
    await expect(answer).toContainText('part-three');
    const notices = answer.getByTestId('letibot-notice');
    await expect(notices).toHaveCount(2);
    for (const notice of await notices.all()) {
      await expect(notice).toHaveAttribute('data-level', 'info');
      await expect(notice).toHaveAttribute('data-kind', 'turn_continues');
      await expect(notice).toContainText(NOTICE_TEXT);
    }
    // The notice is a line, never its JSON fence, and the turn never drew a provider failure.
    await expect(answer).not.toContainText('"version"');
    await expect(alex.page.getByText(PROVIDER_ERROR)).toHaveCount(0);
    await expect(alex.page.getByTestId('stop-generation-button')).toHaveCount(0);
    await shot(alex.page, testInfo, 'long-turn-twice-1440x900-light');

    // The server re-attached with the follow route twice: same session model, same user's key.
    const completions = await headCompletions(mock, startedAt);
    const follows = completions.filter((row) => row.body?.letibot?.follow === true);
    expect(follows).toHaveLength(2);
    expect(completions).toHaveLength(3);
    for (const row of completions) {
      expect(row.body?.model).toBe(SESSION);
    }

    // One saved answer, no error row beside it.
    const saved: {
      isCreatedByUser?: boolean;
      text?: string;
      content?: unknown;
      error?: boolean;
    }[] = await (await alex.api.get(`/api/messages/${id}`)).json();
    const answers = saved.filter((m) => !m.isCreatedByUser);
    expect(answers).toHaveLength(1);
    expect(JSON.stringify([answers[0].text ?? '', answers[0].content ?? ''])).toContain(
      'part-three',
    );
    expect(answers[0].error).not.toBe(true);

    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('a turn that continues once shows its notice and the rest arrives in the same bubble', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const startedAt = Date.now() / 1000 - 1;

    await alex.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(alex.page.getByTestId('text-input')).toBeVisible();
    await send(alex.page, 'e2e-turn-continues start the long turn');
    await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(alex.page);
    await waitForAnswer(alex, id, 'after-the-deadline', 90_000);

    const answer = lastAnswer(alex.page);
    await expect(answer).toContainText('before-the-deadline');
    await expect(answer).toContainText('after-the-deadline');
    await expect(answer.getByTestId('letibot-notice')).toHaveCount(1);
    await expect(answer.getByTestId('letibot-notice')).toHaveAttribute('data-level', 'info');
    await expect(answer.getByTestId('letibot-notice')).toContainText(NOTICE_TEXT);
    await expect(alex.page.getByText(PROVIDER_ERROR)).toHaveCount(0);
    await shot(alex.page, testInfo, 'long-turn-once-1440x900-light');

    const completions = await headCompletions(mock, startedAt);
    expect(completions.filter((row) => row.body?.letibot?.follow === true)).toHaveLength(1);

    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});
