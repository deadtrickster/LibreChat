import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, APIResponse, Browser, Locator, Page } from '@playwright/test';
import {
  apiAs,
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  openToolGroups,
  PASSWORD,
  send,
  USERS,
  waitForAnswer,
} from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Diff cards: a tool call that changed a file draws the file's diff, and the turn ends with the
 * files it changed. Two chats replay head-api's own completion goldens, so what the page shows is
 * read off the golden, never typed here; a third seeds the shapes a golden may lack: a diff too
 * long to show at once, a line too long for any screen, a cut and a refusal. Every surface then
 * goes through the reflow gate at every viewport in both themes, each pairing its own test.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const FIXTURES = path.resolve(__dirname, '../../staging/mock/fixtures/head_api');
/** Diff lines a card shows before the rest waits behind its control (DiffCard's COLLAPSED_LINES). */
const COLLAPSED_LINES = 12;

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

type Line = { op: 'context' | 'add' | 'del'; old: number | null; new: number | null; text: string };
type Hunk = {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: Line[];
};
type Edit = {
  path: string;
  created: boolean;
  added: number;
  removed: number;
  truncated: boolean;
  note?: string;
  hunks: Hunk[];
};
type Tool = { name: string; target: string; outcome: string; edits: Edit[] };
type Files = {
  version: number;
  files: { path: string; added: number; removed: number; created: boolean }[];
};
type Golden = { marker: string; content: string; tool: Tool; files: Files };

/** One `data:` line of a golden as its event. The placeholders are filled with fixed values first:
 *  a golden's `created` stands unquoted, so the line is not JSON until it has one. */
function goldenEvent(line: string): { delta: { content?: string } } {
  const json = line
    .slice(6)
    .replace('"created":<created>', '"created":0')
    .replace(/<[^>]+>/g, 'x');
  return JSON.parse(json).choices[0];
}

/** The golden's message with its two fences parsed: what the page has to show. */
function golden(marker: string, name: string): Golden {
  const body = fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  const content = body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => goldenEvent(line).delta.content ?? '')
    .join('');
  const fences = [...content.matchAll(/```letibot-(tool|files)\n([\s\S]*?)\n```/g)].map(
    (match) => [match[1], JSON.parse(match[2])] as const,
  );
  // A turn may read before it edits: the card is the tool fence that carries the edits.
  const tool = fences.find(
    ([tag, payload]) => tag === 'tool' && Array.isArray(payload.edits) && payload.edits.length > 0,
  )?.[1] as Tool | undefined;
  const files = fences.find(([tag]) => tag === 'files')?.[1] as Files | undefined;
  if (!tool?.edits?.length || !files?.files?.length) {
    throw new Error(`${name}: expected a tool fence with edits and a files fence`);
  }
  return { marker, content, tool, files };
}

const GOLDENS = {
  edit: golden('e2e-diff-edit', 'completion-edit-diff.sse'),
  write: golden('e2e-diff-write', 'completion-write-new-file.sse'),
};

const linesOf = (edit: Edit): Line[] => edit.hunks.flatMap((hunk) => hunk.lines);
const hunkHeader = (hunk: Hunk) =>
  `@@ -${hunk.old_start},${hunk.old_lines} +${hunk.new_start},${hunk.new_lines} @@`;

// ---- the third chat: what the mock is seeded with, in the tool fence its default reply carries
const DEEP_PATH = 'packages/client/src/components/Chat/Messages/Content/LetibotMessage.tsx';
/** One unbroken 400-character line, the most a fence carries: no space to wrap at. */
const LINE_400 =
  `const manifest = "https://example.test/api/v1/artifacts/${'build/artifacts/box1/release/'.repeat(12)}manifest-${'0f3a9c1e'.repeat(8)}.json";`.slice(
    0,
    400,
  );

/** The ops of one hunk of the long diff: mostly context, every seventh line an addition, every
 *  eleventh a deletion, so both colours and a cut fall inside the first hunk. */
function longOp(i: number): Line['op'] {
  if (i % 7 === 3) {
    return 'add';
  }
  return i % 11 === 5 ? 'del' : 'context';
}

