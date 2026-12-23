import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Locator } from '@playwright/test';
import {
  agentId,
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  send,
  startChat,
  waitForAnswer,
} from './helpers';

/**
 * One tool payload panel for both kinds of chat. A native agent's call whose output the server cut
 * into a preview, and a remote session's fence that previews the same call, must draw the same
 * panel — the same elements in the same order and the same words — and one `Load full` control
 * must read the whole call back on both sides.
 *
 * The native chat runs first and is the source of truth: the fence is seeded with the arguments
 * text, the preview and the whole output the native page itself printed, so any difference left
 * is the two renderers', not two different fixtures'.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const TITLE = 'Read workspace notes';
const RAW_ID = 'read_notes_mcp_cad';
const CALL_ID = 'call_read_notes_1';
const FIRST = 'release note 01';
const LAST = 'release note 48';
const MIDDLE = 'release note 24';

/** Every element's tag and testid in order — the panel's shape without its words. */
const skeleton = (root: Locator) =>
  root.evaluate((node) => {
    const out: string[] = [];
    const walk = (el: Element, depth: number) => {
      const testid = el.getAttribute('data-testid');
      out.push(`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${testid ? `[${testid}]` : ''}`);
      for (const child of Array.from(el.children)) {
        walk(child, depth + 1);
      }
    };
    walk(node, 0);
    return out;
  });

