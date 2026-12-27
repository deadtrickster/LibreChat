import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import {
  answerOnScreen,
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  openChat,
  send,
  unfoldDock,
} from './helpers';

const SESSION = 'e2e-session@staging';
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';

test('letibot endpoint: session model listed, card and tool rows render natively', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');

  // The endpoint takes a per-account token (apiKey: user_provided).
  const key = await alex.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  const models = await (await alex.api.get('/api/models?endpoint=letibot')).json();
  expect(models.letibot, 'models for letibot').toContain(SESSION);
  // head-api lists Claude Code models after the sessions, with no session_id: not sessions.
  expect(models.letibot, 'no Claude Code row is a session').not.toContain('claude');
  expect(models.letibot).not.toContain('claude/opus5.5');

  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  /* On a letibot chat the selector picks the session and says so: "Session", not "Select a model",
     after the value it shows. The role query is not used: "Session" also names the sidebar's
     "letibot sessions" button. */
  const selector = page.getByTestId('model-selector-button');
  await expect(selector, 'the selector is the session picker').toHaveAttribute(
    'aria-label',
    /(^|, )Session$/,
  );
  await expect(selector, 'it shows the session it runs').toContainText(/letibot|e2e-session/);

  await send(page, 'hello session e2e-letibot');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await expect(page.getByText(/is not available for/)).toHaveCount(0);
  await answerOnScreen(alex, id, 'One question before I go on');

  // The message's card is one line: its question and an open chip, no options, no box. It is a
  // button that opens the dock at that card; the dock is where the card is answered.
  const card = page.getByTestId('card').last();
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-card-kind', 'question');
  await expect(card).toHaveAttribute('data-settled', 'false');
  await expect(card.getByTestId('card-text')).toHaveText(
    'Which database should the e2e migration target?',
  );
  await expect(card.getByTestId('card-options')).toHaveCount(0);
  // Scoped to the message bodies: an element outside the transcript repeats the message's raw text.
  await expect(messageBodies(page).filter({ hasText: 'the schema depends on it' })).toHaveCount(0);
  await expect(card.getByTestId('card-state')).toHaveAttribute('data-state', 'open');
  await expect(card.getByTestId('card-state')).toHaveText('open');
  await expect(card).toHaveRole('button');
  await expect(page.getByTestId('tool-call').first()).toBeVisible();
  // The turn ended the way a native turn does, and draws no status line of its own.
  await expect(page.getByTestId('stop-generation-button')).toHaveCount(0);
  await expect(page.getByTestId('letibot-status')).toHaveCount(0);
  // The JSON contract and the readable fallback are not shown as text.
  await expect(messageBodies(page).filter({ hasText: '"kind":"question"' })).toHaveCount(0);
  await expect(messageBodies(page).filter({ hasText: 'Reply with an option number' })).toHaveCount(
    0,
  );

  // The open card the session raised waits in the dock, and the dock answers it by req_id.
  const dock = page.getByTestId('card-dock');
  await expect(dock).toBeVisible();
  // One card: no counter and no arrows.
  await expect(page.getByTestId('card-count')).toHaveCount(0);
  await page.getByTestId('card-choice-1').click();
  await expect
    .poll(async () => (await (await mock.get('/_mock/head/state')).json()).answers, {
      message: 'the dock answered the card head-api opened',
    })
    .toEqual([
      expect.objectContaining({ model: SESSION, req_id: 'req-e2e-1', choice: 1, text: null }),
    ]);
  await expect(dock).toHaveCount(0);

  // The line the answer settled: answered with the choice, and no longer a button. The read hands
  // over the card part the answer settled and no fence, so it survives a reload.
  await expect(card).toHaveAttribute('data-settled', 'true');
  await expect(card.getByTestId('card-state')).toHaveAttribute('data-state', 'answered');
  await expect(card.getByTestId('card-state')).toHaveText('answered: postgres');
  await expect(card).not.toHaveRole('button');
  const savedRes = await alex.api.get(`/api/messages/${id}`);
  const savedText = await savedRes.text();
  expect(savedText, 'the read carries no fence').not.toContain('```letibot-');
  const saved: { content?: { type?: string; card?: { decision?: unknown } }[] }[] =
    JSON.parse(savedText);
  const cards = saved.flatMap((m) => (m.content ?? []).filter((part) => part.type === 'card'));
  expect(cards).toHaveLength(1);
  expect(cards[0].card?.decision).toMatchObject({
    status: 'answered',
    note: 'answered in this chat',
    answer: 'postgres',
  });

  // A second question is one open line again; the dock is back, and clicking the line opens the
  // dock at that card even from its hidden pill.
  await send(page, 'one more before going on');
  // A saved turn keeps its text in its parts and none in `text`.
  await expect
    .poll(
      async () => {
        const list: { isCreatedByUser?: boolean; unfinished?: boolean; content?: unknown }[] =
          await (await alex.api.get(`/api/messages/${id}`)).json();
        return list.filter(
          (m) =>
            !m.isCreatedByUser &&
            !m.unfinished &&
            JSON.stringify(m.content ?? '').includes('One question before I go on'),
        ).length;
      },
      { timeout: 60_000, message: 'the second answer saved' },
    )
    .toBe(2);
  await openChat(alex, id);
  const lines = page.getByTestId('card');
  await expect(lines).toHaveCount(2);
  await expect(lines.last()).toHaveAttribute('data-settled', 'false');
  await expect(lines.last().getByTestId('card-state')).toHaveAttribute('data-state', 'open');
  // Opened from the list rather than right after a send, the card arrives folded.
  await unfoldDock(page);
  await page.getByTestId('card-hide').click();
  await expect(page.getByTestId('card-pill')).toBeVisible();
  await lines.last().click();
  await expect(dock).toBeVisible();
  await expect(dock).toHaveAttribute('data-req-id', 'req-e2e-1');
  await expect(page.getByTestId('card-pill')).toHaveCount(0);
  // At the suite's viewport the dock the click opened covers the newest line (the composer's
  // clearance does not grow with the dock). The shot is taken on a taller one, with the answered
  // line and the open one above the dock.
  await page.setViewportSize({ width: 1400, height: 1100 });
  await expect
    .poll(async () => {
      const line = await lines.last().boundingBox();
      const opened = await dock.boundingBox();
      return !!line && !!opened && line.y + line.height <= opened.y;
    })
    .toBe(true);
  const shots = process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '';
  if (shots) {
    fs.mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, 'card-lines-open-answered.png') });
  }

  await expectAlive(alex);
  await close(alex);
});
