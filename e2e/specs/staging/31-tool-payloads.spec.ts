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
  PASSWORD,
  send,
  USERS,
  waitForAnswer,
} from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Tool payloads: a tool row expands to what the call was sent and what it returned, folded where
 * it is long, with "Load full" reading the whole call through the fork's own route. head-api's
 * goldens are the answers a call it cannot read gets: a spilled file that is gone, and a call id
 * the session does not hold. Every surface then goes through the reflow gate at every viewport in
 * both themes, each pairing its own test.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const FIXTURES = path.resolve(__dirname, '../../staging/mock/fixtures/head_api');
/** Arguments lines a row shows before the rest waits behind its control (ToolPayload's COLLAPSED_ARG_LINES). */
const COLLAPSED_ARG_LINES = 8;
const DEEP_PATH = 'packages/client/src/components/Chat/Messages/Content/LetibotMessage.tsx';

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

type Payload = {
  version: number;
  id: string;
  name: string;
  target: string;
  outcome: string;
  args: Record<string, unknown> | string;
  args_bytes: number;
  args_truncated: boolean;
  output: string;
  output_bytes: number;
  full: boolean;
  spill?: string;
};

/** A head-api golden as `(status, body)`: line 1 is `HTTP/1.1 <status>`, the rest the body. */
function golden(name: string): {
  status: number;
  body: Payload | { error: { code: string; message: string } };
} {
  const [status, body] = fs.readFileSync(path.join(FIXTURES, name), 'utf8').split('\n');
  return { status: Number(status.split(' ')[1]), body: JSON.parse(body) };
}

const SPILL_GOLDEN = golden('tool-missing-spill-200.json') as { status: number; body: Payload };
const NO_CALL_GOLDEN = golden('tool-404-no-call.json') as {
  status: number;
  body: { error: { code: string; message: string } };
};

/** The fence of a call whose output spilled and whose arguments were cut past what a fence carries. */
const SPILLED_FENCE = {
  version: 2,
  id: 'call_read_spilled',
  name: 'read',
  target: 'big.txt',
  outcome: 'ok',
  summary: '1| xxxxx',
  output: '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n',
  args: '{"path":"big.txt","from":1,"to":4000',
  args_bytes: 2043,
  args_truncated: true,
  output_bytes: 10900,
  output_truncated: true,
  spill: '407e653df54b025f',
};

/** Arguments with more lines than the panel shows at once: twelve keys, fourteen lines pretty. */
const LONG_ARGS = Object.fromEntries([
  ['path', DEEP_PATH],
  ['from', 1],
  ['to', 4000],
  ...Array.from({ length: 9 }, (_, i) => [
    `note_${i + 1}`,
    `line ${i + 1} of the call's arguments`,
  ]),
]);
const LONG_FENCE = {
  version: 2,
  id: 'call_cut_args',
  name: 'bash',
  target: 'packages/client',
  outcome: 'ok',
  summary: '412 passed',
  output: '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n',
  args: LONG_ARGS,
  args_bytes: 512,
  args_truncated: false,
  output_bytes: 10900,
  output_truncated: true,
  spill: 'a1b2c3d4e5f60718',
};
/** The whole call the payload route answers for that fence: every line of the output it kept. */
const LONG_WHOLE = {
  version: 1,
  id: 'call_cut_args',
  name: 'bash',
  target: 'packages/client',
  outcome: 'ok',
  args: LONG_ARGS,
  args_bytes: 512,
  args_truncated: false,
  output: '412 passed in 3.1s\n  3 tests, 0 failed\n',
  output_bytes: 10900,
  full: true,
};

/** A fence whose call id no session holds: the route answers head-api's `no_call` golden. */
const UNKNOWN_FENCE = {
  version: 2,
  id: 'call_read_elses',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: '1| 412 passed',
  output: '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n',
  args: { path: 'notes.txt' },
  args_bytes: 20,
  args_truncated: false,
  output_bytes: 10900,
  output_truncated: true,
  spill: 'c3d4e5f60718293a',
};