/** The panel's words, whitespace collapsed. */
const words = (root: Locator) =>
  root.evaluate((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim());

/** A row's own toggle, pressed open. The panel is the row's sibling, not its child, so each
 *  caller looks the panel up in its own scope. */
async function openRow(row: Locator): Promise<void> {
  const toggle = row.getByRole('button').first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
}

async function resetMock() {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.dispose();
}

test.afterAll(resetMock);

/** The native call, its preview and its whole output, as the page printed them. */
async function nativeCall(browser: Browser) {
  const native = await open(browser, 'alex', {
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const cad = await agentId(native, 'CAD designer');
  await startChat(native, 'e2e-long-output read the release notes', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  const row = native.page.getByTestId('tool-call').filter({ hasText: TITLE }).first();
  await expect(row, 'the collapsed row names the tool by the catalogue title').toBeVisible();
  expect(await row.innerText(), 'the raw id stays out of the row').not.toContain(RAW_ID);
  expect(
    await row.getByRole('button').first().getAttribute('aria-expanded'),
    'a fresh native row starts collapsed',
  ).toBe('false');

  await openRow(row);
  const panel = native.page.getByTestId('tool-payload').first();
  await expect(panel, 'the cut output draws the shared panel').toBeVisible();
  const args = panel.getByTestId('tool-payload-args-text');
  const out = panel.getByTestId('tool-payload-output-text');
  await expect(args).toContainText('notes/release-notes.md');
  await expect(out, 'the head of the call survived the cut').toContainText(FIRST);
  await expect(out, 'so did its tail').toContainText(LAST);
  await expect(out, 'and the middle is gone').not.toContainText(MIDDLE);

  const preview = {
    args: await args.evaluate((el) => el.textContent ?? ''),
    output: await out.evaluate((el) => el.textContent ?? ''),
    size: await panel.getByTestId('tool-payload-output-size').innerText(),
    load: await panel.getByTestId('tool-payload-load-full').innerText(),
    skeleton: await skeleton(panel),
    words: await words(panel),
  };
  expect(preview.load, 'the control names the whole by the size the part reports').toBe(
    `Load full (${preview.size})`,
  );

  await panel.getByTestId('tool-payload-load-full').click();
  const wholePre = native.page.locator('pre').filter({ hasText: MIDDLE }).first();
  await expect(wholePre, 'the whole call replaces the preview').toBeVisible({ timeout: 15_000 });
  const whole = await wholePre.evaluate((el) => el.textContent ?? '');
  expect(whole).toContain(FIRST);
  expect(whole).toContain(LAST);
  await expect(panel, 'the preview panel gave way to the stored call').toHaveCount(0);

  // The whole output copies as plain text on the native side too.
  await native.page.getByRole('button', { name: 'Copy', exact: true }).first().click();
  expect(await native.page.evaluate(() => navigator.clipboard.readText())).toBe(whole);

  return { native, preview, whole };
}

/** A letibot chat whose fence previews the same call, with the whole behind the same id. */
async function letibotCall(
  browser: Browser,
  call: { args: string; preview: string; whole: string },
) {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  const argsBytes = Buffer.byteLength(call.args, 'utf8');
  const outputBytes = Buffer.byteLength(call.whole, 'utf8');
  await mock.post('/_mock/head/tool', {
    data: {
      version: 2,
      id: CALL_ID,
      name: 'read',
      target: 'notes/release-notes.md',
      outcome: 'ok',
      summary: FIRST,
      output: call.preview,
      args: call.args,
      args_bytes: argsBytes,
      args_truncated: false,
      output_bytes: outputBytes,
      output_truncated: true,
    },
  });
  await mock.post('/_mock/head/tool-full', {
    data: {
      version: 1,
      id: CALL_ID,
      name: 'read',
      target: 'notes/release-notes.md',
      outcome: 'ok',
      args: call.args,
      args_bytes: argsBytes,
      args_truncated: false,
      output: call.whole,
      output_bytes: outputBytes,
      full: true,
    },
  });

  const s = await open(browser, 'alex', { permissions: ['clipboard-read', 'clipboard-write'] });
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
  return s;
}

test('a native cut output and a remote fence draw the same payload panel', async ({ browser }) => {
  await resetMock();
  const { native, preview, whole } = await nativeCall(browser);
  try {
    const s = await letibotCall(browser, {
      args: preview.args,
      preview: preview.output,
      whole,
    });
    try {
      const remote = s.page.getByTestId('letibot-tool').first();
      await expect(remote, 'the remote row is there').toBeVisible();
      expect(
        await remote
          .getByTestId('tool-call')
          .getByRole('button')
          .first()
          .getAttribute('aria-expanded'),
        'a fresh remote row starts collapsed, as the native one did',
      ).toBe('false');
      await expect(remote, 'the remote row names no raw id').not.toContainText(RAW_ID);

      await openRow(remote);
      const panel = remote.getByTestId('tool-payload');
      await expect(panel.getByTestId('tool-payload-args-text')).toHaveText(preview.args);
      await expect(panel.getByTestId('tool-payload-output-text')).toHaveText(preview.output);
      await expect(panel.getByTestId('tool-payload-output-size')).toHaveText(preview.size);
      await expect(panel.getByTestId('tool-payload-load-full')).toHaveText(preview.load);

      // Same elements in the same order, and the same words: one panel, two kinds of chat.
      expect(await skeleton(panel), 'the panel is the same elements').toEqual(preview.skeleton);
      expect(await words(panel), 'the panel says the same words').toBe(preview.words);

      // Nothing hands out a preview as if it were the whole: copy waits for the read.
      await expect(panel.getByTestId('tool-payload-output-copy')).toBeDisabled();

      await panel.getByTestId('tool-payload-load-full').click();
      const out = panel.getByTestId('tool-payload-output-text');
      await expect(out, 'Load full reads the whole call by its id').toHaveText(whole, {
        timeout: 15_000,
      });
      await expect(panel.getByTestId('tool-payload-load-full')).toHaveCount(0);
      // The one thing the loaded panel is missing is the control that read it: its own wrapper
      // div, the button and its span are the last three lines of the preview's shape.
      expect(await skeleton(panel), 'the loaded panel keeps its shape').toEqual(
        preview.skeleton.slice(0, -3),
      );

      // The whole copies as plain text once it is on screen.
      await panel.getByTestId('tool-payload-output-copy').click();
      expect(await s.page.evaluate(() => navigator.clipboard.readText())).toBe(whole);

      // And the native row's panel was replaced by the stored call it read, not left as a preview.
      await expect(native.page.getByTestId('tool-payload')).toHaveCount(0);
      await expectAlive(s);
      await expectAlive(native);
    } finally {
      await close(s);
    }
  } finally {
    await close(native);
  }
});

test('two calls in a row are one native group line, and its body is the per-call rows', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  const s = await open(browser, 'alex');
  try {
    const key = await s.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
    await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await send(s.page, 'e2e-two-tools');
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(s.page);
    await waitForAnswer(s, id, 'Both calls are done');
    await openChat(s, id);

    // The run is native's group: one line, folded, naming the calls by their titles.
    const group = s.page.locator('[data-fold-root]').first();
    await expect(group, 'the run is one group').toBeVisible();
    const header = group.getByRole('button').first();
    await expect(header, 'a settled run starts folded, as native does').toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const line = (await group.innerText()).replace(/\s+/g, ' ').trim();
    expect(line, 'the header says how many actions ran').toContain('Ran 2 actions');
    expect(line, 'and names them by their titles').toContain('Read, Edit');
    expect(line, 'never a raw id').not.toMatch(/call_|_mcp_|letibot-call/);
    await expect(group.getByTestId('tool-payload'), 'nothing is open unasked').toHaveCount(0);

    // One tap opens the run, and its body is our per-call rows, each still its own disclosure.
    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    const rows = group.getByTestId('letibot-tool');
    await expect(rows).toHaveCount(2);
    for (const row of await rows.all()) {
      await expect(row.getByTestId('tool-call').first()).toBeVisible();
    }
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});
