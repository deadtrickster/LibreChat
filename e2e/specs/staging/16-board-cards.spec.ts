import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  openChat,
  send,
  waitForAnswer,
  unfoldDock,
} from './helpers';

/**
 * A board question is relayed onto a session: it waits in the card dock beside the session's own
 * cards, never in a message, and is answered only by an act on that card.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own session model, so no other spec's open cards raise the island over this chat. */
const SESSION = 'boardcards@staging';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

/** A card as the mock's control route seeds it: the board question first, the session's own next. */
const BOARD = {
  req_id: 'seat-ask:board-1',
  kind: 'question',
  // head-api's own title may carry the raw seat id; the dock must never show it.
  title: 'Board question from box1/cc-1b2c3d4e-0000-4000-8000-000000000001',
  body: 'Pin board questions too?',
  choices: ['pin them', 'stream them'],
  owner: 'board',
  seat: 'sam@box1',
  board_row: 'Ship the card dock',
  free_reply: true,
};
const OWN = {
  req_id: 'q-own-1',
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database should the e2e migration target?',
  choices: ['postgres', 'sqlite'],
  owner: 'session',
  free_reply: true,
};
const MARKER = 'On the board · Ship the card dock';
const TITLE = 'Board question from sam@box1';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

type MockState = {
  cards: Record<string, { req_id: string }[]>;
  answers: { model: string; req_id: string; choice: number | null; text: string | null }[];
};

async function mockState(mock: APIRequestContext): Promise<MockState> {
  return (await mock.get('/_mock/head/state')).json();
}

/** The mock's answers without its bookkeeping timestamp. */
async function answersOf(mock: APIRequestContext) {
  const state: MockState & { answers: { t?: number }[] } = await mockState(mock);
  return state.answers.map(({ model, req_id, choice, text }) => ({ model, req_id, choice, text }));
}

/**
 * Head-api completions the mock logged since `since` (epoch seconds). Its log keeps the last 200
 * lines only, so in the full suite a plain count falls as other traffic pushes old lines out.
 */
async function headCompletionsSince(mock: APIRequestContext, since: number): Promise<number> {
  const log: { method: string; path: string; t: number }[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) => row.t >= since && row.method === 'POST' && row.path === '/head/v1/chat/completions',
  ).length;
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: {
      name: 'letibot',
      value: JSON.stringify({ apiKey: 'e2e-token' }),
      expiresAt: null,
    },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** A screenshot in the test's own output dir, and beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, path.basename(file)));
  }
}

test('a board question waits in the dock, not in a message, and is answered by its own card', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'board cards e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(alex, id, 'One question before I go on');

  await mock.post('/_mock/head/cards', { data: { [SESSION]: [BOARD, OWN] } });
  await openChat(alex, id, true);

  // The reply is headed by its session, not by the endpoint's display label.
  await expect(page.getByRole('heading', { name: SESSION })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'letibot' })).toHaveCount(0);

  // (a) The dock lists both cards; the board question lives only in the dock, not in a message.
  const dock = page.getByTestId('card-dock');
  await unfoldDock(page);
  await expect(page.getByTestId('card-count')).toHaveText('1 of 2');
  await expect(dock).toHaveAttribute('data-req-id', BOARD.req_id);
  const marker = page.getByTestId('card-board');
  await expect(marker).toHaveText(MARKER);
  await expect(marker).toHaveAttribute('title', MARKER);
  const title = page.getByTestId('card-title');
  await expect(title).toHaveText(TITLE);
  await expect(title).not.toHaveText(/\/cc-/);
  await expect(dock).not.toContainText('cc-1b2c3d4e');
  const bodies = messageBodies(page);
  await expect(bodies.filter({ hasText: BOARD.body })).toHaveCount(0);
  const cardLines = bodies.getByTestId('card');
  await expect(cardLines).toHaveCount(1); // only the opener's own question, from the mock's fence
  await expect(cardLines.getByTestId('card-text')).toHaveText(OWN.body);
  await expect(cardLines.filter({ hasText: BOARD.body })).toHaveCount(0);

  // Both states of the dock, at both viewports, in both themes.
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await page.setViewportSize(viewport);
      /* Init scripts run in the order added, so the last one sets the theme this load reads. */
      await page
        .context()
        .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await openChat(alex, id, true);
      await unfoldDock(page);
      await expect(dock).toBeVisible();
      await expect(dock).toHaveAttribute('data-req-id', BOARD.req_id);
      await shot(page, testInfo, `dock-board-card-${viewport.width}x${viewport.height}-${theme}`);
      await page.getByTestId('card-next').click();
      await expect(dock).toHaveAttribute('data-req-id', OWN.req_id);
      await expect(page.getByTestId('card-board')).toHaveCount(0);
      /* A session question is headed by the question itself; only a board card keeps a title. */
      await expect(page.getByTestId('card-title')).toHaveText(OWN.body);
      await expect(dock).toContainText(OWN.body);
      await shot(page, testInfo, `dock-own-card-${viewport.width}x${viewport.height}-${theme}`);
    }
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await openChat(alex, id, true);
  await unfoldDock(page);
  await expect(dock).toHaveAttribute('data-req-id', BOARD.req_id);

  // (b) A typed message while cards wait is a prompt: a new completion, no answer recorded.
  const answersBefore = await answersOf(mock);
  expect(answersBefore).toEqual([]);
  const sentAt = Date.now() / 1000 - 1;
  await send(page, 'hello while the cards wait');
  await expect
    .poll(() => headCompletionsSince(mock, sentAt), {
      message: 'the typed text reached head-api as a prompt',
    })
    .toBe(1);
  expect(await answersOf(mock)).toEqual(answersBefore);
  await expect(dock).toBeVisible();

  // (c) The board card is answered by its own first option, with its req_id, and leaves the dock.
  await page.getByTestId('card-choice-1').click();
  await expect
    .poll(async () => answersOf(mock), { message: 'the board answer reached head-api' })
    .toEqual([...answersBefore, { model: SESSION, req_id: BOARD.req_id, choice: 1, text: null }]);
  await expect(dock).not.toHaveAttribute('data-req-id', BOARD.req_id);
  await expect(page.getByTestId('card-board')).toHaveCount(0);
  expect((await mockState(mock)).cards[SESSION].map((entry) => entry.req_id)).not.toContain(
    BOARD.req_id,
  );

  await expectAlive(alex);
  await close(alex);
});
