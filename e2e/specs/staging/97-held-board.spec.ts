import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { apiAs, MOCK_URL, PASSWORD, send, USERS } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * US-42 and US-90: a session another process holds says where and offers no wake, and a board
 * row's question is answered, and the operator's own row moved, from the seat view. A row is
 * answered only by its own buttons or its own reply box: words typed in the seat's DM composer or
 * the chat composer never reach the answer route. Kid's account, so its keys stay out of the other
 * specs' sidebars.
 */
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

const SEAT = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';
const QUESTION = 'Which database should the migration target?';
const SECOND = 'Keep the old table for a week?';
const HEAD_FOLDER = '/home/kid/projects/garden';

const SESSIONS = [
  {
    id: 's-held-live',
    title: 'Garden planner',
    model_id: 'garden@staging',
    llm: 'glm',
    workspace: HEAD_FOLDER,
    host: 'box1',
    state: 'idle',
    live: true,
    last_activity_ms: 1734567890000,
  },
  {
    id: 's-held-other',
    title: 'Release notes for the spring update with a long title',
    model_id: 'notes@staging',
    llm: 'glm',
    workspace: '/home/kid/projects/notes',
    host: 'box2',
    state: 'stopped',
    live: false,
    held: { box: 'box2', head: HEAD_FOLDER, pid: 4242 },
    last_activity_ms: 1734567830000,
  },
  {
    id: 's-held-asleep',
    title: 'Trip notes',
    model_id: 'trip@staging',
    llm: 'glm',
    workspace: '/home/kid/projects/trip',
    host: 'box2',
    state: 'stopped',
    live: false,
    last_activity_ms: 1734567770000,
  },
];

type Need = { kind: string; question?: string; options?: string[]; content?: string };

function row(content: string, status: string, by: string, needs: Need[] = []) {
  return { content, status, by, when: null, needs };
}

const BOARD = [
  row('choose the database', 'pending', 'model', [
    { kind: 'operator', question: QUESTION, options: ['postgres', 'sqlite'] },
  ]),
  row('drop the old table', 'in_progress', 'model', [
    { kind: 'operator', question: SECOND, options: [] },
    { kind: 'row', content: 'back up the table' },
  ]),
  row('write the release doc', 'pending', 'operator'),
];

const SEATS = {
  seats: [
    {
      id: SEAT,
      name: 'cc@box2',
      kind: 'cc-seat',
      box: 'box2',
      live: true,
      who: 'cc@box2 · migrating the store',
    },
  ],
  boards: { [SEAT]: BOARD },
  messages: { [SEAT]: [] },
};

async function loggedIn(browser: Browser, width: number, height: number, theme: Theme) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript((chosen) => localStorage.setItem('color-theme', chosen), theme);
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/Email/i).fill(USERS.kid.email);
  await page.getByLabel(/Password/i).fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

async function mock(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: MOCK_URL });
}

async function seed() {
  const head = await mock();
  const sessions = await head.post('/_mock/head/sessions', { data: { sessions: SESSIONS } });
  expect(sessions.ok(), `seed sessions: ${sessions.status()}`).toBeTruthy();
  const seats = await head.post('/_mock/head/seats', { data: SEATS });
  expect(seats.ok(), `seed seats: ${seats.status()}`).toBeTruthy();
  await head.dispose();
}

type HeadState = {
  wakeups: { id: string }[];
  seat_answers: { content: string; question: string; reply: string }[];
  seat_moves: { content: string; status: string }[];
};

async function headState(): Promise<HeadState> {
  const head = await mock();
  const state = (await (await head.get('/_mock/head/state')).json()) as HeadState;
  await head.dispose();
  return state;
}

/** The board moves under an open page without telling it, as a stream that lags would. */
async function boardBehindTheBack(rows: ReturnType<typeof row>[]) {
  const head = await mock();
  const set = await head.post('/_mock/head/seat-board', {
    data: { seat: SEAT, rows, fan: false },
  });
  expect(set.ok(), `board: ${set.status()}`).toBeTruthy();
  await head.dispose();
}