/** An edit row: its files are the diff cards under it, and its arguments are still the panel's. */
const EDIT_FENCE = {
  version: 2,
  id: 'call_edit_payload',
  name: 'edit',
  target: DEEP_PATH,
  outcome: 'ok',
  summary: '1 file',
  output: '',
  args: { path: DEEP_PATH, old: 'line 10 of the file', new: 'line 13 of the file' },
  args_bytes: 96,
  args_truncated: false,
  output_bytes: 0,
  output_truncated: false,
  edits: [
    {
      path: DEEP_PATH,
      created: false,
      added: 1,
      removed: 1,
      truncated: false,
      hunks: [
        {
          old_start: 10,
          old_lines: 2,
          new_start: 10,
          new_lines: 2,
          lines: [
            { op: 'context', old: 10, new: 10, text: 'const a = 1;' },
            { op: 'del', old: 11, new: null, text: 'const b = 2;' },
            { op: 'add', old: null, new: 11, text: 'const b = 3;' },
          ],
        },
      ],
    },
  ],
};

type Seats = { spilled: string; long: string; unknown: string; edit: string };

const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const dock = (page: Page) => page.getByTestId('letibot-card-dock');
const island = (page: Page) => page.getByTestId('letibot-card-island');
const chatLayers = (page: Page) => [header(page), island(page), dock(page), composer(page)];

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
 * Open the row's panel: the host's own disclosure, the way a reader opens any tool row. The
 * setting that opens every row at mount is off by default, so a spec that reads the panel asks.
 * The panel grows out of a transition, so the spec waits for its box to stop moving before it
 * reads or presses anything inside it.
 */
async function expandPanel(page: Page): Promise<Locator> {
  const tool = page.getByTestId('letibot-tool').first();
  const payload = tool.getByTestId('letibot-tool-payload');
  if (!(await payload.isVisible().catch(() => false))) {
    await tool.getByTestId('tool-call').click();
  }
  await expect(payload).toBeVisible();
  await settled(page, payload);
  return payload;
}

/** Wait until an element's box stops moving: a press while it grows lands elsewhere. */
async function settled(page: Page, target: Locator): Promise<void> {
  let last = '';
  for (let i = 0; i < 25; i += 1) {
    const box = JSON.stringify(await target.boundingBox());
    if (box === last) {
      return;
    }
    last = box;
    await page.waitForTimeout(50);
  }
}

