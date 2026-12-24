import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  MOCK_URL,
  open,
  send,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * S13: a letibot chat's selection is the session's, so the TUI and the chat show one selection.
 * The mock head-api keeps it as head-api does and stands in for the TUI: a write through its
 * control route is pushed to the chat by notify, as a TUI write is. The mock draws
 * `graph TD  Start[e2e start] --> Check{ok?} ...` for an `e2e-mermaid` prompt.
 */

const SESSION = 'e2e-session@staging';
const MOCK_SELECTION = `/_mock/head/selection/${encodeURIComponent(SESSION)}`;

type Entry = {
  ref: { type: string; container: Record<string, unknown>; version: number; path: string };
  kind: string;
  label: string;
};
type HeadSelection = { rev: number; entries: Entry[]; attached: boolean };

const node = (page: Page, id: string) => page.locator(`[data-sel-path="node/${id}"]`).first();

async function letibotKey(session: Session) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function diagramChat(s: Session): Promise<string> {
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, 'draw the flow e2e-mermaid');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, 'e2e start');
  await expect(s.page.getByRole('img', { name: 'Mermaid diagram' }).first()).toBeVisible({
    timeout: 45_000,
  });
  return id;
}

async function headSelection(mock: APIRequestContext): Promise<HeadSelection> {
  return (await mock.get(MOCK_SELECTION)).json();
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content.map((part) => (part as { text?: string }).text ?? '').join('\n');
}

/** The last prompt the head received that contains `marker`. */
async function receivedPrompt(mock: APIRequestContext, marker: string): Promise<string> {
  const log: {
    method: string;
    path: string;
    body?: { messages?: { role: string; content: unknown }[] };
  }[] = await (await mock.get('/_log')).json();
  const texts = log
    .filter((row) => row.method === 'POST' && row.path === '/head/v1/chat/completions')
    .map((row) => {
      const users = (row.body?.messages ?? []).filter((m) => m.role === 'user');
      return textOf(users[users.length - 1]?.content);
    })
    .filter((text) => text.includes(marker));
  return texts[texts.length - 1] ?? '';
}

test('S13: one selection in the chat and the TUI, live both ways, attached and sent', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await mock.post('/_mock/head/reset');
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await letibotKey(alex);
  await diagramChat(alex);

  /* Selected in the chat: the session holds it, by its own transcript item and the fence digest. */
  await page.getByTestId('mermaid-select-toggle').first().click();
  await node(page, 'Start').click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');
  await expect
    .poll(async () => (await headSelection(mock)).entries.map((e) => e.ref.path), {
      timeout: 10_000,
    })
    .toEqual(['node/Start']);
  const held = await headSelection(mock);
  const container = held.entries[0].ref.container;
  expect(container.message).toMatch(/^it-\d+$/);
  expect(container.fence).toMatch(/^[0-9a-f]{64}$/);
  await expect(page.getByTestId('selection-chip-text-only')).toHaveCount(0);

  /* Selected in the TUI: the chat shows it within a second, without a reload. */
  const check = {
    ...held.entries[0],
    label: 'ok?',
    ref: { ...held.entries[0].ref, path: 'node/Check' },
  };
  const written = await mock.post(MOCK_SELECTION, {
    data: { rev: held.rev, entries: [{ ...held.entries[0] }, check] },
  });
  expect(written.ok(), `tui write: ${written.status()}`).toBeTruthy();
  const at = Date.now();
  await expect(page.getByTestId('selection-chip')).toContainText('2 nodes - flowchart', {
    timeout: 1_000,
  });
  expect(Date.now() - at).toBeLessThan(1_000);
  await expect(node(page, 'Check')).toHaveAttribute('data-sel-on', '');

  /* Attached and sent: the session gets the block with the prompt. */
  await page.getByTestId('selection-chip-add').click();
  await expect(page.getByTestId('selection-attached')).toContainText('2 nodes');
  await typeAndSend(page, 'make these red e2e-mermaid sel13-push');
  await expect
    .poll(() => receivedPrompt(mock, 'sel13-push'), { timeout: 30_000 })
    .toContain('```selection');
  const prompt = await receivedPrompt(mock, 'sel13-push');
  expect(prompt).toContain('- node/Start "e2e start"');
  expect(prompt).toContain('- node/Check "ok?"');
  await expect(page.getByTestId('sent-selection').last()).toContainText('2 nodes');

  /* The new reply drew the same diagram: the selection follows it by digest, and is still one. */
  await expect(page.getByTestId('selection-chip')).toContainText('2 nodes - flowchart');
  expect((await headSelection(mock)).entries).toHaveLength(2);

  /* Cleared in the chat, cleared in the session. */
  await page.getByTestId('selection-chip-clear').click();
  await expect.poll(async () => (await headSelection(mock)).entries.length).toBe(0);

  await expectAlive(alex);
  await close(alex);
  await mock.dispose();
});