function longHunk(from: number, count: number, op: (i: number) => Line['op'] = longOp): Hunk {
  const lines: Line[] = Array.from({ length: count }, (_, i) => {
    const kind = op(i);
    return {
      op: kind,
      old: kind === 'add' ? null : from + i,
      new: kind === 'del' ? null : from + i,
      text: i === 5 ? LINE_400 : `    line ${from + i} of the file`,
    };
  });
  return { old_start: from, old_lines: count, new_start: from, new_lines: count, lines };
}

const counts = (edit: Omit<Edit, 'added' | 'removed'>): Edit => ({
  ...edit,
  added: linesOf({ ...edit, added: 0, removed: 0 }).filter((line) => line.op === 'add').length,
  removed: linesOf({ ...edit, added: 0, removed: 0 }).filter((line) => line.op === 'del').length,
});

const LONG_EDITS: Edit[] = [
  counts({
    path: DEEP_PATH,
    created: false,
    truncated: true,
    note: 'old text not found in the file; nothing was written',
    hunks: [longHunk(10, 30), longHunk(80, 10, (i) => (i === 2 ? 'add' : 'context'))],
  }),
  counts({
    path: 'notes.md',
    created: true,
    truncated: false,
    hunks: [
      {
        old_start: 0,
        old_lines: 0,
        new_start: 1,
        new_lines: 3,
        lines: [
          { op: 'add', old: null, new: 1, text: '# Notes' },
          { op: 'add', old: null, new: 2, text: '' },
          { op: 'add', old: null, new: 3, text: '- first' },
        ],
      },
    ],
  }),
];
// A version 2 fence, as head-api writes it since it carries the call's arguments too. The keys it
// adds beyond the edits are opaque values here: the client reads both versions the same way.
const LONG_TOOL = {
  version: 2,
  id: 'call_edit_long',
  name: 'edit',
  target: DEEP_PATH,
  outcome: 'refused',
  summary: '2 files',
  output: '',
  args: `{"path":"${DEEP_PATH}","old":"line 10 of the file","new":"line 13 of the file"}`,
  args_bytes: 96,
  args_truncated: false,
  output_bytes: 0,
  output_truncated: false,
  spill: null,
  edits: LONG_EDITS,
};

type Seats = { edit: string; write: string; long: string };

const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const dock = (page: Page) => page.getByTestId('card-dock');
const island = (page: Page) => page.getByTestId('card-island');
const chatLayers = (page: Page) => [header(page), island(page), dock(page), composer(page)];
/** Folder parts that may cut to an ellipsis; the file name beside each is kept whole. */
const cutFolders = (page: Page) => [
  page.getByTestId('file-diff-dir'),
  page.locator('[data-testid="file-change-row"] span.truncate'),
];

/** Reset the mock: no open card on any seat, the default tool fence, the default seat list. */
async function reset(mock: APIRequestContext) {
  const res = await mock.post('/_mock/head/reset');
  expect(res.ok(), `mock reset: ${res.status()}`).toBeTruthy();
}

type Feature = {
  /** The shot directory and the test's first word. */
  id: string;
  chat: keyof Seats;
  /** What the page does once the chat is open. */
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
};

/**
 * Open every file row: an edit is a native `edit_file` row now, and its diff cards sit in the
 * row's own panel, which stays shut until the row is pressed.
 */
async function openDiffRows(page: Page) {
  await openToolGroups(page);
  const buttons = page.getByTestId('tool-call').getByRole('button');
  for (const button of await buttons.all()) {
    if ((await button.getAttribute('aria-expanded')) === 'false') {
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
    }
  }
  await expect(page.getByTestId('file-diff').first()).toBeVisible();
}

/** The cards of the first opened row, in the panel that holds them. */
const diffCards = (page: Page) => page.getByTestId('file-diff').first().locator('..');

/** Open the long diff's first card whole, behind its control. */
async function showAll(page: Page) {
  await openDiffRows(page);
  const card = page.locator(`[data-testid="file-diff"][data-file-path="${DEEP_PATH}"]`);
  await card.scrollIntoViewIfNeeded();
  await card.getByTestId('file-diff-show-all').click();
  await expect(card.getByTestId('file-diff-line')).toHaveCount(linesOf(LONG_EDITS[0]).length);
}

