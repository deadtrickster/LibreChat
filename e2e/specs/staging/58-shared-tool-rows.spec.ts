import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import {
  agentId,
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  openChat,
  openToolGroups,
  send,
  startChat,
  waitForAnswer,
} from './helpers';

/**
 * The shared row: a remote session's tool fence comes out of the server already mapped to a
 * `tool_call` part, and the page draws it with the same row a native agent's own call gets. The
 * native CAD agent and a letibot chat carrying the same call must produce the same row: the same
 * elements in the same order and the same words, with no fence left in the message body.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
/** The head's own MCP id, and the native key the mapper bridges it to. */
const CAD_HEAD_ID = 'mcp__cad__render_scad';
const CAD_TOOL = 'render_scad_mcp_cad';
const CAD_LABEL = 'Render CAD model';

/** The fence a remote head writes for the call the native CAD agent makes. */
const CAD_FENCE = {
  version: 2,
  id: 'call_shared_1',
  name: CAD_HEAD_ID,
  target: 'e2e-cube',
  outcome: 'ok',
  summary: 'rendered e2e-cube',
  output: 'rendered e2e-cube\n',
  args: { source: 'cube 20 mm', name: 'e2e-cube' },
  args_bytes: 48,
  args_truncated: false,
  output_bytes: 18,
  output_truncated: false,
};

const READ_FENCE = {
  version: 2,
  id: 'call_shared_2',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: 'read notes.txt',
  output: 'hello from notes\n',
  args: { path: 'notes.txt' },
  args_bytes: 23,
  args_truncated: false,
  output_bytes: 17,
  output_truncated: false,
};

/** The CAD call as head-api reports a measured one: when it started and how long it ran. A file
 *  read draws no duration in either chat kind, so the timed call is one the generic row draws. */
const TIMED_CAD_FENCE = {
  ...CAD_FENCE,
  id: 'call_shared_3',
  started_ms: 1_766_000_000_000,
  duration_ms: 2_400,
};

async function resetMock() {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.dispose();
}

test.afterAll(resetMock);

/** A measured time on a row: the command clock, or the call's duration beside the chevron. A
 *  native call shows its duration once it ran 50 ms or more, so it comes and goes with load. */
const TIMER = '[data-testid="command-time"], .tabular-nums';

/** The row's skeleton: every element's tag and testid in order, without the measured timer. */
const skeleton = (row: Locator) =>
  row.evaluate((root, timer) => {
    const out: string[] = [];
    const walk = (node: Element, depth: number) => {
      const testid = node.getAttribute('data-testid');
      if (node.matches(timer)) {
        return;
      }
      out.push(`${'  '.repeat(depth)}${node.tagName.toLowerCase()}${testid ? `[${testid}]` : ''}`);
      for (const child of Array.from(node.children)) {
        walk(child, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  }, TIMER);

/** The row's words with the timer cut out: a remote call reports no duration to measure. */
const words = (row: Locator) =>
  row.evaluate((root, timer) => {
    const clone = root.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(timer).forEach((el) => el.remove());
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
  }, TIMER);

/** A letibot seat with the stored key, sent one opener; resolves the chat it made. */
async function letibotTurn(browser: Browser, fence: Record<string, unknown>) {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/tool', { data: fence });
  const s = await open(browser, 'alex');
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, '1');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, 'The session continues with');
  await openChat(s, id);
  await mock.dispose();
  return { s, id };
}

/** A letibot seat with the stored key, sent one opener the mock answers itself. */
async function letibotReply(browser: Browser, opener: string, until: string) {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  const s = await open(browser, 'alex');
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, opener);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, until);
  await openChat(s, id);
  await mock.dispose();
  return { s, id };
}