test('S13: a head-api that keeps no selection leaves it in the chat, sent as text only', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/selection-unsupported', { data: { model: SESSION, on: true } });
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await letibotKey(alex);
  await diagramChat(alex);

  await page.getByTestId('mermaid-select-toggle').first().click();
  await node(page, 'Start').click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');
  await expect(page.getByTestId('selection-chip-text-only')).toHaveText('sent as text only');
  await page.getByTestId('selection-chip-add').click();
  await typeAndSend(page, 'make it red e2e-mermaid sel13-text');
  await expect
    .poll(() => receivedPrompt(mock, 'sel13-text'), { timeout: 30_000 })
    .toContain('- node/Start "e2e start"');

  await page.getByTestId('selection-chip-clear').click();
  await mock.post('/_mock/head/reset');
  await expectAlive(alex);
  await close(alex);
  await mock.dispose();
});

test('S13: the hint rides a vague prompt, the block rides the next, and the edit lands', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await mock.post('/_mock/head/reset');
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await letibotKey(alex);
  const id = await diagramChat(alex);

  /* Held, not attached: the vague prompt carries the one-line hint and no block. */
  await page.getByTestId('mermaid-select-toggle').first().click();
  await node(page, 'Check').click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');
  await typeAndSend(page, 'make it bigger sel-e2e-bigger');
  await waitForAnswer(alex, id, 'Edited v1 -> v2', 60_000);
  const hinted = await receivedPrompt(mock, 'sel-e2e-bigger');
  expect(hinted).toContain(
    'make it bigger sel-e2e-bigger\n\n[selection: the person has 1 node in mermaid "flowchart" (flowchart) selected; call get_selection',
  );
  expect(hinted).not.toContain('```selection');
  /* The session read the selection through get_selection and the edit landed as v2. */
  await expect(page.getByTestId('version-label').first()).toHaveText('v2', { timeout: 30_000 });
  await expect(node(page, 'Check')).toHaveAttribute('data-sel-on', '');
  await expect(page.getByTestId('sent-selection-hint').last()).toContainText('1 node');

  /* Attached: the block itself rides the prompt, in the bytes the TUI sends. */
  await page.getByTestId('selection-chip-add').click();
  await expect(page.getByTestId('selection-attached')).toBeVisible();
  await typeAndSend(page, 'make this red sel-e2e-red');
  await waitForAnswer(alex, id, 'Edited v2 -> v3', 60_000);
  const pushed = await receivedPrompt(mock, 'sel-e2e-red');
  const block = pushed.slice(pushed.indexOf('```selection'));
  expect(block).toMatch(
    /^```selection\nselected: 1 node in mermaid "flowchart" \(flowchart\) v2\n/,
  );
  expect(block).toContain('- node/Check "ok?"');
  /* The TUI prints no `target:` line; the edit tool finds the one piece of content itself. */
  expect(block).not.toContain('\ntarget: ');
  await expect(page.getByTestId('version-label').first()).toHaveText('v3', { timeout: 30_000 });
  await expect(page.getByTestId('sent-selection').last()).toContainText('1 node');

  await mock.post('/_mock/head/reset');
  await expectAlive(alex);
  await close(alex);
  await mock.dispose();
});
