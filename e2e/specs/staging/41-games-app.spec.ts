import { expect, test } from '@playwright/test';
import type { FrameLocator, Locator, Page } from '@playwright/test';
import { agentId, close, expectAlive, open, startChat } from './helpers';
import type { Session } from './helpers';

/**
 * The games service end to end in staging: the model authors a game and opens a match, the host
 * renders that match as an MCP App, and every tap on the board is a `tools/call` the user approves
 * and the service answers. Nothing on the board is the frame's own arithmetic — the position after
 * a tap is the seat's view the service sent back, and the line under a refused move is the
 * sentence the game's `run` wrote. The frame has no network to ask anything of.
 */

/** The card a tool result leaves behind, before its View is mounted. */
const card = (page: Page) => page.locator('[data-mcp-app-view]').first();

/** The View document: the proxy frame on its own origin, and the opaque frame inside it. */
const view = (page: Page): FrameLocator =>
  page.frameLocator('iframe[data-sandbox-url]').frameLocator('iframe');

/** One approval, named: the host runs a tool from the app only when the user says so. */
async function approve(page: Page, tool = 'game_move') {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog, `the host asks before the app may run ${tool}`).toBeVisible({
    timeout: 15_000,
  });
  await expect(dialog.getByText(`games / ${tool}`), 'the dialog names the server and the tool').toBeVisible();
  await dialog.getByRole('button', { name: 'Run tool' }).click();
}

/** Open the App the play result carries and wait for the board to shake hands and draw. */
async function openBoard(page: Page, title: string) {
  await expect(card(page), 'the App card the play result carries').toBeVisible();
  await page
    .getByRole('button', { name: /^Open app/ })
    .first()
    .click();
  await expect(page.locator('iframe[data-sandbox-url]').first(), 'the frame on the sandbox origin')
    .toBeVisible({ timeout: 30_000 });
  await expect(view(page).getByTestId('game-title'), 'the renderer the result named').toHaveText(title, {
    timeout: 30_000,
  });
}

/** Ask the seeded agent for a game and sit past the turn that opens the match. */
async function askForGame(s: Session, ask: string): Promise<string> {
  const agent = await agentId(s, 'Game maker');
  const url = `/c/new?agent_id=${agent}`;
  return startChat(s, ask, { url, until: 'Game on screen' });
}

/** The board the renderer draws for one side, by its label, since both use the same cell ids. */
const board = (page: Page, which: number): Locator => view(page).getByTestId('game-board').nth(which);

test('a 10x10 sea battle the model authored is played from the App view, tap by tap', async ({
  browser,
}) => {
  test.slow();
  const alex = await open(browser, 'alex');
  const { page } = alex;

  await askForGame(alex, 'e2e-game a 10x10 sea battle with five ships');

  await openBoard(page, 'Sea battle');
  // The ask carried the board: ten columns, and no eleventh row.
  await expect(board(page, 0).getByTestId('game-cell-9-9'), 'a 10x10 board').toBeVisible();
  await expect(board(page, 0).getByTestId('game-cell-10-10'), 'no cell off the board').toHaveCount(0);
  await expect(view(page).getByTestId('game-board'), 'your fleet and the water you shoot at').toHaveCount(2);
  await expect(view(page).getByTestId('game-status'), 'the first of five ships').toContainText(
    'place ship 0',
  );

  // Five ships: a cell, a direction, and one approval of the raw `game_move` each. The rows are
  // far enough apart that no two fleets overlap on a 10x10 board.
  for (const [row, ship] of [
    [0, 0],
    [2, 1],
    [4, 2],
    [6, 3],
    [8, 4],
  ]) {
    await expect(
      view(page).getByTestId('game-status'),
      `ship ${ship} is the one to place`,
    ).toContainText(`place ship ${ship}`);
    await board(page, 0).getByTestId(`game-cell-${row}-0`).click();
    await view(page).getByTestId('game-place-h').click();
    await approve(page);
  }

  // The battle: the shot board is the second one, and it only answers while it is your turn.
  const shots = board(page, 1);
  await expect(view(page).getByTestId('game-status'), 'the fleet is placed and it is your turn')
    .toContainText('your turn', { timeout: 30_000 });

  // Two shots, two marks. The marks are the service's `hits` for this seat, so a board with two
  // marks is proof the match advanced on the server and not in the frame.
  await shots.getByTestId('game-cell-0-5').click();
  await approve(page);
  await expect(shots.getByTestId('game-cell-0-5'), 'the shot came back marked').toHaveAttribute(
    'data-kind',
    /hit|miss/,
  );
  await expect(view(page).getByTestId('game-status'), 'the cpu seat answered and handed it back')
    .toContainText('your turn', { timeout: 30_000 });

  await shots.getByTestId('game-cell-1-5').click();
  await approve(page);
  await expect(shots.getByTestId('game-cell-1-5'), 'the second shot came back marked').toHaveAttribute(
    'data-kind',
    /hit|miss/,
  );
  // The first mark is still there: the view the second move answered with is the match's state,
  // not a redraw of the cell that was tapped.
  await expect(shots.getByTestId('game-cell-0-5'), 'the first shot is still on the board')
    .toHaveAttribute('data-kind', /hit|miss/);

  await expectAlive(alex);
  await close(alex);
});

