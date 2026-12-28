import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import {
  agentId,
  close,
  conversationId,
  open,
  openChat,
  send,
  startChat,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * The chat's verbosity, the TUI's `/verbosity` ladder: conversation, read-edits, terse, normal,
 * loud, default normal. From terse up a run is one row per call with its payload folded; the
 * conversation rungs draw the messages, cards and notices, and read-edits adds each edit's diff.
 * A native run and a letibot run move alike. A letibot message saved before P2, its fences still in
 * the text, reads as the same parts.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
/** The conversation `seed-old-letibot.sh` writes for Alex: stored the way rc-31 stored a turn. */
const OLD_CHAT = '6f1d3e1a-5c3b-4a51-9a3e-0000000000a3';
const READ_FENCE = {
  version: 1,
  id: 'call_old_read',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: '1| 412 passed',
  output: '     1| 412 passed\n',
};

async function withKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function letibotReply(
  browser: Browser,
  opener: string,
  until: string,
  tool?: Record<string, unknown>,
) {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  if (tool) {
    await mock.post('/_mock/head/tool', { data: tool });
  }
  const s = await open(browser, 'alex');
  await withKey(s);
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

/** The chat's profile, picked from the header's own menu. */
async function pickLevel(page: Page, label: RegExp) {
  await page.getByTestId('verbosity-button').click();
  await page.getByRole('menuitemradio', { name: label }).click();
  await expect(page.getByRole('menuitemradio', { name: label })).toHaveCount(0);
}

/** One of the profile's switches, flipped from the same menu, which stays open for the next. */
async function flipSwitch(page: Page, label: RegExp) {
  await page.getByTestId('verbosity-button').click();
  await page.getByRole('menuitemcheckbox', { name: label }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitemcheckbox', { name: label })).toHaveCount(0);
}

/** What a level puts on screen: groups and their state, rows, open row panels, open thoughts. */
async function density(page: Page) {
  const groups = page.locator('[data-fold-root]');
  const headers = await groups.evaluateAll((roots) =>
    roots.map((root) => root.querySelector('button')?.getAttribute('aria-expanded') ?? ''),
  );
  const rows = page.getByTestId('tool-call');
  const rowButtons = await rows.evaluateAll((list) =>
    list.map((row) => row.querySelector('button')?.getAttribute('aria-expanded') ?? ''),
  );
  return {
    groups: headers,
    rows: rowButtons.length,
    openRows: rowButtons.filter((state) => state === 'true').length,
  };
}

/** A header's skeleton: every element's tag and testid, in order. */
const skeleton = (node: Locator) =>
  node.evaluate((root) => {
    const out: string[] = [];
    const walk = (el: Element, depth: number) => {
      const testid = el.getAttribute('data-testid');
      out.push(`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${testid ? `[${testid}]` : ''}`);
      for (const child of Array.from(el.children)) {
        walk(child, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  });

test('the default is normal: one row per call in a native and a letibot chat, and the ladder moves both alike', async ({
  browser,
}) => {
  const native = await open(browser, 'alex');
  const cad = await agentId(native, 'CAD designer');
  await startChat(native, 'e2e-cad-run three parts', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  const remote = await letibotReply(browser, 'e2e-run-3 render three parts', 'Three parts');
  try {
    const pages = [native.page, remote.s.page];
    for (const page of pages) {
      await expect(page.locator('[data-fold-root]')).toHaveCount(1);
      await expect(page.getByTestId('verbosity-button')).toHaveAttribute('data-level', 'normal');
    }
    const atNormal = await Promise.all(pages.map(density));
    expect(atNormal[0], 'normal: the run is one row per call, payloads folded').toEqual({
      groups: ['true'],
      rows: 3,
      openRows: 0,
    });
    expect(atNormal[1], 'the letibot run reads at the same density').toEqual(atNormal[0]);

    for (const page of pages) {
      await pickLevel(page, /^Conversation -/);
    }
    for (const page of pages) {
      await expect(page.locator('[data-fold-root]')).toHaveCount(0);
      await expect(page.getByTestId('tool-call')).toHaveCount(0);
    }

    for (const page of pages) {
      await pickLevel(page, /^Terse -/);
      await flipSwitch(page, /^Tool payloads open/);
    }
    for (const page of pages) {
      await expect.poll(async () => (await density(page)).openRows).toBe(3);
    }
    await expect(remote.s.page.getByTestId('tool-payload')).toHaveCount(3);

    // The set is the chat's own and outlives a reload; a set no profile names reads as custom.
    await openChat(remote.s, remote.id);
    await expect(remote.s.page.getByTestId('verbosity-button')).toHaveAttribute(
      'data-level',
      'custom',
    );
    await pickLevel(remote.s.page, /^Normal -/);
    await expect.poll(async () => (await density(remote.s.page)).openRows).toBe(0);
  } finally {
    await close(native);
    await close(remote.s);
  }
});

test('every row kind is drawn from the rung the TUI draws it', async ({ browser }) => {
  const { s } = await letibotReply(browser, 'e2e-every-row change the port', 'All rows drawn.');
  const { page } = s;
  const body = page.getByTestId('message-body').last();
  const count = async () => ({
    rows: await body.getByTestId('tool-call').count(),
    diffs: await body.getByTestId('file-diff').count(),
    files: await body.getByTestId('file-changes').count(),
    thoughts: await body.getByTestId('thought-preview').count(),
    notices: await body.getByTestId('notice').count(),
    // An edit's raw arguments: the diff is their readable form, so they show only with payloads open.
    editArgs: await body
      .getByTestId('tool-payload-args-text')
      .filter({ hasText: 'old_string' })
      .count(),
  });
  try {
    await expect(body).toContainText('All rows drawn.');

    await pickLevel(page, /^Conversation -/);
    await expect
      .poll(count)
      .toMatchObject({ rows: 0, diffs: 0, files: 0, thoughts: 0, notices: 1 });
    await expect(body).toContainText('Both files now agree on port 8080.');

    await pickLevel(page, /^Read edits -/);
    // An edit is its title and its diff: the arguments are the payload, open only at tools=open.
    await expect.poll(count).toMatchObject({ diffs: 3, files: 0, thoughts: 0, editArgs: 0 });
    await expect(body.getByText('cargo test -p config')).toHaveCount(0);

    await pickLevel(page, /^Terse -/);
    await expect.poll(count).toMatchObject({ diffs: 3, files: 1, thoughts: 0, editArgs: 0 });
    await expect(body.getByText(/cargo test -p config/).first()).toBeVisible();

    await pickLevel(page, /^Normal -/);
    await expect.poll(async () => (await count()).thoughts).toBeGreaterThan(0);
    await expect.poll(async () => (await count()).editArgs).toBe(0);

    await flipSwitch(page, /^Tool payloads open/);
    await expect.poll(async () => (await count()).editArgs).toBeGreaterThan(0);
  } finally {
    await close(s);
  }
});

test('a settled research run reads as one sentence behind a wrench, its thoughts by their first sentence', async ({
  browser,
}) => {
  const { s } = await letibotReply(browser, 'e2e-web-run the crs520', 'The CRS520 takes 16 units');
  const { page } = s;
  try {
    const group = page.locator('[data-fold-root]').first();
    const button = group.locator('button').first();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(button).toContainText('Searched the web 6 times and read 1 page');
    await expect(group.locator('svg.lucide-wrench').first()).toBeVisible();
    const headerWords = (await button.innerText()).replace(/\s+/g, ' ').trim();
    expect(headerWords, 'no list of tool names beside the sentence').not.toContain('·');

    // Six searches (the web-search row) and the page read (the shared tool row).
    const panel = group.getByTestId('tool-call-group-panel');
    // A search row says its sentence twice (its label and its status line): count the queries.
    const searches = new Set(await panel.getByText(/^Searched the web for "/).allInnerTexts());
    expect(searches.size).toBe(6);
    await expect(panel.getByTestId('tool-call')).toHaveCount(1);
    await expect(panel.getByTestId('tool-call')).toContainText('Read help.example.com/crs520');
    // Each thought sits where it was had, by its first sentence or its heading line.
    const previews = panel.getByTestId('thought-preview');
    await expect(previews).toHaveCount(3);
    await expect(previews.nth(0)).toHaveText(/Finding the switch manual/);
    await expect(previews.nth(1)).toHaveText(/Two results name a cluster guide\./);
    await expect(previews.nth(2)).toHaveText(/The guide page answers it\./);
    const words = (await panel.innerText()).replace(/\s+/g, ' ');
    expect(words, 'no row names a server').not.toMatch(/ in (Brave|Web|letibot)\b/);

    // The payload panel weighs what it shows.
    await flipSwitch(page, /^Tool payloads open/);
    const size = page.getByTestId('tool-payload-output-size').first();
    await expect(size).toBeVisible();
    await expect(size).not.toHaveText('0 B');
  } finally {
    await close(s);
  }
});

test('a letibot message saved before P2 renders through the same parts as a new turn', async ({
  browser,
}) => {
  const { s, id } = await letibotReply(browser, '1', 'The session continues with', READ_FENCE);
  const fresh = s.page;
  try {
    // A new turn on the same fence.
    const freshRow = fresh.getByTestId('tool-call').first();
    await expect(freshRow).toBeVisible();
    const freshShape = await skeleton(fresh.getByTestId('message-body').last());
    const freshWords = (await fresh.getByTestId('message-body').last().innerText()).trim();

    // The stored old-format message: same fence, kept raw in the message text.
    const raw = await s.api.get(`/api/messages/${OLD_CHAT}`);
    expect(raw.ok(), `old chat read: ${raw.status()}`).toBeTruthy();
    const read = (await raw.json()) as Array<{
      isCreatedByUser?: boolean;
      text?: string;
      content?: Array<{ type: string }>;
    }>;
    const reply = read.find((m) => m.isCreatedByUser === false);
    expect(reply?.text, 'the read hands over prose only').not.toContain('letibot-tool');
    expect(reply?.content?.map((part) => part.type)).toEqual(['text', 'tool_call', 'text']);

    await openChat(s, OLD_CHAT);
    const oldRow = fresh.getByTestId('tool-call').first();
    await expect(oldRow).toBeVisible();
    expect(await skeleton(fresh.getByTestId('message-body').last()), 'the same parts').toEqual(
      freshShape,
    );
    expect((await fresh.getByTestId('message-body').last().innerText()).trim()).toBe(freshWords);
    const bodies = await fresh.getByTestId('message-body').allInnerTexts();
    expect(bodies.join('\n')).not.toContain('```');
    expect(bodies.join('\n')).not.toContain('letibot:fallback');
    expect(id).not.toBe(OLD_CHAT);
  } finally {
    await close(s);
  }
});