/** Open the one row's panel by its own button (the panel body is mounted either way). */
async function openRow(page: Page, row: Locator) {
  const button = row.getByRole('button').first();
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Every indicator the latest assistant turn wears while its text streams, read every 10 ms and
 * collected as one line per change. Installed before the prompt is sent: a turn's indicators are
 * only on screen while it runs.
 */
async function runningMarks(page: Page, prompt: string) {
  await page.evaluate(() => {
    const w = window as unknown as { __marks?: string[]; __timer?: number };
    w.__marks = [];
    w.__timer = window.setInterval(() => {
      const turn = [...document.querySelectorAll('.agent-turn')].pop();
      const body = turn?.querySelector('[data-testid="message-body"]');
      if (!turn || !body) return;
      if (!document.querySelector('[data-testid="stop-generation-button"]')) return;
      if ((body.textContent ?? '').trim().length === 0) return;
      const marks = [
        body.querySelector('.submitting') ? 'submitting' : '',
        body.querySelector('.result-thinking') ? 'thinking-dot' : '',
        body.querySelector('.result-streaming') ? 'streaming-cursor' : '',
        body.querySelector('[data-lc-fade]') ? 'fade' : '',
        turn.querySelector('[data-testid="stream-elapsed"]') ? 'elapsed' : '',
        body.querySelector('[data-testid="letibot-status"]') ? 'letibot-status' : '',
      ]
        .filter(Boolean)
        .sort()
        .join(' ');
      const seen = w.__marks!;
      if (seen[seen.length - 1] !== marks) seen.push(marks);
    }, 10);
  });
  await send(page, prompt);
  await expect
    .poll(
      async () =>
        page.evaluate(() => (window as unknown as { __marks?: string[] }).__marks?.length ?? 0),
      { timeout: 30_000, message: 'the running turn showed text with the stop button up' },
    )
    .toBeGreaterThan(0);
  return page.evaluate(() => {
    const w = window as unknown as { __marks?: string[]; __timer?: number };
    window.clearInterval(w.__timer);
    return w.__marks ?? [];
  });
}

/** A letibot-only indicator the turn must not draw: a status line, a timer or a cursor of its own. */
const OWN_INDICATOR = /status|timer|elapsed|cursor/;

/** No part of the page shows a fence: the tool came out of the server as a part. */
async function expectNoFence(page: Page) {
  expect(await page.getByTestId('letibot-tool').count(), 'no letibot row is drawn').toBe(0);
  const bodies = await messageBodies(page).allInnerTexts();
  expect(bodies.join('\n'), 'the message body copies no fence').not.toContain('```');
  expect(bodies.join('\n'), 'the message body names no letibot part').not.toContain('letibot-');
}

test('a remote tool call draws the same row as a native one', async ({ browser }) => {
  // The native call first: its row is the shape the mapped one has to match.
  const native = await open(browser, 'alex');
  const cad = await agentId(native, 'CAD designer');
  await startChat(native, 'e2e-cad make a 20 mm cube', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  const nativeRow = native.page.getByTestId('tool-call').filter({ hasText: CAD_LABEL }).first();
  await expect(nativeRow, 'the native agent draws its row').toBeVisible();
  const nativeShape = await skeleton(nativeRow);
  const nativeWords = await words(nativeRow);
  expect(nativeWords, 'the native row names the tool in words').toContain(CAD_LABEL);
  await close(native);

  const { s: alex, id } = await letibotTurn(browser, CAD_FENCE);
  const { page } = alex;
  try {
    const row = page.getByTestId('tool-call').first();
    await expect(row, 'the remote call draws a row').toBeVisible();
    expect(await skeleton(row), 'the row is the same set of elements').toEqual(nativeShape);
    // The mapped row draws its name-derived title first, then takes the advertised title from the
    // same catalog the native row took it from.
    await expect
      .poll(() => words(row), { message: 'the row refines to the name the native row shows' })
      .toBe(nativeWords);
    expect(await words(row), 'the row says the same words').toBe(nativeWords);
    await expectNoFence(page);

    // The panel is the call's own arguments and output, not a summary line.
    await openRow(page, row);
    const args = page.getByTestId('tool-payload-args-text').first();
    await expect(args, 'the panel shows the arguments the fence carried').toContainText(
      '"name": "e2e-cube"',
    );
    await expect(args, 'no verdict is printed as an argument').not.toContainText('intent');
    await expect(args, 'no outcome is printed as an argument').not.toContainText('· ok');
    const output = page.getByTestId('tool-payload-output-text').first();
    await expect(output, 'the panel shows what the call returned').toContainText(
      'rendered e2e-cube',
    );

    // The stored message is parts: one tool_call carrying the fence's own arguments.
    const res = await alex.api.get(`/api/messages/${id}`);
    const saved = (await res.json()) as Array<{
      isCreatedByUser?: boolean;
      text?: string;
      content?: Array<{ type: string; text?: string; tool_call?: Record<string, unknown> }>;
    }>;
    const texts = saved
      .map((m) => [m.text ?? '', ...(m.content ?? []).map((part) => part.text ?? '')].join('\n'))
      .join('\n');
    expect(texts, 'the saved text carries no fence').not.toContain('letibot-tool');
    expect(texts, 'the saved text carries no fence marker').not.toContain('```');
    const assistant = saved.find((m) => m.isCreatedByUser === false);
    const tool = assistant?.content?.find((part) => part.type === 'tool_call');
    expect(tool?.tool_call?.name, 'the stored part names the same tool').toBe(CAD_TOOL);
    expect(tool?.tool_call?.args, 'the stored part carries the fence args').toEqual(CAD_FENCE.args);
    expect(tool?.tool_call, 'no intent is invented').not.toHaveProperty('intent');

    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});

test('a remote read draws the shared file row', async ({ browser }) => {
  const { s: alex } = await letibotTurn(browser, READ_FENCE);
  const { page } = alex;
  try {
    const row = page.getByTestId('tool-call').first();
    await expect(row, 'the read draws the shared file row').toBeVisible();
    const collapsed = (await words(row)).toLowerCase();
    expect(collapsed, 'the row names the file it read').toContain('notes.txt');
    await expectNoFence(page);

    await openRow(page, row);
    await expect(page.getByTestId('tool-payload-args-text').first()).toContainText(
      '"path": "notes.txt"',
    );
    await expect(page.getByTestId('tool-payload-output-text').first()).toContainText(
      'hello from notes',
    );
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});

test('a remote call head-api timed shows its duration as a native row does', async ({
  browser,
}) => {
  const { s: alex, id } = await letibotTurn(browser, TIMED_CAD_FENCE);
  const { page } = alex;
  try {
    const row = page.getByTestId('tool-call').first();
    await expect(row, 'the timed call draws its row').toBeVisible();
    await expect(row, 'the row says how long the call ran').toContainText(/2\.4\s?s/);

    const res = await alex.api.get(`/api/messages/${id}`);
    const saved = (await res.json()) as Array<{
      isCreatedByUser?: boolean;
      content?: Array<{ type: string; tool_call?: Record<string, unknown> }>;
    }>;
    const assistant = saved.find((m) => m.isCreatedByUser === false);
    const tool = assistant?.content?.find((part) => part.type === 'tool_call');
    expect(tool?.tool_call, 'the stored part keeps the measured duration').toMatchObject({
      runStepDurationMs: 2_400,
      runStepClosedAt: 1_766_000_002_400,
    });
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});

/**
 * Running and done are the native turn's own indicators. The same stream of text is read in a
 * native chat and in a letibot chat while it runs: the letibot turn wears the same marks (the
 * submitting text with its fade, the elapsed footer) and draws no status line, timer or cursor of
 * its own. Stopped, it ends the native way and draws none of those either.
 */
test('a letibot turn runs and ends on the native indicators, and none of its own', async ({
  browser,
}) => {
  // The native turn first: its marks are the ones the letibot turn has to wear.
  const native = await open(browser, 'alex');
  await native.page.goto('/c/new?endpoint=Mock&model=mock-chat');
  await expect(native.page.getByTestId('text-input')).toBeVisible();
  const nativeMarks = await runningMarks(native.page, 'probe the native running indicator');
  const nativeRunning = nativeMarks[nativeMarks.length - 1];
  expect(nativeRunning, 'the native turn is submitting with text on screen').toContain(
    'submitting',
  );
  await expect(native.page.getByTestId('stop-generation-button')).toHaveCount(0);
  await close(native);

  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  const s = await open(browser, 'alex');
  const { page } = s;
  try {
    const key = await s.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();

    const marks = await runningMarks(page, 'e2e-slow: read every page of the notes');
    expect(marks[marks.length - 1], 'the letibot turn wears the native marks').toBe(nativeRunning);
    await expect(page.getByTestId('letibot-status'), 'no status line of its own').toHaveCount(0);

    // Stopped: the turn ends the native way, and no letibot indicator is left in it.
    await page.getByTestId('stop-generation-button').click();
    await expect(page.getByTestId('stop-generation-button')).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByTestId('letibot-status')).toHaveCount(0);
    await expect(page.locator('.agent-turn .submitting')).toHaveCount(0);
    const own = await page.evaluate(() =>
      [...document.querySelectorAll('.agent-turn [data-testid^="letibot-"]')].map(
        (el) => el.getAttribute('data-testid') ?? '',
      ),
    );
    expect(
      own.filter((id) => OWN_INDICATOR.test(id)),
      'no letibot status line, timer or cursor of its own',
    ).toEqual([]);
    await expectAlive(s);
  } finally {
    await close(s);
    await mock.dispose();
  }
});

/**
 * A run of consecutive tool calls is one folded group row, not one row per call: the native chat
 * folds its own run of three calls, and a letibot turn's three fences in a row must draw the same
 * group row — the same elements and the same words — with no row stacked under it until opened.
 * The group's header is compared, not its whole root: a native CAD result carries file attachments
 * (the run's files fold under the group) and a remote fence attaches none.
 */
test('a letibot run of calls folds into the same one group row as a native run', async ({
  browser,
}) => {
  const headerOf = (group: Locator) => group.locator('div').first();

  // The native run: three calls to the CAD agent's own tool in the one response.
  const native = await open(browser, 'alex');
  const cad = await agentId(native, 'CAD designer');
  await startChat(native, 'e2e-cad-run three parts', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  const nativeGroups = native.page.locator('[data-fold-root]');
  await expect(nativeGroups, 'the native run is one group row').toHaveCount(1);
  const nativeGroup = nativeGroups.first();
  const nativeButton = nativeGroup.locator('button').first();
  await expect(nativeButton, 'the native group names its count').toContainText('Ran 3 actions');
  await expect(nativeButton, 'a finished run folds').toHaveAttribute('aria-expanded', 'false');
  await expect(native.page.getByTestId('tool-call'), 'a folded run mounts no row').toHaveCount(0);
  await expect
    .poll(async () => words(headerOf(nativeGroup)), {
      message: 'the native group takes the advertised title from the catalog',
    })
    .toContain(CAD_LABEL);
  const nativeShape = await skeleton(headerOf(nativeGroup));
  const nativeWords = await words(headerOf(nativeGroup));
  await close(native);

  const { s: alex } = await letibotReply(browser, 'e2e-run-3 render three parts', 'Three parts');
  const { page } = alex;
  try {
    const groups = page.locator('[data-fold-root]');
    await expect(groups, 'the letibot run is one group row too').toHaveCount(1);
    const group = groups.first();
    const button = group.locator('button').first();
    await expect(button, 'the group names its count').toContainText('Ran 3 actions');
    await expect(button, 'the run folds').toHaveAttribute('aria-expanded', 'false');
    await expect
      .poll(() => words(headerOf(group)), {
        message: 'the mapped group names the tool as the native group does',
      })
      .toBe(nativeWords);
    expect(await skeleton(headerOf(group)), 'the group row is the native group row').toEqual(
      nativeShape,
    );
    expect(await words(headerOf(group)), 'the group row says what the native one says').toBe(
      nativeWords,
    );
    await expect(page.getByTestId('tool-call'), 'no row is stacked under the fold').toHaveCount(0);

    // Opened, the one group holds the run's three rows.
    await openToolGroups(page);
    await expect(page.getByTestId('tool-call')).toHaveCount(3);
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});