const FEATURES: Feature[] = [
  {
    id: 'diff-edit',
    chat: 'edit',
    // Two calls in a row sit in one folded group: nothing inside it is mounted until it is open.
    arrange: openDiffRows,
    surface: diffCards,
  },
  {
    // A run the reader folded: its diffs sit under its sentence.
    id: 'diff-folded',
    chat: 'edit',
    arrange: foldRun,
    surface: (page) => page.getByTestId('tool-group-diffs').first(),
  },
  {
    id: 'diff-write',
    chat: 'write',
    arrange: openDiffRows,
    surface: diffCards,
  },
  {
    id: 'diff-long',
    chat: 'long',
    arrange: openDiffRows,
    surface: diffCards,
  },
  {
    id: 'diff-long-open',
    chat: 'long',
    arrange: showAll,
    surface: diffCards,
  },
  {
    id: 'diff-files',
    chat: 'edit',
    // A summary row jumps to its diff card, so the run's folded group must be open for the card to
    // be there and for the row to be the button that reaches it.
    arrange: openDiffRows,
    surface: (page) => page.getByTestId('file-changes').first(),
  },
];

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
  return { who, context, page, api, userId, errors };
}

const letibotKey = async (api: APIRequestContext) => {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
};

/** A letibot chat on the default seat, renamed so its header shows a readable title. */
async function letibotChat(
  s: Session,
  title: string,
  opener: string,
  until: string,
): Promise<string> {
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, opener);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, until);
  const renamed = await s.api.post('/api/convos/update', {
    data: { arg: { conversationId: id, title } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()}`).toBeTruthy();
  return id;
}

/** The chats survive worker restarts through this file: a failing test starts the next worker. */
const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'diff-cards-seats.json');
let seats: Seats | null = null;

test.beforeAll(async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as Seats) ?? null)
    : null;
  const existing: APIResponse[] = saved
    ? await Promise.all(
        [saved.edit, saved.write, saved.long].map((id) => api.get(`/api/convos/${id}`)),
      )
    : [];
  if (saved && existing.length === 3 && existing.every((res) => res.ok())) {
    seats = saved;
    return;
  }
  await letibotKey(api);
  const made = {} as Seats;
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');

  for (const [key, entry] of Object.entries(GOLDENS) as [keyof Seats, Golden][]) {
    await reset(mock);
    made[key] = await letibotChat(s, `diff ${key} e2e`, entry.marker, '"type":"changed_files"');
  }

  // The default reply carries the mock's tool fence: here one that changed two files, one of them
  // too long to show at once and not applied. The opener "1" answers no card, so none waits here.
  await reset(mock);
  await mock.post('/_mock/head/tool', { data: LONG_TOOL });
  made.long = await letibotChat(s, 'diff long e2e', '1', 'Checked the notes');

  await reset(mock);
  seats = made;
  fs.writeFileSync(SEATS_FILE, JSON.stringify(seats));
  await close(s);
});

/** What one golden says the page shows: every edit a card, the summary the files fence lists. */
async function expectGoldenCards(page: Page, entry: Golden) {
  const { tool, files } = entry;
  // A run of calls folds into one group row, and a row's cards sit in its own shut panel.
  await openDiffRows(page);
  const tools = page.getByTestId('tool-call');
  await expect(tools.first()).toBeVisible();
  const cards = page.getByTestId('file-diff');
  await expect(cards).toHaveCount(tool.edits.length);

  for (const [index, edit] of tool.edits.entries()) {
    const card = cards.nth(index);
    await card.scrollIntoViewIfNeeded();
    const lines = linesOf(edit);
    const shown = Math.min(lines.length, COLLAPSED_LINES);
    await expect(card).toHaveAttribute('data-file-path', edit.path);
    await expect(card).toHaveAttribute('data-created', String(edit.created));
    await expect(card).toHaveAttribute('data-applied', edit.note ? 'false' : 'true');
    const head = card.getByTestId('file-diff-header');
    await expect(head).toHaveAttribute('title', edit.path);
    await expect(head.getByTestId('file-diff-name')).toHaveText(
      edit.path.slice(edit.path.lastIndexOf('/') + 1),
    );
    await expect(card.getByTestId('file-diff-added')).toHaveText(`+${edit.added}`);
    await expect(card.getByTestId('file-diff-removed')).toHaveText(`-${edit.removed}`);
    await expect(card.getByText('new file')).toHaveCount(edit.created ? 1 : 0);

    // The first lines, each under its hunk's header, with the line the text sits at on each side.
    const rows = card.getByTestId('file-diff-line');
    await expect(rows).toHaveCount(shown);
    await expect(card.locator('[data-testid="file-diff-text"]')).toHaveText(
      lines.slice(0, shown).map((line) => line.text),
    );
    expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-op')))).toEqual(
      lines.slice(0, shown).map((line) => line.op),
    );
    await expect(card.getByTestId('file-diff-hunk').first()).toHaveText(hunkHeader(edit.hunks[0]));
    const gutters = rows.first().locator('[data-testid="file-diff-gutter"]');
    await expect(gutters.nth(0)).toHaveText(lines[0].old === null ? '' : String(lines[0].old));
    await expect(gutters.nth(1)).toHaveText(lines[0].new === null ? '' : String(lines[0].new));

    // A cut diff says so above its lines; one the head did not apply says that too.
    await expect(card.getByTestId('file-diff-truncated')).toHaveCount(edit.truncated ? 1 : 0);
    await expect(card.getByTestId('file-diff-note')).toHaveCount(edit.note ? 1 : 0);

    // Past the first lines the rest waits behind "Show all"; within them there is no control.
    const showAll = card.getByTestId('file-diff-show-all');
    if (lines.length > COLLAPSED_LINES) {
      await expect(showAll).toHaveText(`Show all ${lines.length} lines`);
      await showAll.click();
      await expect(rows).toHaveCount(lines.length);
      await expect(card.locator('[data-testid="file-diff-text"]')).toHaveText(
        lines.map((line) => line.text),
      );
      await expect(showAll).toHaveCount(0);
    } else {
      await expect(showAll).toHaveCount(0);
    }
    await expect(card.getByTestId('file-diff-hunk')).toHaveText(edit.hunks.map(hunkHeader));
  }

  // The turn's summary: each file once, in first-change order, with the counts the cards showed.
  const summary = page.getByTestId('file-changes');
  await expect(summary).toContainText('Files changed this turn');
  const summaryRows = summary.getByTestId('file-change-row');
  await expect(summaryRows).toHaveCount(files.files.length);
  expect(
    await summaryRows.evaluateAll((els) => els.map((el) => el.getAttribute('data-file-path'))),
  ).toEqual(files.files.map((file) => file.path));
  for (const [index, file] of files.files.entries()) {
    const row = summaryRows.nth(index);
    await expect(row.getByTestId('file-change-counts-added')).toHaveText(`+${file.added}`);
    await expect(row.getByTestId('file-change-counts-removed')).toHaveText(`-${file.removed}`);
    // A file whose diff is on the page is a button that opens it; here every one is.
    await expect(row).toHaveRole('button');
  }

  // The contract's JSON and its readable fallback are drawn as cards, never as text.
  const bodies = page.locator('[data-testid="message-body"]');
  await expect(bodies.filter({ hasText: '"edits"' })).toHaveCount(0);
  await expect(bodies.filter({ hasText: 'letibot:fallback' })).toHaveCount(0);
  await expect(bodies.filter({ hasText: '```letibot' })).toHaveCount(0);
  // The turn ended the native way and draws no status line of its own.
  await expect(page.getByTestId('stop-generation-button')).toHaveCount(0);
  await expect(page.getByTestId('letibot-status')).toHaveCount(0);
}

test('a diff card shows what the golden says, and its summary jumps back to it', async ({
  browser,
}, testInfo) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  const s = await open(browser, 'alex', { permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    for (const [key, entry] of Object.entries(GOLDENS) as [keyof Seats, Golden][]) {
      await openChat(s, seats![key]);
      await expectGoldenCards(s.page, entry);
    }

    // The last card's whole diff is what the copy button puts on the clipboard, folded or not.
    const { tool } = GOLDENS.write;
    const card = s.page.getByTestId('file-diff').last();
    await card.getByTestId('file-diff-copy').click();
    const copied = await s.page.evaluate(() => navigator.clipboard.readText());
    const edit = tool.edits[tool.edits.length - 1];
    expect(copied.split('\n')[0]).toBe(edit.created ? '--- /dev/null' : `--- a/${edit.path}`);
    expect(copied.split('\n')[1]).toBe(`+++ b/${edit.path}`);
    expect(copied).toContain(hunkHeader(edit.hunks[0]));
    await expect(card.getByTestId('file-diff-copy')).toHaveAttribute('aria-label', 'Copied');

    // A summary row opens its file's diff, all of it, and moves focus to the card's header.
    const first = GOLDENS.write.tool.edits[0];
    const target = s.page.locator(`[data-testid="file-diff"][data-file-path="${first.path}"]`);
    await target.getByTestId('file-diff-header').click();
    await expect(target).toHaveAttribute('data-open', 'false');
    await s.page.getByTestId('file-change-row').first().click();
    await expect(target).toHaveAttribute('data-open', 'true');
    await expect(target.getByTestId('file-diff-header')).toBeFocused();
    // The card's own header lands just under the chat header, on a phone and on a desktop; a chat
    // too short to scroll that far ends with the card as high as the scroll area lets it go.
    const landed = () =>
      target.evaluate((el) => {
        const chat = document.querySelector('[data-testid="chat-header"]');
        const bottom = chat?.getBoundingClientRect().bottom ?? 0;
        const gap = Math.round(el.getBoundingClientRect().top - bottom);
        let scroller = el.parentElement;
        while (scroller != null && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
          scroller = scroller.parentElement;
        }
        const atEnd =
          scroller != null &&
          scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
        // Its bottom clears the bottom stack (notice, cards, composer) whenever the card fits.
        const stackTop = Math.min(
          ...[...document.querySelectorAll('[data-composer-band] *')]
            .map((e) => e.getBoundingClientRect())
            .filter((b) => b.width > 0 && b.height > 0)
            .map((b) => b.top),
        );
        const rect = el.getBoundingClientRect();
        const clear = rect.height > stackTop - bottom || rect.bottom <= stackTop;
        return gap >= 0 && (gap <= 16 || atEnd) && clear;
      });
    await expect.poll(landed, { timeout: 5_000 }).toBe(true);
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1024, height: 768 },
    ]) {
      await s.page.setViewportSize(viewport);
      await s.page.getByTestId('file-changes').scrollIntoViewIfNeeded();
      await s.page.getByTestId('file-change-row').first().click();
      await expect.poll(landed, { timeout: 5_000 }).toBe(true);
      await shoot(s.page, 'diff-jump', 'after-jump', testInfo);
    }
    // A phone on its side has less room than the chat is tall: the card's top must reach the header.
    await s.page.setViewportSize({ width: 844, height: 390 });
    await s.page.getByTestId('file-changes').scrollIntoViewIfNeeded();
    await s.page.getByTestId('file-change-row').first().click();
    const gap = () =>
      target.evaluate((el) => {
        const chat = document.querySelector('[data-testid="chat-header"]');
        return Math.round(
          el.getBoundingClientRect().top - (chat?.getBoundingClientRect().bottom ?? 0),
        );
      });
    await expect.poll(gap, { timeout: 5_000 }).toBeGreaterThanOrEqual(0);
    await expect.poll(gap, { timeout: 5_000 }).toBeLessThanOrEqual(16);
    await shoot(s.page, 'diff-jump', 'after-jump', testInfo);
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

/** The chat's first run, folded by hand: runs open one row per call at the default verbosity. */
async function foldRun(page: Page) {
  const header = page.locator('[data-fold-root]').first().locator('button').first();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
  await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'false');
}

