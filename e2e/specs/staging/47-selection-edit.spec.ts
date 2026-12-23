import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  close,
  expectAlive,
  MOCK_URL,
  open,
  openChat,
  startChat,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';
import { shoot } from './reflow';

/**
 * The model edits what the person selected, in place (S1, S2, S9, S12). The mock reads the
 * selection the way a model would: from the pushed block, or by calling get_selection when the
 * message carries the hint, then calls selection_edit. Cues: `sel-e2e-red` restyles the
 * selected nodes, `sel-e2e-also` also restyles an unselected one, `sel-e2e-gateway` routes the
 * selected sequence messages through a gateway, `sel-e2e-bigger` enlarges the selected nodes.
 */

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content.map((part) => (part as { text?: string }).text ?? '').join('\n');
}

/** The last user turn the mock model received that contains `marker`. */
async function receivedPrompt(marker: string): Promise<string> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log: Logged[] = await (await mock.get('/_log')).json();
    const prompts = log
      .filter((entry) => entry.method === 'POST' && entry.path.endsWith('/chat/completions'))
      .map((entry) => {
        const users = (entry.body?.messages ?? []).filter((m) => m.role === 'user');
        return textOf(users[users.length - 1]?.content);
      })
      /* A background call (a title, a summary) quotes the whole chat; it is not a turn. */
      .filter((text) => text.includes(marker) && !text.startsWith('# Current Chat'));
    return prompts[prompts.length - 1] ?? '';
  } finally {
    await mock.dispose();
  }
}

const node = (page: Page, id: string) => page.locator(`[data-sel-path="node/${id}"]`).first();
const strip = (page: Page) => page.getByTestId('version-strip');
const label = (page: Page) => page.getByTestId('version-label').first();

async function diagramChat(s: Session, prompt = 'draw the flow e2e-mermaid', until = 'e2e start') {
  const id = await startChat(s, prompt, { until });
  await expect(s.page.getByRole('img', { name: 'Mermaid diagram' }).first()).toBeVisible({
    timeout: 45_000,
  });
  return id;
}

async function selectMode(page: Page) {
  await page.getByTestId('mermaid-select-toggle').first().click();
  await expect(page.getByTestId('mermaid-inline-svg').first()).toBeVisible();
}

/** The versions the diagram's message keeps, read back through the selection route. */
async function storedVersions(s: Session, id: string, marker: string) {
  const list = await (await s.api.get(`/api/messages/${id}`)).json();
  const message = (
    list as { messageId: string; isCreatedByUser?: boolean; content?: unknown; text?: string }[]
  )
    .filter((m) => !m.isCreatedByUser)
    .find((m) => JSON.stringify([m.text, m.content]).includes(marker));
  const res = await s.api.get(`/api/selection/${id}/content/${message!.messageId}`);
  const body = await res.json();
  return (body.metadata?.mermaidVersions?.['0:0']?.versions ?? []) as {
    text: string;
    by: string;
    also?: { label: string }[];
    restoredFrom?: number;
  }[];
}

test('S1, S9: a box selected and "make this red" restyles it in place as v2', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex);
  await selectMode(page);
  await node(page, 'Check').click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 node - flowchart');

  /* Not attached: the message carries the hint, and the model reads the selection itself. */
  await typeAndSend(page, 'make this red, bold font sel-e2e-red');
  await waitForAnswer(alex, id, 'Edited v1 -> v2', 60_000);
  const prompt = await receivedPrompt('sel-e2e-red');
  expect(prompt).toContain(
    'make this red, bold font sel-e2e-red\n\n[selection: the person has 1 node in mermaid "flowchart" (flowchart) selected; call get_selection',
  );
  expect(prompt).not.toContain('```selection');

  /* The same card moved to v2 without a reload; the box is red and bold, still selected. */
  await expect(label(page)).toHaveText('v2', { timeout: 30_000 });
  await expect(strip(page)).toHaveCount(1);
  await expect(node(page, 'Check')).toHaveAttribute('data-sel-on', '');
  await expect.poll(async () => node(page, 'Check').innerHTML()).toContain('#f66');
  await expect(page.getByTestId('also-changed')).toHaveCount(0);
  await expect(page.getByTestId('sent-selection-hint').last()).toContainText('1 node');
  await shoot(page, 'selection-edit', 's1-v2', testInfo);

  const versions = await storedVersions(alex, id, 'e2e start');
  expect(versions).toHaveLength(1);
  expect(versions[0].text).toContain('style Check fill:#f66,font-weight:bold');
  expect(versions[0].text.replace(/\n\s*style Check .*$/, '')).toBe(
    'graph TD\n  Start[e2e start] --> Check{ok?}\n  Check -->|yes| Done[e2e done]\n  Check -->|no| Start',
  );

  /* v1 is one click away. */
  await page.getByTestId('version-older').first().click();
  await expect(label(page)).toHaveText('v1');
  await expect(page.getByTestId('version-restore')).toBeVisible();
  await page.getByTestId('version-newer').first().click();
  await expect(label(page)).toHaveText('v2');

  /* S9: a vague request with the box still selected lands on it. */
  await typeAndSend(page, 'make it bigger sel-e2e-bigger');
  await waitForAnswer(alex, id, 'Edited v2 -> v3', 60_000);
  await expect(label(page)).toHaveText('v3', { timeout: 30_000 });
  await expect.poll(async () => node(page, 'Check').innerHTML()).toContain('24px');

  /* S9 goes wrong: nothing selected, so there is no hint and the model asks. */
  await page.getByTestId('selection-chip-clear').click();
  await expect(page.getByTestId('selection-chip')).toHaveCount(0);
  await typeAndSend(page, 'now make it bigger sel-e2e-bigger');
  await waitForAnswer(alex, id, 'bigger - which part do you mean?', 60_000);
  expect(await receivedPrompt('now make it bigger')).not.toContain('[selection:');
  await expect(label(page)).toHaveText('v3');
  await expectAlive(alex);
  await close(alex);
});

