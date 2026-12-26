import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  send,
  unfoldDock,
  waitForAnswer,
} from './helpers';

const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'artifacts@staging';
/** The badge/island test gets a session of its own: the summary counts per session model. */
const ISLAND_SESSION = 'notes@staging';
const SHOTS = process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '';

/** A card in head-api's `/cards` shape, as the mock's control route takes it. */
const card = (req_id: string, title: string, body: string, choices: string[]) => ({
  req_id,
  title,
  body,
  choices,
  free_reply: true,
});

const threeCards = (model: string) => ({
  [model]: [
    // The first card reads as the one the opener's message holds, so that line can name it.
    card(
      'req-1',
      'The session asks a question',
      'Which database should the e2e migration target?',
      ['postgres', 'sqlite'],
    ),
    card('req-2', 'Second question from the session', 'Which port?', ['5432', '6432', '7432']),
    card('req-3', 'Third question from the session', 'Which host?', ['localhost']),
  ],
});
const THREE_CARDS = threeCards(SESSION);

type MockState = {
  cards: Record<string, { req_id: string }[]>;
  answers: { model: string; req_id: string; choice: number | null; text: string | null }[];
};

/** The mock's answers without its bookkeeping timestamp. */
async function answersOf(mock: APIRequestContext) {
  const state: MockState & { answers: { t?: number }[] } = await (
    await mock.get('/_mock/head/state')
  ).json();
  return state.answers.map(({ model, req_id, choice, text }) => ({
    model,
    req_id,
    choice,
    text,
  }));
}

async function openIds(mock: APIRequestContext): Promise<string[]> {
  return (await mockState(mock)).cards[SESSION].map((entry) => entry.req_id);
}

/**
 * A tab switch: React Query refetches on window focus through `visibilitychange` (a bubbling
 * event, as the browser fires it), so the page reads hidden and then visible again. This is the
 * refetch the notify push also triggers.
 */
async function refocus(page: Page) {
  await page.evaluate(() => {
    const set = (value: string) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    };
    set('hidden');
    set('visible');
  });
}

async function mockState(mock: APIRequestContext): Promise<MockState> {
  return (await mock.get('/_mock/head/state')).json();
}

/** Chat turns sent to head-api. A background call (a title, a summary) carries its priority
 *  header and is no turn: an earlier spec's title can land while this one counts. */
async function headCompletions(mock: APIRequestContext): Promise<number> {
  const log: {
    method: string;
    path: string;
    headers?: Record<string, string>;
  }[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) =>
      row.method === 'POST' &&
      row.path === '/head/v1/chat/completions' &&
      row.headers?.['x-llama-priority'] == null,
  ).length;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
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

/** A letibot chat on `model`, renamed so the badge and island show a readable title. */
async function letibotChat(
  session: Awaited<ReturnType<typeof open>>,
  model: string,
  title: string,
  opener: string,
): Promise<string> {
  await session.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(model)}`);
  await expect(session.page.getByTestId('text-input')).toBeVisible();
  await send(session.page, opener);
  await session.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(session.page);
  await waitForAnswer(session, id, 'One question before I go on');
  const renamed = await session.api.post('/api/convos/update', {
    data: { arg: { conversationId: id, title } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()} ${await renamed.text()}`).toBeTruthy();
  return id;
}