/** Press a control until what it asks for lands: a press a re-render swallowed is pressed again. */
async function pressUntil(page: Page, testId: string, landed: Locator): Promise<void> {
  const button = page.getByTestId(testId);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await button.click();
    const there = await landed
      .waitFor({ state: 'visible', timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    if (there) {
      return;
    }
  }
  await expect(landed).toBeVisible();
}

/** Load the whole call from the arguments' own control, and wait for the answer to land. */
async function loadFullFromArgs(page: Page) {
  await pressUntil(page, 'letibot-tool-args-load-full', page.getByTestId('letibot-tool-gone'));
}

const FEATURES: Feature[] = [
  {
    id: 'payload-spilled',
    chat: 'spilled',
    surface: (page) => page.getByTestId('letibot-tool-payload').first(),
  },
  {
    id: 'payload-loaded',
    chat: 'spilled',
    arrange: async (page) => {
      await loadFullFromArgs(page);
    },
    surface: (page) => page.getByTestId('letibot-tool-payload').first(),
  },
  {
    id: 'payload-args-folded',
    chat: 'long',
    surface: (page) => page.getByTestId('letibot-tool-payload').first(),
  },
  {
    id: 'payload-args-all',
    chat: 'long',
    arrange: async (page) => {
      await page.getByTestId('letibot-tool-args-show-all').click();
      await expect(page.getByTestId('letibot-tool-args-show-all')).toHaveCount(0);
    },
    surface: (page) => page.getByTestId('letibot-tool-payload').first(),
  },
  {
    id: 'payload-refused',
    chat: 'unknown',
    arrange: async (page) => {
      await pressUntil(
        page,
        'letibot-tool-output-load-full',
        page.getByTestId('letibot-tool-refusal'),
      );
    },
    surface: (page) => page.getByTestId('letibot-tool-payload').first(),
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
const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'payloads-seats.json');
let seats: Seats | null = null;

test.beforeAll(async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as Seats) ?? null)
    : null;
  const existing: APIResponse[] = saved
    ? await Promise.all(Object.values(saved).map((id) => api.get(`/api/convos/${id}`)))
    : [];
  if (saved && existing.length === 4 && existing.every((res) => res.ok())) {
    seats = saved;
    return;
  }
  await letibotKey(api);
  const made = {} as Seats;
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');

  /** The reply's tool fence is the mock's, so the opener "1" (no card) carries the seeded call. */
  const seedChat = async (key: keyof Seats, fence: unknown, whole?: unknown) => {
    await reset(mock);
    await mock.post('/_mock/head/tool', { data: fence });
    if (whole) {
      await mock.post('/_mock/head/tool-full', { data: whole });
    }
    made[key] = await letibotChat(
      s,
      `payload ${key} e2e`,
      '1',
      'The session continues with postgres',
    );
  };

  await seedChat('spilled', SPILLED_FENCE);
  await seedChat('long', LONG_FENCE, LONG_WHOLE);
  await seedChat('unknown', UNKNOWN_FENCE);
  await seedChat('edit', EDIT_FENCE);

  await reset(mock);
  seats = made;
  fs.writeFileSync(SEATS_FILE, JSON.stringify(seats));
  await close(s);
});