async function openNavPanel(page: Page, testId: string, menuWord: RegExp) {
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  const rail = page.getByTestId(testId).filter({ visible: true });
  if (
    await rail
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await rail.first().click();
    return;
  }
  await page.getByTestId('header-open-sidebar-button').filter({ visible: true }).first().click();
  await page.getByTestId('panel-switcher-button').filter({ visible: true }).first().click();
  const item = page.locator('[role^="menuitem"]', { hasText: menuWord });
  await item.click();
  /* The menu fades out; a shot taken before it leaves carries it over the panel. */
  await expect(page.locator('[role="menu"]').filter({ hasText: menuWord })).toBeHidden();
}

async function openSessions(page: Page) {
  await openNavPanel(page, 'nav-panel-letibot-sessions', /sessions/i);
  await expect(heldRow(page)).toBeVisible({ timeout: 15_000 });
}

const heldRow = (page: Page) =>
  page.locator('[data-testid="letibot-session-row"][data-session-id="s-held-other"]');

async function openSeat(page: Page) {
  await openNavPanel(page, 'nav-panel-letibot-boards', /Boards/);
  const panel = page.getByTestId('letibot-boards-panel');
  await expect(panel).toBeVisible();
  await panel.locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT}"]`).click();
  await expect(panel.getByTestId('letibot-seat-composer')).toBeVisible();
  await expect(panel.getByTestId('letibot-seat-question').first()).toBeVisible({
    timeout: 15_000,
  });
}

const board = (page: Page) => page.getByTestId('letibot-seat-board');
const questionCard = (page: Page, words: string) =>
  board(page).locator(`[data-testid="letibot-seat-question"][data-question="${words}"]`);
const todoRow = (page: Page, words: string) =>
  board(page).locator('[data-testid="letibot-seat-todo-row"]', { hasText: words });

type Row = {
  id: string;
  arrange: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
};

const ROWS: Row[] = [
  {
    id: 'sessions-held',
    arrange: openSessions,
    surface: (p) => p.getByTestId('letibot-sessions-panel'),
  },
  { id: 'board-answer', arrange: openSeat, surface: board },
];

test.beforeAll(async () => {
  const { api } = await apiAs('kid');
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await api.dispose();
});

test.beforeEach(async () => {
  await seed();
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    for (const reflowRow of ROWS) {
      for (const theme of THEMES) {
        test(`${reflowRow.id} ${theme}`, async ({ browser }, testInfo) => {
          const { ctx, page } = await loggedIn(browser, width, height, theme);
          try {
            await reflowRow.arrange(page);
            await expect(reflowRow.surface(page).first()).toBeVisible();
            await page.waitForLoadState('load');
            await shoot(page, reflowRow.id, reflowRow.id, testInfo);
            await checkReflow(page, { feature: reflowRow.id, surface: reflowRow.surface(page) });
          } finally {
            await ctx.close();
          }
        });
      }
    }
  });
}

