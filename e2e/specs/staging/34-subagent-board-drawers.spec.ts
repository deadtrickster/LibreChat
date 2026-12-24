import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import {
  apiAs,
  close,
  conversationId,
  expectAlive,
  PASSWORD,
  send,
  USERS,
  waitForAnswer,
} from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The session drawer (P18/P19): beside a letibot chat, one entry point opens what the session is
 * running and its board. The subagents tab lists the session's children and opens one child's
 * read-only transcript, paged with the `before` cursor, its tool rows drawn by the chat's own tool
 * row; the board tab ticks an operator row and adds one, draws a write at once and rolls it back
 * when head-api refuses it. The mock replays head-api's own children and board goldens. From md
 * the drawer is the side panel beside the chat; below it a bottom sheet whose floor is the
 * composer's top edge, so the composer is never covered. Every surface goes through the reflow
 * gate at every viewport in both themes.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own seat, so another spec's open cards raise no island on this chat. */
const SESSION = 'drawers@staging';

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

/** The transcript golden's tool fence, verbatim: the drawer must draw it with the chat's tool row. */
const KID_TOOL_BLOCK = [
  '```letibot-tool',
  JSON.stringify({
    version: 2,
    id: 'call_kid_read',
    name: 'read',
    target: '',
    outcome: 'ok',
    summary: 'the readme, whole',
    output: 'the readme, whole',
    output_bytes: 17,
    output_truncated: false,
    args: { path: 'README.md' },
    args_bytes: 20,
    args_truncated: false,
    label: 'Read',
  }),
  '```',
  '<!-- letibot:fallback:start -->',
  '> read - ok, the readme, whole',
  '<!-- letibot:fallback:end -->',
].join('\n');

/** One unbroken code line, too long for any screen, for the reflow gate's cut-text check. */
const CODE_LINE_300 =
  `$ cargo test -p ${'build/artifacts/box1/release/'.repeat(12)}-- --nocapture`.slice(0, 300);
const TITLE_120 =
  'Review the artifact build for the quarterly release checklist and confirm every checksum before the signoff lands';

/** The children head-api's golden lists, with a transcript longer than one page. */
const KID_ROWS = Array.from({ length: 40 }, (_, i) => {
  if (i === 2) {
    return {
      kind: 'tool',
      call_id: 'call_kid_read',
      block: KID_TOOL_BLOCK,
      i,
      ts: 1734567890000 + i,
    };
  }
  if (i % 3 === 1) {
    return {
      kind: 'assistant',
      text: i === 4 ? `Reading it now.\n\n\`${CODE_LINE_300}\`` : `Step ${i}: ${TITLE_120}.`,
      truncated: false,
      i,
      ts: 1734567890000 + i,
    };
  }
  return { kind: 'user', speaker: 'agent', text: `prompt ${i}`, i, ts: 1734567890000 + i };
});

const CHILDREN = [
  {
    parent: SESSION,
    id: 's-drawer-kid',
    title: 'fix the fence',
    state: 'running',
    model: 'glm',
    started_ms: 1734567890000,
    last_message_preview: 'eleven crates, three seams.',
    rows: KID_ROWS,
  },
  {
    parent: SESSION,
    id: 's-drawer-survey',
    title: TITLE_120,
    state: 'done',
    model: 'glm',
    started_ms: 1734567830000,
    last_message_preview:
      'eleven crates, three seams, and a very long line that a narrow drawer has to cut with an ellipsis rather than push the page sideways.',
    rows: [
      {
        kind: 'assistant',
        text: 'it says: run the gate.',
        truncated: false,
        i: 0,
        ts: 1734567890000,
      },
    ],
  },
  {
    parent: SESSION,
    id: 's-drawer-untitled',
    title: '',
    state: 'stopped mid-turn',
    model: 'glm',
    started_ms: 1734564230000,
    last_message_preview: '',
    rows: [],
  },
];