test('a spilled call shows its preview, and Load full answers what head-api kept', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  const s = await open(browser, 'alex', { permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    await openChat(s, seats!.spilled);
    const payload = await expandPanel(s.page);

    // The fence's own preview: the arguments as the bounded raw text, and the output it kept.
    const args = payload.getByTestId('letibot-tool-args-text');
    await expect(args).toHaveText(SPILLED_FENCE.args);
    await expect(payload.getByTestId('letibot-tool-args-size')).toHaveText('2 KB');
    await expect(payload.getByTestId('letibot-tool-output-text')).toHaveText(SPILLED_FENCE.output);
    await expect(payload.getByTestId('letibot-tool-output-size')).toHaveText('11 KB');
    // Both halves were cut, so both offer the read; nothing is loaded yet.
    await expect(payload.getByTestId('letibot-tool-args-load-full')).toBeVisible();
    await expect(payload.getByTestId('letibot-tool-output-load-full')).toBeVisible();
    await expect(payload.getByTestId('letibot-tool-gone')).toHaveCount(0);

    await pressUntil(
      s.page,
      'letibot-tool-args-load-full',
      s.page.getByTestId('letibot-tool-gone'),
    );
    // The golden is the answer: its whole output, its arguments as the object, and `full: false`.
    await expect(payload.getByTestId('letibot-tool-gone')).toBeVisible();
    await expect(payload.getByTestId('letibot-tool-args-text')).toHaveText(
      JSON.stringify(SPILL_GOLDEN.body.args, null, 2),
    );
    await expect(payload.getByTestId('letibot-tool-args-size')).toHaveText('18 B');
    await expect(payload.getByTestId('letibot-tool-output-text')).toHaveText(
      (SPILL_GOLDEN.body as Payload).output,
    );
    await expect(payload.getByTestId('letibot-tool-output-size')).toHaveText('11 KB');
    await expect(payload.getByTestId('letibot-tool-gone')).toHaveText(
      'The spilled output is gone; this is what the row kept',
    );
    await expect(payload.getByTestId('letibot-tool-args-load-full')).toHaveCount(0);
    await expect(payload.getByTestId('letibot-tool-output-load-full')).toHaveCount(0);

    // The whole output copies as plain text.
    await payload.getByTestId('letibot-tool-output-copy').click();
    const copied = await s.page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe((SPILL_GOLDEN.body as Payload).output);
    await expect(payload.getByTestId('letibot-tool-output-copy')).toHaveAttribute(
      'aria-label',
      'Copied',
    );
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('long arguments fold at eight lines, and Load full answers the whole call', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  // A reset puts the mock back to its defaults, and a seeded whole call is not one of them.
  await mock.post('/_mock/head/tool-full', { data: LONG_WHOLE });
  const s = await open(browser, 'alex');
  try {
    await openChat(s, seats!.long);
    const payload = await expandPanel(s.page);
    const args = payload.getByTestId('letibot-tool-args-text');
    const lines = JSON.stringify(LONG_ARGS, null, 2).split('\n');
    expect(lines.length).toBeGreaterThan(COLLAPSED_ARG_LINES);

    await expect(args).toHaveText(lines.slice(0, COLLAPSED_ARG_LINES).join('\n'));
    const showAll = payload.getByTestId('letibot-tool-args-show-all');
    await expect(showAll).toHaveText(`Show all ${lines.length} lines`);
    await showAll.click();
    await expect(args).toHaveText(lines.join('\n'));
    await expect(showAll).toHaveCount(0);

    // The output was cut; the seeded whole call answers with every line it kept.
    await expect(payload.getByTestId('letibot-tool-output-load-full')).toBeVisible();
    await pressUntil(
      s.page,
      'letibot-tool-output-load-full',
      payload.getByTestId('letibot-tool-output-text').filter({ hasText: '412 passed in 3.1s' }),
    );
    await expect(payload.getByTestId('letibot-tool-output-text')).toHaveText(LONG_WHOLE.output);
    await expect(payload.getByTestId('letibot-tool-output-load-full')).toHaveCount(0);
    // The whole call is whole: no spill note.
    await expect(payload.getByTestId('letibot-tool-gone')).toHaveCount(0);
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('a call the session does not hold is one refusal line, and the preview stays', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  const s = await open(browser, 'alex');
  try {
    await openChat(s, seats!.unknown);
    const payload = await expandPanel(s.page);
    const load = payload.getByTestId('letibot-tool-output-load-full');
    await expect(load).toBeVisible();
    await pressUntil(
      s.page,
      'letibot-tool-output-load-full',
      payload.getByTestId('letibot-tool-refusal'),
    );

    // head-api's own sentence, not a status line: the golden is what the route relayed.
    const refusal = payload.getByTestId('letibot-tool-refusal');
    await expect(refusal).toHaveText(NO_CALL_GOLDEN.body.error.message);
    await expect(refusal).toContainText('holds no tool call `call_read_elses`');
    await expect(refusal).toHaveAttribute('role', 'alert');
    // What the fence kept is still on screen, and the control can be pressed again.
    await expect(payload.getByTestId('letibot-tool-output-text')).toHaveText(UNKNOWN_FENCE.output);
    await expect(load).toBeEnabled();
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('an edit row keeps its diff cards and shows its arguments, not its output', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await reset(mock);
  const s = await open(browser, 'alex');
  try {
    await openChat(s, seats!.edit);
    const tool = s.page.getByTestId('letibot-tool').first();
    const payload = await expandPanel(s.page);
    await expect(payload.getByTestId('letibot-tool-args-text')).toHaveText(
      JSON.stringify(EDIT_FENCE.args, null, 2),
    );
    // An edit's files are the cards under the row; the raw output would say it twice.
    await expect(payload.getByTestId('letibot-tool-output')).toHaveCount(0);
    const cards = tool.getByTestId('letibot-diff');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toHaveAttribute('data-file-path', DEEP_PATH);
    await expect(cards.first().getByTestId('letibot-diff-hunk')).toHaveText('@@ -10,2 +10,2 @@');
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
            await expandPanel(s.page);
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