test('the chess template opens on a board and plays by the server’s rules', async ({ browser }) => {
  test.slow();
  const alex = await open(browser, 'alex');
  const { page } = alex;

  await askForGame(alex, 'e2e-game a game of chess');
  await openBoard(page, 'Chess');

  const board0 = board(page, 0);
  await expect(board0.getByTestId('game-cell-6-4'), 'a white pawn on e2').not.toHaveText('');
  await expect(view(page).getByTestId('game-status'), 'white is to move').toContainText('your move');

  // e2-e4: tap the piece, tap its square, approve the move the frame asked for.
  await board0.getByTestId('game-cell-6-4').click();
  await expect(board0.getByTestId('game-cell-6-4'), 'the pick is drawn').toHaveAttribute(
    'data-kind',
    'pick',
  );
  await board0.getByTestId('game-cell-4-4').click();
  await approve(page);

  // The pawn stands on e4 and e2 is empty. Then the cpu seat answered from the same commit — a
  // black reply nobody tapped — and handed the turn back.
  await expect(board0.getByTestId('game-cell-4-4'), 'the pawn moved to e4').not.toHaveText('');
  await expect(board0.getByTestId('game-cell-6-4'), 'e2 is empty').toHaveText('');
  await expect(view(page).getByTestId('game-status'), 'the board is still a chess board, not a dump')
    .not.toContainText('could not be drawn');

  // One more legal move, from the state the first move's answer carried: a knight to f3 is legal
  // whatever the cpu seat opened with.
  await expect(view(page).getByTestId('game-status'), 'your move again').toContainText('your move', {
    timeout: 30_000,
  });
  await board0.getByTestId('game-cell-7-6').click();
  await board0.getByTestId('game-cell-5-5').click();
  await approve(page);
  await expect(board0.getByTestId('game-cell-5-5'), 'the knight is on f3').not.toHaveText('');
  await expect(board0.getByTestId('game-cell-7-6'), 'g1 is empty').toHaveText('');

  await expectAlive(alex);
  await close(alex);
});

test('an illegal move is refused with the sentence the rules wrote, and the board stands', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;

  await askForGame(alex, 'e2e-game a game of chess');
  await openBoard(page, 'Chess');

  // e2-e5 is not a move. The service answers with the squares e2 may reach, and the frame shows
  // that sentence rather than a spinner or a shrug.
  await board(page, 0).getByTestId('game-cell-6-4').click();
  await board(page, 0).getByTestId('game-cell-3-4').click();
  await approve(page);
  await expect(view(page).getByTestId('game-error'), 'the game’s own refusal, in the frame').toContainText(
    'e2 can go to',
  );

  // A refused move leaves the seat's view standing, so the frame pulls the fresh one — another
  // tool call, and another approval.
  await approve(page, 'game_state');
  await expect(
    view(page).getByTestId('game-error'),
    'the catch-up does not swallow the sentence it was asked about',
  ).toContainText('e2 can go to');

  // Nothing moved: the pawn is where it was and e5 is still empty.
  await expect(board(page, 0).getByTestId('game-cell-6-4'), 'e2 still holds the pawn').not.toHaveText(
    '',
  );
  await expect(board(page, 0).getByTestId('game-cell-3-4'), 'e5 is still empty').toHaveText('');

  await expectAlive(alex);
  await close(alex);
});

test('a phone plays the 10x10 board: 40px cells, and the chat does not scroll sideways', async ({
  browser,
}) => {
  test.slow();
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const { page } = alex;

  await askForGame(alex, 'e2e-game a 10x10 sea battle with five ships');
  await openBoard(page, 'Sea battle');

  const cells = view(page).locator('[data-testid^="game-cell-"]:not([disabled])');
  await expect(cells.first(), 'a board a thumb can tap').toBeVisible({ timeout: 30_000 });
  const sizes = await cells.evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      return { testid: el.getAttribute('data-testid') ?? '', w: r.width, h: r.height };
    }),
  );
  expect(sizes.length, 'the live board has cells to tap').toBeGreaterThan(10);
  const short = sizes.filter((s) => s.w < 40 || s.h < 40);
  expect(short, 'every tappable cell is at least 40x40').toEqual([]);

  // The board is wider than the frame and scrolls inside itself, so the chat stays put.
  const beyond = await page.evaluate(() => {
    const se = document.scrollingElement ?? document.documentElement;
    return se.scrollWidth - window.innerWidth;
  });
  expect(beyond, 'the chat does not scroll sideways under a 10-wide board').toBeLessThanOrEqual(1);

  // And the board is still tappable at that width: one placement goes through.
  await board(page, 0).getByTestId('game-cell-0-0').click();
  await view(page).getByTestId('game-place-h').click();
  await approve(page);
  await expect(view(page).getByTestId('game-status'), 'ship 1 is next').toContainText('place ship 1', {
    timeout: 30_000,
  });

  await expectAlive(alex);
  await close(alex);
});