/** The board golden's two rows, and a long one for the reflow gate. */
const BOARD = {
  [SESSION]: [
    {
      content: 'Draft the route',
      status: 'in_progress',
      by: 'model',
      needs: [{ kind: 'row', content: 'Write the golden' }],
    },
    { content: 'Write the golden', status: 'pending', by: 'operator', needs: [] },
    { content: `Pin the card dock - ${TITLE_120}`, status: 'completed', by: 'operator', needs: [] },
    { content: 'Ship the switcher', status: 'postponed', by: 'queue', needs: [] },
  ],
};

const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'drawers-seats.json');
let seat: { chat: string } | null = null;

const reset = async (mock: APIRequestContext) => {
  const res = await mock.post('/_mock/head/reset');
  expect(res.ok(), `/_mock/head/reset: ${res.status()}`).toBeTruthy();
};

const seed = async (mock: APIRequestContext) => {
  await reset(mock);
  const children = await mock.post('/_mock/head/children', { data: { children: CHILDREN } });
  expect(children.ok(), `/_mock/head/children: ${children.status()}`).toBeTruthy();
  const todos = await mock.post('/_mock/head/todos', { data: BOARD });
  expect(todos.ok(), `/_mock/head/todos: ${todos.status()}`).toBeTruthy();
};

const letibotKey = async (api: APIRequestContext) => {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
};

/** A browser context logged in through the form, in `theme`, with the sidebar as that width starts. */
async function openAt(
  browser: Browser,
  who: Who,
  viewport: { width: number; height: number },
  theme: Theme,
) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ nav, theme: chosen }) => {
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
    },
    { nav: String(viewport.width >= 768), theme },
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs(who);
  return { who, context, page, api, userId, errors } as Session;
}

const drawer = (page: Page) => page.getByTestId('letibot-session-drawer');
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const chatLayers = (page: Page) => [
  page.locator('[data-chat-pane-portal="0"] > div').first(),
  composer(page),
];

/** Whether the width is one where the drawer is a bottom sheet rather than the side panel. */
const sheetAt = (width: number) => width < 868;

/**
 * Open the drawer through its one entry point: the chip in the header's session controls from md,
 * and below it — where the header is in drawer mode (768 and under) and the chips are gone — the
 * same item as the first row of the header's one overflow menu. `tab` is the tab it opens on; the
 * chip opens the subagents, the board is a click away.
 */
async function openDrawer(page: Page, tab: 'subagents' | 'board' = 'subagents') {
  const chip = page.getByTestId('letibot-drawer-open');
  if (await chip.isVisible().catch(() => false)) {
    await chip.click();
  } else {
    await page.getByTestId('header-overflow-menu').click();
    const item = page.locator('[role="menuitem"]#letibot-drawer-open');
    await expect(item, 'the overflow menu carries the session drawer row').toBeVisible();
    await item.click();
    /* The menu closes on the choice, but its popover leaves the DOM a moment later; a screenshot
       taken in between shows a menu that is no longer there, over the drawer. */
    await expect(page.locator('[role="menu"]').filter({ hasText: 'Subagents' })).toBeHidden();
  }
  await expect(drawer(page)).toBeVisible();
  if (tab !== 'subagents') {
    await page.getByTestId('letibot-drawer-tab-board').click();
  }
  await expect(page.getByTestId(`letibot-drawer-tab-${tab}`)).toHaveAttribute(
    'aria-selected',
    'true',
  );
}

async function closeDrawer(page: Page) {
  await page.getByTestId('letibot-drawer-close').click();
  await expect(drawer(page)).toBeHidden();
}

const writes = async (mock: APIRequestContext) => {
  const state: { todo_writes: { content: string; status: string; move: boolean }[] } = await (
    await mock.get('/_mock/head/state')
  ).json();
  return state.todo_writes;
};

