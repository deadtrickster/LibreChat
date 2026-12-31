import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page, TestInfo } from '@playwright/test';
import { apiAs, MOCK_URL, PASSWORD, USERS } from './helpers';

/**
 * An answered question card leaves the board with the answer, not with a reload. The rows a view
 * draws have to come from the read that is live for it: the finished-rows read is only enabled
 * inside the Done view, so it must not stay the source of the views around it.
 */
const SEAT = 'box1/cc-1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
const ROW = 'Router branch router-rebalance has no remote';
const DONE_ROW = 'Ship the router rebalance';
const TICK_ROW = 'Write the router release notes';
const QUESTION = 'Create a private GitHub repo for the router branches?';
const ANSWER = 'letibot already pushed';
const REPLY = `Answered: the operator wrote: "${ANSWER}"`;
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
];

function row(content: string, status: string, by: string, needs: unknown[] = []) {
  return { content, status, by, when: null, needs };
}

const SEED = {
  seats: [
    {
      id: SEAT,
      name: 'cc@box1',
      kind: 'cc-seat',
      box: 'box1',
      live: true,
      who: 'cc@box1 · rebalancing the router',
    },
  ],
  boards: {
    [SEAT]: [
      row(DONE_ROW, 'completed', 'model'),
      row(TICK_ROW, 'pending', 'operator'),
      row(ROW, 'pending', 'model', [
        { kind: 'operator', question: QUESTION, options: ['yes, private', 'no, keep local'] },
      ]),
    ],
  },
  messages: { [SEAT]: [] },
};

async function mock(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: MOCK_URL });
}

async function loggedIn(browser: Browser, width: number, height: number): Promise<Page> {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(() => localStorage.setItem('color-theme', 'light'));
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/Email/i).fill(USERS.kid.email);
  await page.getByLabel(/Password/i).fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  return page;
}

/** The answers the head has settled on this seat's board. */
async function seatAnswers(): Promise<{ content: string; question: string; reply: string }[]> {
  const head = await mock();
  const state = (await (await head.get('/_mock/head/state')).json()) as {
    seat_answers?: { content: string; question: string; reply: string }[];
  };
  await head.dispose();
  return state.seat_answers ?? [];
}

const board = (page: Page): Locator => page.getByTestId('letibot-seat-board-rows');
const filter = (page: Page, name: string): Locator =>
  page.locator(`[data-testid="letibot-board-filter"][data-filter="${name}"]`);
const rowAt = (page: Page, words: string): Locator =>
  board(page).locator(`[data-testid="letibot-seat-todo-row"][data-content="${words}"]`);
const card = (page: Page): Locator =>
  board(page).locator(`[data-testid="letibot-seat-question"][data-question="${QUESTION}"]`);

/** The answer, sent from the card's own reply box, as the operator sent it. */
async function answerTheCard(page: Page): Promise<void> {
  const before = (await seatAnswers()).filter((a) => a.content === ROW).length;
  await card(page).getByTestId('letibot-seat-question-input').fill(ANSWER);
  await card(page).getByTestId('letibot-seat-question-send').click();
  await expect
    .poll(async () => (await seatAnswers()).filter((a) => a.content === ROW).length, {
      message: 'the head settles the answer on the board',
    })
    .toBe(before + 1);
}

/** A picture of the board, beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

/* The two viewports answer on the same mock, and the mock keeps one board: a test that ran first
 * leaves its answer for the next. One at a time, and each starts from the seed. */
test.describe.configure({ mode: 'sequential' });

test.beforeAll(async () => {
  const { api } = await apiAs('kid');
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await api.dispose();
});

test.beforeEach(async () => {
  // The head writes the answer onto the seat's own row, so a test that answered leaves the next one
  // a board with no card on it.
  const head = await mock();
  const seeded = await head.post('/_mock/head/seats', { data: SEED });
  expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
  await head.dispose();
});

for (const viewport of VIEWPORTS) {
  test.describe(`the seat's board page at ${viewport.width}x${viewport.height}`, () => {
    test('an answered card goes with the answer, and a reload reads the same board', async ({
      browser,
    }, testInfo) => {
      const page = await loggedIn(browser, viewport.width, viewport.height);
      try {
        await page.goto(`/boards?seat=${encodeURIComponent(SEAT)}`);
        await expect(board(page)).toBeVisible();
        await expect(card(page)).toBeVisible();
        await expect(rowAt(page, ROW)).toHaveAttribute('data-for-you', 'true');
        const counts = page.getByTestId('letibot-board-counts');
        await expect(counts).toContainText('1 for you');

        /* The Done view reads the finished rows. Leaving it hands the rows back to the open read. */
        await filter(page, 'done').click();
        await expect(rowAt(page, DONE_ROW)).toBeVisible();
        await expect(filter(page, 'done')).toHaveText(/Done\s*1/);
        await filter(page, 'for_you').click();
        await expect(card(page)).toBeVisible();

        await answerTheCard(page);

        /* Without a reload: the card is off the board, the row is off the rows that wait on the
         * operator, and nothing says anything waits on them. */
        await expect(card(page)).toHaveCount(0);
        await expect(rowAt(page, ROW)).toHaveCount(0);
        await expect(counts).not.toContainText('for you');
        await expect(page.getByTestId('letibot-seat-board-empty')).toHaveText(
          'Nothing waits on you here.',
        );
        await shot(page, testInfo, `answered-card-gone-${viewport.width}x${viewport.height}`);

        /* The open view holds the row with its answer, still without a reload. */
        await filter(page, 'open').click();
        await expect(rowAt(page, ROW)).toBeVisible();
        await expect(rowAt(page, ROW)).toHaveAttribute('data-for-you', 'false');
        await expect(rowAt(page, ROW).getByTestId('letibot-seat-todo-answered')).toHaveText(REPLY);

        /* A row finished from here is finished in the finished-rows read too: entering Done again
         * reads the board as it is now, not as it was when Done was last open. */
        await rowAt(page, TICK_ROW).getByTestId('letibot-seat-todo-check').click();
        await expect(rowAt(page, TICK_ROW)).toHaveCount(0);
        await filter(page, 'done').click();
        await expect(rowAt(page, TICK_ROW)).toBeVisible();
        await expect(filter(page, 'done')).toHaveText(/Done\s*2/);

        /* And a reload reads the same board the store holds. */
        await page.reload();
        await expect(board(page)).toBeVisible();
        await expect(card(page)).toHaveCount(0);
        await expect(rowAt(page, ROW).getByTestId('letibot-seat-todo-answered')).toHaveText(REPLY);
      } catch (error) {
        // A run that fails leaves a picture of what stayed on the screen.
        await shot(page, testInfo, `answered-card-stayed-${viewport.width}x${viewport.height}`);
        throw error;
      } finally {
        await page.context().close();
      }
    });
  });
}
