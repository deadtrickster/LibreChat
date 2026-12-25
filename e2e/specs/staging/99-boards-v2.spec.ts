import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { apiAs, MOCK_URL, PASSWORD, USERS } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Boards v2: a board a person scans. Rows read questions first, then work in progress, then the
 * newest; views count their rows; waits are chips that lead somewhere; a model's stale rows are
 * set aside from here; /boards is every board on the box in one view. A board shaped like a busy
 * coordinator's: many quiet rows under a few current ones. Pip's account keeps its key out of the
 * other specs' sidebars.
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

const COORD = 'box2/cc-7f1d2e3a-0b4c-4d5e-8f60-112233445566';
const OTHER = 'box2/cc-0a0b0c0d-1111-4222-8333-444455556666';
const FAR = 'box9/s-far-board';
const DAY = 24 * 60 * 60 * 1000;
const QUESTION = 'Place the trainer on the first GPU or on the second box with a watchdog?';

type Need = Record<string, unknown>;
function row(content: string, status = 'pending', by = 'model', needs: Need[] = []) {
  return { content, status, by, when: null, needs };
}

/** A month of a coordinator's board: finished history, quiet rows, and today's few. */
function coordinatorBoard(now: number) {
  const rows = [];
  for (let i = 0; i < 12; i += 1) {
    rows.push(row(`R${600 + i} landed and deployed`, 'completed'));
  }
  for (let i = 0; i < 14; i += 1) {
    rows.push(
      row(
        `R${700 + i} follow-up from the December wave \u2014 parked behind the stack, waiting on a go`,
        i % 3 === 0 ? 'in_progress' : 'pending',
        'model',
        [{ kind: 'external', what: `operator go on R${700 + i}`, since_ms: now - (9 + i) * DAY }],
      ),
    );
  }
  rows.push(
    row(
      'Land the projects stack \u2014 server slice first, then the letichat page',
      'pending',
      'model',
      [
        {
          kind: 'row',
          content: 'Projects slice 1 server \u2014 GET /v1/projects and the registry',
        },
      ],
    ),
    row(
      'Projects slice 1 server \u2014 GET /v1/projects and the registry',
      'in_progress',
      'model',
      [{ kind: 'child', id: 's-1798152602739446051' }],
    ),
    row('Merge the boards branch after its gate', 'pending', 'model', [
      { kind: 'queue', id: 'm-4211' },
      { kind: 'todo', seat: 'cc@box2', content: 'review the boards design' },
    ]),
    row('Trainer placement \u2014 the operator picks the box', 'pending', 'model', [
      { kind: 'operator', question: QUESTION, options: ['first GPU', 'second box with watchdog'] },
    ]),
    row('check the reflow shots before the rc', 'pending', 'operator'),
  );
  return rows;
}

function seeded(now: number) {
  return {
    seats: [
      {
        id: COORD,
        name: 'coord@box2',
        kind: 'cc-seat',
        box: 'box2',
        live: true,
        who: 'coord@box2 · on "Projects slice 1 server"',
        updated_ms: now - 4 * 60_000,
      },
      {
        id: OTHER,
        name: 'cc@box2',
        kind: 'cc-seat',
        box: 'box2',
        live: true,
        who: 'cc@box2 · reviewing the boards design',
      },
      { id: FAR, name: 'far@box9', kind: 'session', box: 'box9', live: true, who: 'far@box9' },
    ],
    boards: {
      [COORD]: coordinatorBoard(now),
      [OTHER]: [
        row('review the boards design', 'in_progress'),
        row('answer the reflow question \u2014 320 px wide', 'pending', 'model', [
          { kind: 'operator', question: 'Fold the chips on a phone?', options: ['Fold', 'Wrap'] },
        ]),
      ],
    },
  };
}

async function mock(): Promise<APIRequestContext> {
  return pwRequest.newContext({ baseURL: MOCK_URL });
}

async function seed() {
  const head = await mock();
  const seats = await head.post('/_mock/head/seats', { data: seeded(Date.now()) });
  expect(seats.ok(), `seed seats: ${seats.status()}`).toBeTruthy();
  await head.dispose();
}

async function seatMoves(): Promise<{ content: string; status: string }[]> {
  const head = await mock();
  const state = await (await head.get('/_mock/head/state')).json();
  await head.dispose();
  return state.seat_moves;
}