test('S1 goes wrong: another box changed too, shown with Undo, and Undo tells the model', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex);
  await selectMode(page);
  await node(page, 'Check').click();
  await typeAndSend(page, 'make this red sel-e2e-also');
  await waitForAnswer(alex, id, 'also changed: e2e done', 60_000);

  const also = page.getByTestId('also-changed');
  await expect(also).toContainText('also changed: e2e done', { timeout: 30_000 });
  await expect(label(page)).toHaveText('v2');
  await shoot(page, 'selection-edit', 's1-also-changed', testInfo);

  await page.getByTestId('also-changed-undo').click();
  await expect(label(page)).toHaveText('v3', { timeout: 30_000 });
  await expect(also).toHaveCount(0);
  await expect
    .poll(() => receivedPrompt('undid your edit'), { timeout: 30_000 })
    .toContain(
      'undid your edit of mermaid "flowchart" (flowchart) v2 (it also changed e2e done): restored v1 as v3',
    );
  const versions = await storedVersions(alex, id, 'e2e start');
  expect(versions.map((one) => [one.by, one.restoredFrom ?? null])).toEqual([
    ['model', null],
    ['person', 1],
  ]);
  expect(versions[0].also?.map((one) => one.label)).toEqual(['e2e done']);
  expect(versions[1].text).not.toContain('style');
  await expectAlive(alex);
  await close(alex);
});

test('S2: two ticked sequence steps go through the gateway, the rest untouched', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex, 'draw the handshake e2e-sequence', 'Here is the handshake');
  await selectMode(page);
  await page.getByTestId('selection-element-details').locator('summary').click();
  const list = page.getByTestId('selection-element-list');
  await list.getByText('token', { exact: true }).click();
  await list.getByText('session', { exact: true }).click();
  await expect(page.getByTestId('selection-chip')).toContainText('2 edges');

  await typeAndSend(page, 'these two should go through the gateway sel-e2e-gateway');
  await waitForAnswer(alex, id, 'Edited v1 -> v2; also changed: nothing else', 60_000);
  await expect(label(page)).toHaveText('v2', { timeout: 30_000 });
  await shoot(page, 'selection-edit', 's2-gateway', testInfo);

  const [v2] = await storedVersions(alex, id, 'sequenceDiagram');
  expect(v2.text.split('\n')).toEqual([
    'sequenceDiagram',
    '  participant Client',
    '  participant Auth',
    '  Client->>Gateway: token',
    '  Gateway->>Auth: token',
    '  Auth-->>Gateway: session',
    '  Gateway-->>Client: session',
    '  Client->>Auth: refresh',
  ]);
  await expectAlive(alex);
  await close(alex);
});

test('S12: step back to v1 and Restore; it becomes v3 and the model is told', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await diagramChat(alex);
  await selectMode(page);
  await node(page, 'Start').click();
  /* Attached this time: the block goes with the message and the model edits from it. */
  await node(page, 'Start').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add selection to prompt' }).click();
  await typeAndSend(page, 'make this red sel-e2e-red');
  await waitForAnswer(alex, id, 'Edited v1 -> v2', 60_000);
  expect(await receivedPrompt('make this red sel-e2e-red')).toContain('```selection');
  await expect(label(page)).toHaveText('v2', { timeout: 30_000 });

  await page.getByTestId('version-older').first().click();
  await page.getByTestId('version-restore').click();
  await expect(label(page)).toHaveText('v3', { timeout: 30_000 });
  await expect
    .poll(() => receivedPrompt('restored mermaid'), { timeout: 30_000 })
    .toContain('restored mermaid "flowchart" (flowchart) to v1 as v3');

  /* Nothing is lost: after a reload every version is still there. */
  await openChat(alex, id);
  await expect(label(page)).toHaveText('v3', { timeout: 30_000 });
  await page.getByTestId('version-older').first().click();
  await expect(label(page)).toHaveText('v2');
  await page.getByTestId('version-older').first().click();
  await expect(label(page)).toHaveText('v1');
  await expect(page.getByTestId('version-older').first()).toBeDisabled();
  await expectAlive(alex);
  await close(alex);
});