test('a folded run shows its diffs under its sentence, and its open rows show them', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  const s = await open(browser, 'alex');
  try {
    const { tool } = GOLDENS.edit;
    const paths = tool.edits.map((edit) => edit.path);
    await openChat(s, seats!.edit);
    const header = s.page.locator('[data-fold-root]').first().locator('button').first();
    // Runs open one row per call at the default verbosity; the reader folds this one.
    await foldRun(s.page);
    const folded = s.page.getByTestId('tool-group-diffs');
    await expect(folded).toBeVisible();
    const cards = folded.getByTestId('file-diff');
    await expect(cards).toHaveCount(paths.length);
    expect(
      await cards.evaluateAll((els) => els.map((el) => el.getAttribute('data-file-path'))),
    ).toEqual(paths);
    await expect(cards.first().getByTestId('file-diff-line').first()).toBeVisible();

    // Opened, the run's edit rows draw the cards themselves, open without a press.
    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    await expect(folded).toHaveCount(0);
    await expect(s.page.getByTestId('file-diff')).toHaveCount(paths.length);
    await expect(s.page.getByTestId('file-diff').first()).toBeVisible();
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('the long diff a spec seeds: cut at a line, cut by the head, and not applied', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  const s = await open(browser, 'alex');
  try {
    await openChat(s, seats!.long);
    await openDiffRows(s.page);
    // The fence is version 2: the keys it adds change nothing in the cards.
    const cards = s.page.getByTestId('file-diff');
    await expect(cards).toHaveCount(LONG_EDITS.length);
    const long = cards.nth(0);
    const created = cards.nth(1);
    await long.scrollIntoViewIfNeeded();

    await expect(long).toHaveAttribute('data-file-path', DEEP_PATH);
    await expect(long).toHaveAttribute('data-applied', 'false');
    await expect(long.getByTestId('file-diff-note')).toHaveText(
      'Not applied: old text not found in the file; nothing was written',
    );
    await expect(long.getByTestId('file-diff-truncated')).toHaveText(
      'Diff truncated - open the file to see all',
    );
    // Both notes sit above the lines; the lines come under them, cut at the twelfth.
    const body = long.getByTestId('file-diff-body');
    await expect(body.locator(':scope > [role="note"]')).toHaveCount(2);
    await expect(body.locator('[role="note"]').nth(0)).toHaveAttribute(
      'data-testid',
      'file-diff-note',
    );
    await expect(long.getByTestId('file-diff-line')).toHaveCount(COLLAPSED_LINES);
    await expect(long.getByTestId('file-diff-show-all')).toHaveText(
      `Show all ${linesOf(LONG_EDITS[0]).length} lines`,
    );
    // The one hunk header shown is the first hunk's; the second hunk waits behind the control.
    await expect(long.getByTestId('file-diff-hunk')).toHaveText(hunkHeader(LONG_EDITS[0].hunks[0]));

    // The long line scrolls inside the diff's own box, and the page does not scroll sideways.
    const box = long.getByTestId('file-diff-scroll');
    const geometry = await box.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      page: document.scrollingElement?.scrollWidth ?? 0,
      viewport: window.innerWidth,
    }));
    expect(geometry.scrollWidth, 'the long line makes the diff wider than its box').toBeGreaterThan(
      geometry.clientWidth,
    );
    expect(geometry.page, 'the page itself stays put').toBeLessThanOrEqual(geometry.viewport);

    await long.getByTestId('file-diff-show-all').click();
    await expect(long.getByTestId('file-diff-line')).toHaveCount(linesOf(LONG_EDITS[0]).length);
    await expect(long.getByTestId('file-diff-hunk')).toHaveText(
      LONG_EDITS[0].hunks.map(hunkHeader),
    );

    // The second file is a new one: every line an addition, no line on the old side.
    await expect(created).toHaveAttribute('data-created', 'true');
    await expect(created.getByText('new file')).toBeVisible();
    await expect(created.getByTestId('file-diff-hunk')).toHaveText('@@ -0,0 +1,3 @@');
    await expect(created.locator('[data-testid="file-diff-gutter"][data-side="old"]')).toHaveText([
      '',
      '',
      '',
    ]);
    await expect(created.locator('[data-testid="file-diff-gutter"][data-side="new"]')).toHaveText([
      '1',
      '2',
      '3',
    ]);
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const feature of FEATURES) {
      for (const theme of THEMES) {
        test(`${feature.id} ${theme}`, async ({ browser }, testInfo) => {
          const mock = await pwRequest.newContext({ baseURL: MOCK });
          await reset(mock);
          const s = await openAt(browser, 'alex', { width, height }, theme);
          try {
            await openChat(s, seats![feature.chat]);
            if (feature.arrange) {
              await feature.arrange(s.page);
            }
            const surface = feature.surface(s.page);
            // A transcript that re-renders between lookup and scroll detaches the element; retry.
            await surface
              .first()
              .scrollIntoViewIfNeeded()
              .catch(() => surface.first().scrollIntoViewIfNeeded());
            await shoot(s.page, feature.id, feature.id, testInfo);
            await checkReflow(s.page, {
              feature: feature.id,
              surface,
              layers: chatLayers(s.page),
              allowEllipsis: cutFolders(s.page),
            });
          } finally {
            await close(s);
            await mock.dispose();
          }
        });
      }
    }
  });
}
