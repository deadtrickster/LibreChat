import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import {
  BASE_URL,
  agentId,
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  send,
  unfoldDock,
  waitForAnswer,
} from './helpers';

/**
 * A native tool approval and a letibot permission card are one card: the same line in the
 * transcript, the same pinned card above the composer, the union of their actions. A value typed
 * on a native approval reaches the tool once and is kept nowhere.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'artifacts@staging';
const SHOTS = process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '';
/** A stand-in for a password: one request may carry it and nothing may keep it. */
const SENTINEL = 'e2e-approval-sentinel-6b0d';
const RULE = 'bash:git push *';

const PERMISSION_FENCE = {
  version: 1,
  kind: 'permission',
  title: 'bash wants to run a command',
  body: 'git push origin main',
  because: '',
  target: '',
  options: [
    { number: 1, label: 'Yes', option_id: null, kind: 'choice', disabled: false },
    {
      number: 2,
      label: 'Yes, and always allow',
      option_id: RULE,
      kind: 'allow_always',
      disabled: false,
    },
    { number: 3, label: 'No', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};

const OPEN_PERMISSION = {
  req_id: 'req-e2e-1',
  kind: 'permission',
  title: PERMISSION_FENCE.title,
  body: PERMISSION_FENCE.body,
  choices: [
    { index: 1, label: 'Yes' },
    { index: 2, label: 'Yes, and always allow', kind: 'allow_always', rule: RULE },
    { index: 3, label: 'No' },
  ],
  free_reply: true,
  created_ms: 1734567890000,
  owner: 'session',
};

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/**
 * The drawing of one card: every tag under it with its test id and state attributes. Text is left
 * out, and so is what only one source can say: the rows of optional text (a reason, a target, a
 * board line, a note) and how many options it offers. What stays is the component: the same
 * elements, in the same order, for the same controls.
 */
function cardShape(locator: Locator): Promise<string[]> {
  return locator.evaluate((root) => {
    const optional = new Set(['card-because', 'card-target', 'card-board', 'card-options-note']);
    const names = ['data-testid', 'data-card-kind', 'data-state', 'data-settled', 'role', 'type'];
    const rows: string[] = [];
    const walk = (node: Element, depth: number) => {
      const id = node.getAttribute('data-testid') ?? '';
      if (optional.has(id)) {
        return;
      }
      const attrs = names
        .map((name) => {
          const value = node.getAttribute(name);
          return value == null
            ? ''
            : `${name}=${value.replace(/^card-choice-\d+$/, 'card-choice')}`;
        })
        .filter(Boolean)
        .join(' ');
      const row = `${'  '.repeat(depth)}${node.tagName.toLowerCase()} ${attrs}`.trimEnd();
      if (rows[rows.length - 1] !== row || !row.includes('card-choice')) {
        rows.push(row);
      }
      for (const child of Array.from(node.children)) {
        walk(child, depth + 1);
      }
    };
    walk(root, 0);
    return rows;
  });
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

type ProbeCall = {
  name: string;
  args: Record<string, unknown>;
  has_value: boolean;
  value_length: number;
};

async function probeCalls(mock: APIRequestContext): Promise<ProbeCall[]> {
  return ((await (await mock.get('/_mock/probe')).json()) as { calls: ProbeCall[] }).calls;
}

/** A native chat with the probe agent, paused on the call the prompt asks for. */
async function nativePause(session: Awaited<ReturnType<typeof open>>, prompt: string) {
  const { page } = session;
  const probe = await agentId(session, 'Approval Probe');
  await page.goto(`/c/new?agent_id=${probe}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, prompt);
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await expect(page.getByTestId('card-dock')).toBeVisible({ timeout: 60_000 });
  return id;
}

async function resumeOnClick(page: Page, target: Locator) {
  const resumed = page.waitForResponse(
    (r) => r.url().includes('/api/agents/chat/resume') && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await target.click();
  expect((await resumed).status()).toBe(200);
}

test('a native tool approval and a letibot permission card draw one card, inline and pinned', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/card', { data: PERMISSION_FENCE });
  await letibotKey(alex);

  // --- remote: a letibot turn that ends on a permission card
  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'approval union e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const remoteId = conversationId(page);
  await waitForAnswer(alex, remoteId, 'One question before I go on');
  await mock.post('/_mock/head/cards', { data: { [SESSION]: [OPEN_PERMISSION] } });
  await openChat(alex, remoteId, true);

  const remoteDock = page.getByTestId('card-dock');
  await expect(remoteDock).toBeVisible();
  await unfoldDock(page);
  await expect(remoteDock.getByTestId('card-panel')).toHaveAttribute(
    'data-card-kind',
    'permission',
  );
  const remoteLine = page.getByTestId('card').last();
  await expect(remoteLine).toHaveAttribute('data-card-kind', 'permission');
  const remoteLineShape = await cardShape(remoteLine);
  const remotePanelShape = await cardShape(remoteDock.getByTestId('card-panel'));
  await shot(page, 'approval-union-remote');

  // The always-allow rung shows its rule before it is sent; the edited rule is what head-api gets.
  await remoteDock.getByTestId('card-choice-2').click();
  const rule = remoteDock.getByTestId('card-rule-input');
  await expect(rule).toHaveValue(RULE);
  await shot(page, 'approval-union-remote-rule');
  await rule.fill('bash:git push origin *');
  await remoteDock.getByTestId('card-rule-send').click();
  await expect(page.getByTestId('card-dock')).toHaveCount(0, { timeout: 30_000 });
  await expect
    .poll(async () => {
      const state = (await (await mock.get('/_mock/head/state')).json()) as {
        answers: { req_id: string; choice: number; pattern?: string }[];
      };
      return state.answers.find((answer) => answer.req_id === 'req-e2e-1') ?? null;
    })
    .toMatchObject({ choice: 2, pattern: 'bash:git push origin *' });

  // --- native: the probe agent's call paused by the approval policy
  const nativeId = await nativePause(alex, 'e2e-approve the push');
  const nativeDock = page.getByTestId('card-dock');
  const nativePanel = nativeDock.getByTestId('card-panel');
  await expect(nativePanel).toHaveAttribute('data-card-kind', 'permission');
  await expect(nativePanel.getByTestId('card-body')).toHaveText('git push origin main');
  const nativeLine = page.getByTestId('card').last();
  await expect(nativeLine).toHaveAttribute('data-card-kind', 'permission');
  await expect(nativeLine.getByTestId('card-text')).toHaveText('git push origin main');
  await expect(page.getByTestId('pending-tool-approval-button')).toHaveCount(0);
  await expect(page.getByTestId('tool-approval')).toHaveCount(0);

  expect(await cardShape(nativeLine), 'inline line').toEqual(remoteLineShape);
  expect(await cardShape(nativePanel), 'pinned card').toEqual(remotePanelShape);
  await shot(page, 'approval-union-native');

  // Answered on the card: approve resumes the run.
  await resumeOnClick(page, nativeDock.getByTestId('card-choice-1'));
  await expect(page.getByTestId('card-dock')).toHaveCount(0, { timeout: 30_000 });
  // The call ran: its row holds the output, and no open line is left to pin.
  await expect(page.locator('[data-testid="card"][data-settled="false"]')).toHaveCount(0);
  await waitForAnswer(alex, nativeId, 'Tool finished: e2e tool result received.');
  await expect
    .poll(async () => (await probeCalls(mock)).map((call) => [call.name, call.has_value]))
    .toEqual([['approval_probe', false]]);

  await expectAlive(alex);
  await close(alex);
});

test('a native approval edits the arguments before the call runs', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  const id = await nativePause(alex, 'e2e-approve with an edit');
  const dock = page.getByTestId('card-dock');
  const edit = dock.locator('[data-testid^="card-choice-"]', { hasText: 'Edit' });
  await edit.click();
  const editor = dock.getByTestId('card-edit-input');
  expect(JSON.parse(await editor.inputValue())).toEqual({ command: 'git push origin main' });
  await editor.fill('{"command": "git push fork main"}');
  await shot(page, 'approval-union-native-edit');
  await resumeOnClick(page, dock.getByTestId('card-edit-send'));
  await waitForAnswer(alex, id, 'Tool finished: e2e tool result received.');
  await expect
    .poll(async () => (await probeCalls(mock)).map((call) => call.args.command))
    .toEqual(['git push fork main']);
  await close(alex);
});

test('a value typed on a native approval reaches the tool once and is kept nowhere', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const sent: { url: string; body: string }[] = [];
  page.on('request', (request) => {
    sent.push({ url: request.url(), body: request.postData() ?? '' });
  });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');

  const id = await nativePause(alex, 'e2e-approve-secret restart the service');
  const dock = page.getByTestId('card-dock');
  await expect(dock.getByTestId('card-panel')).toHaveAttribute('data-card-kind', 'value');
  const field = dock.getByTestId('card-value-input');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(dock.getByTestId('card-body')).toHaveText('sudo systemctl restart example.service');
  await expect(page.getByTestId('card').last()).toHaveAttribute('data-card-kind', 'value');
  await field.fill(SENTINEL);
  await shot(page, 'approval-union-native-value');
  await resumeOnClick(page, dock.getByTestId('card-value-send'));
  await waitForAnswer(alex, id, 'Tool finished: e2e tool result received.');

  // The tool got it, out of its arguments.
  const calls = await probeCalls(mock);
  expect(calls).toEqual([
    {
      name: 'approval_secret',
      args: { command: 'sudo systemctl restart example.service' },
      has_value: true,
      value_length: SENTINEL.length,
    },
  ]);

  // One request carried it, and only that one; nothing kept it.
  expect(
    sent.filter((row) => row.body.includes(SENTINEL)).map((row) => row.url.replace(BASE_URL, '')),
  ).toEqual(['/api/agents/chat/resume']);
  const saved = await alex.api.get(`/api/messages/${id}`);
  expect(saved.ok()).toBeTruthy();
  expect(JSON.stringify(await saved.json())).not.toContain(SENTINEL);
  const convo = await alex.api.get(`/api/convos/${id}`);
  expect(JSON.stringify(await convo.json())).not.toContain(SENTINEL);
  expect(JSON.stringify(await (await mock.get('/_log')).json())).not.toContain(SENTINEL);
  const kept = await page.evaluate(() => {
    const rows: string[] = [];
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let position = 0; position < store.length; position += 1) {
        const key = store.key(position) ?? '';
        rows.push(`${key}=${store.getItem(key) ?? ''}`);
      }
    }
    return rows.join('\n');
  });
  expect(kept).not.toContain(SENTINEL);
  await expect(page.getByTestId('text-input')).not.toHaveValue(new RegExp(SENTINEL));
  expect(await page.content()).not.toContain(SENTINEL);

  await expectAlive(alex);
  await close(alex);
});