test('the dock lists the session cards, answers one by req_id and keeps the others', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await letibotChat(alex, SESSION, 'artifacts', 'artifacts dock e2e');
  await mock.post('/_mock/head/cards', { data: THREE_CARDS });
  await openChat(alex, id, true);

  const dock = page.getByTestId('card-dock');
  // Cards that do not answer the person's own send arrive folded to one line.
  await unfoldDock(page);
  await expect(page.getByTestId('card-count')).toHaveText('1 of 3');
  await shot(page, 'dock-1-of-3');

  // Arrows skip between cards; nothing is answered by looking.
  await page.getByTestId('card-next').click();
  await expect(page.getByTestId('card-count')).toHaveText('2 of 3');
  await expect(dock).toHaveAttribute('data-req-id', 'req-2');
  await shot(page, 'dock-2-of-3');

  // Hiding collapses the dock to a pill that re-opens it.
  await page.getByTestId('card-hide').click();
  await expect(page.getByTestId('card-dock')).toHaveCount(0);
  const pill = page.getByTestId('card-pill');
  await expect(pill).toHaveText('3 cards');
  await shot(page, 'dock-hidden-pill');
  await pill.click();
  await expect(dock).toBeVisible();
  await expect(page.getByTestId('card-count')).toHaveText('2 of 3');

  // A message's card is one line, no card: its question and an open chip. Clicking it opens the
  // dock at that card, even from the hidden pill.
  const line = page.getByTestId('card').last();
  await expect(line).toHaveAttribute('data-card-kind', 'question');
  await expect(line.getByTestId('card-text')).toHaveText(
    'Which database should the e2e migration target?',
  );
  await expect(line.getByTestId('card-options')).toHaveCount(0);
  await expect(line.getByTestId('card-state')).toHaveAttribute('data-state', 'open');
  await page.getByTestId('card-hide').click();
  await expect(page.getByTestId('card-pill')).toBeVisible();
  await line.click();
  await expect(dock).toBeVisible();
  await expect(dock).toHaveAttribute('data-req-id', 'req-1');
  await expect(page.getByTestId('card-pill')).toHaveCount(0);
  await shot(page, 'card-line-opens-dock');
  await page.getByTestId('card-next').click();
  await expect(page.getByTestId('card-count')).toHaveText('2 of 3');

  // A choice answers exactly the card on screen, through the card route. head-api's
  // `choice` is the card's own 1-based index, not the option's position in the list.
  const completionsBefore = await headCompletions(mock);
  await page.getByTestId('card-choice-3').click();
  await expect
    .poll(async () => answersOf(mock), { message: 'the answer reached head-api' })
    .toEqual([{ model: SESSION, req_id: 'req-2', choice: 3, text: null }]);
  await expect(dock).toHaveAttribute('data-req-id', 'req-3');
  await expect(page.getByTestId('card-count')).toHaveText('2 of 2');
  expect(await openIds(mock)).toEqual(['req-1', 'req-3']);
  expect(await headCompletions(mock)).toBe(completionsBefore);

  // A chat message while cards are open is a prompt: the session answers it, no card is answered.
  await send(page, '2');
  await waitForAnswer(alex, id, 'The session continues with sqlite');
  expect(await answersOf(mock)).toEqual([
    { model: SESSION, req_id: 'req-2', choice: 3, text: null },
  ]);
  expect(await openIds(mock)).toEqual(['req-1', 'req-3']);
  await expect(dock).toBeVisible();
  await expect(page.getByTestId('card-count')).toHaveText('2 of 2');

  await expectAlive(alex);
  await close(alex);
});

test('the badge, the tab title and the island follow cards waiting elsewhere', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const waitingId = await letibotChat(alex, ISLAND_SESSION, 'notes', 'notes badge e2e');
  await page.goto('/c/new?endpoint=Mock&model=mock-chat');
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'island e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const elsewhereId = conversationId(page);
  await waitForAnswer(alex, elsewhereId, 'Mock reply: island e2e');

  const titleCount = () =>
    page.evaluate(() => Number(/^\((\d+)\) /.exec(document.title)?.[1] ?? 0));
  await openChat(alex, waitingId);

  const islandCards = threeCards(ISLAND_SESSION);
  await mock.post('/_mock/head/cards', { data: islandCards });
  await refocus(page);

  const row = page.locator(`[data-conversation-id="${waitingId}"]`);
  await expect(row.getByTestId('card-badge')).toHaveText('3');
  await unfoldDock(page);
  await page.getByTestId('card-hide').click();
  await expect(page.getByTestId('card-pill')).toBeVisible();
  await shot(page, 'badge-tab-title');

  // Cards waiting in another chat raise the island, which re-opens that chat with its dock.
  await openChat(alex, elsewhereId);
  const island = page.getByTestId('card-island');
  await expect(island).toContainText('3 cards in notes');
  await expect(
    page.locator(`[data-conversation-id="${waitingId}"]`).getByTestId('card-badge'),
  ).toHaveText('3');
  await shot(page, 'island');
  await page.getByTestId('card-island-open').click();
  await page.waitForURL(new RegExp(`/c/${waitingId}`));
  await unfoldDock(page);
  await expect(page.getByTestId('card-count')).toHaveText('1 of 3');

  // Dismissed, the island stays away until another card arrives there.
  await openChat(alex, elsewhereId);
  await expect(island).toContainText('3 cards in notes');
  await page.getByTestId('card-island-dismiss').click();
  await expect(island).toHaveCount(0);
  const fourCards = {
    [ISLAND_SESSION]: [
      ...islandCards[ISLAND_SESSION],
      card('req-4', 'Fourth question from the session', 'Which region?', ['eu']),
    ],
  };
  await mock.post('/_mock/head/cards', { data: fourCards });
  await refocus(page);
  await expect(island).toContainText('4 cards in notes');
  await expect(
    page.locator(`[data-conversation-id="${waitingId}"]`).getByTestId('card-badge'),
  ).toHaveText('4');

  // The tab title prefixes the open-card total on top of the unseen chats. Both counts are
  // read within one refetch of each other so an unseen stamp cannot move the difference.
  await mock.post('/_mock/head/cards', { data: { [ISLAND_SESSION]: [] } });
  await refocus(page);
  await expect(island).toHaveCount(0);
  const withoutCards = await titleCount();
  await mock.post('/_mock/head/cards', { data: fourCards });
  await refocus(page);
  await expect
    .poll(titleCount, { message: 'the tab title prefixes the open cards' })
    .toBe(withoutCards + 4);

  await expectAlive(alex);
  await close(alex);
});