async function loggedIn(browser: Browser, width: number, height: number, theme: Theme) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript((chosen) => localStorage.setItem('color-theme', chosen), theme);
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/Email/i).fill(USERS.pip.email);
  await page.getByLabel(/Password/i).fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

const panel = (page: Page) => page.getByTestId('letibot-boards-panel');
const rowsOf = (scope: Locator) => scope.locator('[data-testid="letibot-seat-todo-row"]');
const filter = (scope: Locator, name: string) =>
  scope.locator(`[data-testid="letibot-board-filter"][data-filter="${name}"]`);

async function openBoards(page: Page) {
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  const rail = page.getByTestId('nav-panel-letibot-boards').filter({ visible: true });
  if (
    await rail
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    if (
      !(await panel(page)
        .isVisible()
        .catch(() => false))
    ) {
      await rail.first().click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').filter({ visible: true }).first().click();
    await page.getByTestId('panel-switcher-button').filter({ visible: true }).first().click();
    await page.locator('[role^="menuitem"]', { hasText: /Boards/ }).click();
    await expect(page.locator('[role="menu"]').filter({ hasText: /Boards/ })).toBeHidden();
  }
  await expect(panel(page)).toBeVisible();
}

async function openSeat(page: Page, seat = COORD) {
  await openBoards(page);
  await panel(page).locator(`[data-testid="letibot-seat-row"][data-seat="${seat}"]`).click();
  await expect(panel(page).getByTestId('letibot-seat-board-rows')).toBeVisible();
}

test.beforeAll(async () => {
  const { api } = await apiAs('pip');
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await api.dispose();
});

test.beforeEach(async () => {
  await seed();
});

test.describe('boards v2', () => {
  test('a busy board opens on the question, reads newest first, and counts its views', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openBoards(page);
      const roster = panel(page).locator(`[data-testid="letibot-seat-row"][data-seat="${COORD}"]`);
      await expect(roster.getByTestId('letibot-seat-open-row').first()).toContainText(
        'Trainer placement',
      );
      await roster.click();
      const board = panel(page).getByTestId('letibot-seat-board-rows');
      await expect(board).toHaveAttribute('data-filter', 'open');
      await expect(filter(board, 'for_you')).toContainText('1');
      await expect(filter(board, 'quiet')).toContainText('9');
      await expect(board.getByTestId('letibot-board-counts')).toContainText('1 for you');
      await expect(board.getByTestId('letibot-board-updated')).toContainText('written 4m ago');
      await expect(board.getByTestId('letibot-seat-question')).toContainText(QUESTION);
      await expect(
        board.getByTestId('letibot-seat-question').getByTestId('letibot-seat-question-option'),
      ).toHaveText(['first GPU', 'second box with watchdog']);

      await filter(board, 'open').click();
      const titles = rowsOf(board).getByTestId('letibot-board-row-title');
      await expect(titles.nth(0)).toHaveText('Trainer placement');
      await expect(titles.nth(1)).toHaveText('Projects slice 1 server');
      await expect(rowsOf(board).nth(0)).toHaveAttribute('data-for-you', 'true');
      /* The title stops at the separator; the detail unfolds on a tap. */
      const land = rowsOf(board).filter({ hasText: 'Land the projects stack' });
      await expect(land.getByTestId('letibot-board-row-title')).toHaveText(
        'Land the projects stack',
      );
      await land.getByTestId('letibot-board-row-title').click();
      await expect(land.getByTestId('letibot-board-row-detail')).toContainText(
        'server slice first, then the letichat page',
      );
      /* A row wait jumps to the row it names. */
      await land.locator('[data-testid="letibot-board-wait"][data-kind="row"]').click();
      await expect(
        rowsOf(board).filter({ hasText: 'GET /v1/projects and the registry' }),
      ).toBeInViewport();
      const merge = rowsOf(board).filter({ hasText: 'Merge the boards branch' });
      await expect(
        merge.locator('[data-testid="letibot-board-wait"][data-kind="queue"]'),
      ).toHaveText('m-4211');
      await merge.locator('[data-testid="letibot-board-wait"][data-kind="todo"]').click();
      await expect(
        rowsOf(panel(page)).filter({ hasText: 'review the boards design' }),
      ).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('the operator adds a row, and sets the quiet model rows aside in one act', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSeat(page);
      const board = panel(page).getByTestId('letibot-seat-board-rows');
      await board.getByTestId('letibot-board-add-input').fill('ask for the 285HX boxes');
      await board.getByTestId('letibot-board-add-input').press('Enter');
      await filter(board, 'mine').click();
      await expect(rowsOf(board).filter({ hasText: 'ask for the 285HX boxes' })).toBeVisible();

      await filter(board, 'quiet').click();
      await expect(rowsOf(board)).toHaveCount(9);
      const all = board.getByTestId('letibot-board-aside-all-button');
      await expect(all).toHaveText('Set 9 rows aside');
      await all.click();
      await expect(all).toHaveText('Confirm: set 9 rows aside');
      expect(await seatMoves()).toEqual([]);
      await all.click();
      await expect.poll(async () => (await seatMoves()).length, { timeout: 20_000 }).toBe(9);
      expect((await seatMoves()).every((m) => m.status === 'postponed')).toBe(true);
      await expect(rowsOf(board)).toHaveCount(0);
      await expect(board.getByTestId('letibot-seat-board-empty')).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('/boards puts every board on the box in one view, and opens one wide', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await page.goto('/boards');
      const pageEl = page.getByTestId('letibot-boards-page');
      await expect(pageEl).toBeVisible();
      await expect(filter(pageEl, 'for_you')).toHaveAttribute('aria-selected', 'true');
      await expect(filter(pageEl, 'for_you')).toContainText('2');
      const groups = pageEl.getByTestId('letibot-boards-page-seat');
      await expect(groups).toHaveCount(2);
      await expect(pageEl.getByTestId('letibot-seat-question')).toHaveCount(2);
      await expect(pageEl).not.toContainText('far@box9');

      await filter(pageEl, 'open').click();
      await expect(pageEl.getByTestId('letibot-boards-page-more').first()).toBeVisible();
      await pageEl
        .locator(`[data-testid="letibot-boards-page-seat"][data-seat="${COORD}"]`)
        .getByTestId('letibot-boards-page-open-seat')
        .click();
      await expect(page).toHaveURL(/\/boards\?seat=/);
      await expect(pageEl.getByTestId('letibot-boards-page-board')).toBeVisible();
      await expect(pageEl.getByRole('heading', { level: 1 })).toHaveText('coord@box2');
      await pageEl.getByTestId('letibot-boards-page-back').click();
      await expect(page).toHaveURL(/\/boards$/);
    } finally {
      await ctx.close();
    }
  });
});

for (const theme of THEMES) {
  for (const [width, height] of VIEWPORTS) {
    test(`reflow boards v2 ${width}x${height} ${theme}`, async ({ browser }, testInfo) => {
      const { ctx, page } = await loggedIn(browser, width, height, theme);
      try {
        await openSeat(page);
        const board = panel(page).getByTestId('letibot-seat-board-rows');
        await filter(board, 'open').click();
        await rowsOf(board)
          .filter({ hasText: 'Land the projects stack' })
          .getByTestId('letibot-board-row-title')
          .click();
        await checkReflow(page, { feature: 'boards-v2-seat', surface: panel(page) });
        await shoot(page, 'boards-v2-seat', 'open', testInfo);
        await filter(board, 'for_you').click();
        await expect(board.getByTestId('letibot-seat-question')).toBeVisible();
        await checkReflow(page, { feature: 'boards-v2-question', surface: panel(page) });
        await shoot(page, 'boards-v2-question', 'for-you', testInfo);

        await page.goto('/boards');
        const pageEl = page.getByTestId('letibot-boards-page');
        await expect(pageEl.getByTestId('letibot-boards-page-seat').first()).toBeVisible();
        await checkReflow(page, { feature: 'boards-v2-page', surface: pageEl });
        await shoot(page, 'boards-v2-page', 'all', testInfo);

        await page.goto(`/boards?seat=${encodeURIComponent(COORD)}`);
        await expect(pageEl.getByTestId('letibot-seat-board-rows')).toBeVisible();
        await filter(pageEl, 'open').click();
        await checkReflow(page, { feature: 'boards-v2-wide', surface: pageEl });
        await shoot(page, 'boards-v2-wide', 'open', testInfo);
      } finally {
        await ctx.close();
      }
    });
  }
}