test.describe('held rows and board answers', () => {
  test('US-42: a held session says where it is held, names its head, and wakes nothing', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSessions(page);
      const held = heldRow(page);
      await expect(held).toHaveAttribute('data-held', 'true');
      await expect(held.getByTestId('letibot-session-held')).toHaveText('Held on box2');
      await expect(held.getByTestId('letibot-session-held')).toHaveAttribute(
        'title',
        `Held by the head in ${HEAD_FOLDER} (pid 4242)`,
      );
      await expect(held.getByTestId('letibot-session-wake')).toHaveCount(0);
      await expect(held.getByRole('button')).toHaveCount(0);
      await held.getByTestId('letibot-session-held').click();
      await page.waitForTimeout(500);
      await expect(held.getByTestId('letibot-session-error')).toHaveCount(0);
      expect((await headState()).wakeups).toEqual([]);

      const asleep = page.locator('[data-session-id="s-held-asleep"]');
      await expect(asleep).toHaveAttribute('data-held', 'false');
      await expect(asleep.getByTestId('letibot-session-detail')).toContainText('Asleep');
      await expect(asleep.getByTestId('letibot-session-wake')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('US-90: an option answers its row; typed text elsewhere never does', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      /* The chat composer: the option's own word is a prompt to the chat, never an answer. */
      await page.goto('/c/new');
      await send(page, 'sqlite');
      await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
      await openSeat(page);
      const panel = page.getByTestId('letibot-boards-panel');

      /* The seat's DM composer: the same word, said as a line, answers nothing either. */
      await panel.getByTestId('letibot-seat-input').fill('sqlite');
      await panel.getByTestId('letibot-seat-send').click();
      await expect(panel.getByTestId('letibot-seat-message')).toHaveCount(1);
      await page.waitForTimeout(1_000);
      expect((await headState()).seat_answers).toEqual([]);
      await expect(questionCard(page, QUESTION)).toBeVisible();

      await questionCard(page, QUESTION)
        .getByTestId('letibot-seat-question-option')
        .filter({ hasText: 'sqlite' })
        .click();
      await expect(questionCard(page, QUESTION)).toHaveCount(0);
      await expect(
        todoRow(page, 'choose the database').getByTestId('letibot-seat-todo-answered'),
      ).toHaveText('Answered: the operator chose "sqlite"');
      expect((await headState()).seat_answers).toEqual([
        {
          seat: SEAT,
          content: 'choose the database',
          question: QUESTION,
          reply: 'the operator chose "sqlite"',
        },
      ]);
    } finally {
      await ctx.close();
    }
  });

  test('US-90: the row reply box answers with words, and a stale question says why', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSeat(page);
      const second = questionCard(page, SECOND);
      await expect(second.getByTestId('letibot-seat-question-option')).toHaveCount(0);
      await second.getByTestId('letibot-seat-question-input').fill('yes, one week');
      await second.getByTestId('letibot-seat-question-input').press('Enter');
      await expect(second).toHaveCount(0);
      await expect(
        todoRow(page, 'drop the old table').getByTestId('letibot-seat-todo-answered'),
      ).toHaveText('Answered: the operator wrote: "yes, one week"');

      /* The model took its question back; the page has not heard yet. */
      await boardBehindTheBack([
        row('choose the database', 'pending', 'model'),
        row('write the release doc', 'pending', 'operator'),
      ]);
      await questionCard(page, QUESTION)
        .getByTestId('letibot-seat-question-option')
        .first()
        .click();
      const error = questionCard(page, QUESTION).getByTestId('letibot-seat-question-error');
      await expect(error).toHaveAttribute('data-code', 'no_question');
      await expect(error).toContainText('is not waiting on that question any more');
      const answers = (await headState()).seat_answers;
      expect(answers.map((a) => a.question)).toEqual([SECOND]);
    } finally {
      await ctx.close();
    }
  });

  test("US-90: the operator's row is marked done by its tick, and a missing row says why", async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSeat(page);
      await expect(
        todoRow(page, 'choose the database').getByTestId('letibot-seat-todo-check'),
      ).toHaveCount(0);
      const tick = todoRow(page, 'write the release doc').getByTestId('letibot-seat-todo-check');
      await expect(tick).toHaveAttribute('aria-label', 'Mark done: write the release doc');
      await tick.click();
      await expect(todoRow(page, 'write the release doc')).toHaveCount(0);
      expect((await headState()).seat_moves).toEqual([
        { seat: SEAT, content: 'write the release doc', status: 'completed' },
      ]);

      await page.locator('[data-testid="letibot-board-filter"][data-filter="done"]').click();
      const reopen = todoRow(page, 'write the release doc').getByTestId('letibot-seat-todo-check');
      await expect(reopen).toHaveAttribute('aria-checked', 'true');

      await boardBehindTheBack([row('choose the database', 'pending', 'model')]);
      await reopen.click();
      const error = todoRow(page, 'write the release doc').getByTestId(
        'letibot-seat-todo-move-error',
      );
      await expect(error).toHaveAttribute('data-code', 'no_row');
      await expect(error).toContainText('the board holds no row with those exact words');
    } finally {
      await ctx.close();
    }
  });
});