test.beforeAll(async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as { chat: string }) ?? null)
    : null;
  if (saved) {
    const existing = await api.get(`/api/convos/${saved.chat}`);
    if (existing.ok()) {
      seat = saved;
      await mock.dispose();
      await api.dispose();
      return;
    }
  }
  await letibotKey(api);
  await reset(mock);
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, 'hello from the drawer spec');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, 'Reading the notes');
  const renamed = await s.api.post('/api/convos/update', {
    data: { arg: { conversationId: id, title: 'drawers e2e' } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()}`).toBeTruthy();
  seat = { chat: id };
  fs.writeFileSync(SEATS_FILE, JSON.stringify(seat));
  await close(s);
  await mock.dispose();
  await api.dispose();
});

async function withChat(
  browser: Browser,
  viewport: { width: number; height: number },
  theme: Theme,
  run: (s: Session, mock: APIRequestContext) => Promise<void>,
) {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await seed(mock);
  const s = await openAt(browser, 'alex', viewport, theme);
  try {
    await s.page.goto(`/c/${seat!.chat}`);
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await run(s, mock);
    await expectAlive(s);
  } finally {
    await close(s);
    await mock.dispose();
  }
}

test('the header chip opens the side panel beside the chat, with the subagents first', async ({
  browser,
}, testInfo) => {
  await withChat(browser, { width: 1440, height: 900 }, 'light', async (s) => {
    const { page } = s;
    const chip = page.getByTestId('letibot-drawer-open');
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await expect(chip).toContainText('Subagents');
    // The count is head-api's own list.
    await expect(chip).toContainText('Subagents (3)');
    await shoot(page, 'drawers', 'drawer-closed', testInfo);

    await chip.click();
    const panel = drawer(page);
    // The panel takes the pane's room, so the header measures itself narrow and folds its chips into
    // the overflow menu: the open panel is what says the drawer is open.
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('role', 'complementary');
    // The panel takes a column beside the chat: the transcript and the composer keep theirs.
    const chat = (await composer(page).boundingBox())!;
    const box = (await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
    expect(box.y).toBeGreaterThanOrEqual(0);
    await expect(page.getByTestId('letibot-drawer-tab-subagents')).toHaveAttribute(
      'aria-selected',
      'true',
    );

    const rows = page.locator('[data-testid="letibot-child-row"]');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('fix the fence');
    await expect(rows.first()).toHaveAttribute('data-state', 'running');
    await expect(rows.first()).toContainText('Running');
    await expect(rows.first()).toContainText('eleven crates, three seams.');
    await expect(rows.nth(1)).toContainText('Review the artifact build');
    await expect(rows.nth(1)).toHaveAttribute('data-state', 'done');
    // An untitled child is named by its short id.
    await expect(rows.nth(2)).toContainText('s-drawer-untitled');
    await expect(rows.nth(2)).toContainText('Stopped mid-turn');
    await shoot(page, 'drawers', 'drawer-subagents', testInfo);

    // The close control closes it; the chip's expanded state follows.
    await closeDrawer(page);
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    // Escape on the panel closes it too.
    await chip.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  });
});

test('a child row opens its transcript, paged, with tool rows drawn as the chat draws them', async ({
  browser,
}, testInfo) => {
  await withChat(browser, { width: 1440, height: 900 }, 'light', async (s, mock) => {
    const { page } = s;
    await openDrawer(page);
    await page.locator('[data-testid="letibot-child-row"][data-child-id="s-drawer-kid"]').click();
    const transcript = page.getByTestId('letibot-child-transcript');
    await expect(transcript).toBeVisible();
    await expect(transcript).toContainText('fix the fence');
    await expect(transcript).toContainText('Running');
    // The newest page is on screen, oldest first, and the cursor asks for the rest.
    const items = transcript.locator('[data-testid="letibot-child-row-item"]');
    await expect(items).toHaveCount(30);
    await expect(items.first().locator('[data-row]')).toHaveAttribute('data-row', '10');
    await expect(transcript).toContainText('prompt 12');
    await expect(transcript).toContainText('Step 13:');
    // The whole payload: the mock saw the page and its cursor.
    const log: { path: string }[] = await (await mock.get('/_log')).json();
    const reads = log.filter((entry) => entry.path.includes('/children/s-drawer-kid/transcript'));
    expect(reads.length).toBeGreaterThanOrEqual(1);
    expect(reads[0].path).toContain('limit=30');
    await shoot(page, 'drawers', 'drawer-transcript', testInfo);

    await transcript.getByTestId('letibot-child-load-older').click();
    await expect(items).toHaveCount(40);
    await expect(items.first().locator('[data-row]')).toHaveAttribute('data-row', '0');
    // The older page is where the child's tool call lives: a tool row is the chat's own tool row,
    // drawn from the version 2 fence, with the outcome that fence carries.
    const tool = transcript.getByTestId('letibot-tool');
    await expect(tool).toHaveCount(1);
    await expect(tool).toHaveAttribute('data-outcome', 'ok');
    // The mock's log is read again: the snapshot above was taken before the cursor moved.
    const olderLog: { path: string }[] = await (await mock.get('/_log')).json();
    const older = olderLog.filter((entry) => entry.path.includes('before=10'));
    expect(older.length).toBeGreaterThanOrEqual(1);
    await expect(transcript.getByTestId('letibot-child-load-older')).toHaveCount(0);

    // Back to the list, and the drawer stays open.
    await transcript.getByTestId('letibot-child-back').click();
    await expect(page.locator('[data-testid="letibot-child-row"]')).toHaveCount(3);
    await expect(drawer(page)).toBeVisible();
  });
});

test('the board: a model row is read-only, an operator row ticks, a new row lands, a refusal rolls back', async ({
  browser,
}, testInfo) => {
  await withChat(browser, { width: 1440, height: 900 }, 'light', async (s, mock) => {
    const { page } = s;
    await openDrawer(page, 'board');
    const rows = page.locator('[data-testid="letibot-todo-row"]');
    await expect(rows).toHaveCount(4);
    /** The one row whose words are exactly `content`: a row's `needs` may name another row's words. */
    const byWords = (content: string) =>
      rows.filter({ has: page.getByText(content, { exact: true }) }).first();
    const draft = byWords('Draft the route');
    await expect(draft).toHaveAttribute('data-writable', 'false');
    await expect(draft).toContainText('waiting on: Write the golden');
    await expect(draft.getByTestId('letibot-todo-check')).toBeDisabled();
    await expect(byWords('Ship the switcher')).toHaveAttribute('data-writable', 'false');

    const golden = byWords('Write the golden');
    await expect(golden).toHaveAttribute('data-writable', 'true');
    await expect(golden.getByTestId('letibot-todo-check')).toHaveAttribute('aria-checked', 'false');
    await golden.getByTestId('letibot-todo-check').click();
    await expect(golden).toHaveAttribute('data-status', 'completed');
    await expect(golden.getByTestId('letibot-todo-check')).toHaveAttribute('aria-checked', 'true');
    await expect
      .poll(() => writes(mock), { message: 'the tick reached head-api' })
      .toContainEqual({
        model: SESSION,
        content: 'Write the golden',
        status: 'completed',
        move: true,
      });
    // The board reads back the daemon's rows: the state names them per session.
    const after: { todos: Record<string, { content: string; status: string }[]> } = await (
      await mock.get('/_mock/head/state')
    ).json();
    expect(after.todos[SESSION]?.find((row) => row.content === 'Write the golden')?.status).toBe(
      'completed',
    );
    await shoot(page, 'drawers', 'drawer-board', testInfo);

    // A new row, from the form.
    await page.getByTestId('letibot-todo-add').locator('input').fill('Pin the card dock now');
    await page.getByTestId('letibot-todo-add-submit').click();
    const added = byWords('Pin the card dock now');
    await expect(added).toHaveAttribute('data-writable', 'true');
    await expect
      .poll(() => writes(mock))
      .toContainEqual({
        model: SESSION,
        content: 'Pin the card dock now',
        status: 'pending',
        move: false,
      });
    await expect(added.getByTestId('letibot-todo-check')).toHaveAttribute('aria-checked', 'false');

    // A move head-api refuses is drawn first and rolled back, said by its code. The refusal is
    // head-api's own 403 golden, answered to the PATCH: a row the TUI moved to the model's half.
    let refused = false;
    await page.route('**/api/letibot/todos', async (route) => {
      if (route.request().method() === 'PATCH' && refused) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'not_yours',
              message:
                'that row was written by `model`: only a row `by: "operator"` is moved from here',
            },
          }),
        });
        return;
      }
      await route.continue();
    });
    refused = true;
    await added.getByTestId('letibot-todo-check').click();
    const error = page.getByTestId('letibot-todo-error');
    await expect(error).toHaveAttribute('data-code', 'not_yours');
    await expect(error).toContainText("That row is the model's");
    await expect(added).toHaveAttribute('data-status', 'pending');
    await expect(added.getByTestId('letibot-todo-check')).toHaveAttribute('aria-checked', 'false');
    await shoot(page, 'drawers', 'drawer-board-refused', testInfo);
  });
});

for (const [width, height] of VIEWPORTS) {
  const narrow = sheetAt(width);

  test(`on a ${width}x${height} the drawer ${narrow ? 'is a sheet that leaves the composer on screen' : 'is the side panel'}`, async ({
    browser,
  }) => {
    await withChat(browser, { width, height }, 'light', async (s) => {
      const { page } = s;
      await openDrawer(page);
      const panel = (await drawer(page).boundingBox())!;
      const composerBox = (await composer(page).boundingBox())!;
      if (narrow) {
        // The sheet rests on the composer's top edge, give or take a pixel, and the composer is
        // still on screen below it. Polled: the dialog's opening animation moves the sheet.
        await expect
          .poll(async () => {
            const box = (await drawer(page).boundingBox())!;
            return Math.round(box.y + box.height - composerBox.y);
          })
          .toBeLessThanOrEqual(1);
        expect(composerBox.y + composerBox.height).toBeLessThanOrEqual(height + 1);
        expect(panel.y).toBeGreaterThanOrEqual(0);
        await expect(composer(page)).toBeInViewport();
      } else {
        const chat = (await page
          .locator('[data-chat-pane-portal="0"] > div')
          .first()
          .boundingBox())!;
        expect(panel.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
        expect(panel.x).toBeLessThan(width);
        await expect(composer(page)).toBeInViewport();
      }
      // The drawer never makes the page scroll sideways.
      const scroll = await page.evaluate(
        () => document.scrollingElement!.scrollWidth - window.innerWidth,
      );
      expect(scroll).toBeLessThanOrEqual(1);
    });
  });

  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const theme of THEMES) {
      test(`drawer-subagents ${theme}`, async ({ browser }, testInfo) => {
        await withChat(browser, { width, height }, theme, async (s) => {
          const { page } = s;
          await openDrawer(page);
          await shoot(page, 'drawers', 'drawer-subagents', testInfo);
          await checkReflow(page, {
            feature: `drawer-subagents ${width}x${height} ${theme}`,
            surface: drawer(page),
            layers: chatLayers(page),
          });
        });
      });

      test(`drawer-transcript ${theme}`, async ({ browser }, testInfo) => {
        await withChat(browser, { width, height }, theme, async (s) => {
          const { page } = s;
          await openDrawer(page);
          await page
            .locator('[data-testid="letibot-child-row"][data-child-id="s-drawer-kid"]')
            .click();
          await expect(page.getByTestId('letibot-child-transcript')).toBeVisible();
          await shoot(page, 'drawers', 'drawer-transcript', testInfo);
          await checkReflow(page, {
            feature: `drawer-transcript ${width}x${height} ${theme}`,
            surface: drawer(page),
            layers: chatLayers(page),
          });
        });
      });

      test(`drawer-board ${theme}`, async ({ browser }, testInfo) => {
        await withChat(browser, { width, height }, theme, async (s) => {
          const { page } = s;
          await openDrawer(page, 'board');
          await expect(page.locator('[data-testid="letibot-todo-row"]')).toHaveCount(4);
          await shoot(page, 'drawers', 'drawer-board', testInfo);
          await checkReflow(page, {
            feature: `drawer-board ${width}x${height} ${theme}`,
            surface: drawer(page),
            layers: chatLayers(page),
          });
        });
      });
    }
  });
}
