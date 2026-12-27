import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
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

const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'artifacts@staging';
const QUESTION = 'Which database should the e2e migration target?';
const SHOTS = process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '';

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/**
 * The DOM shape of one element: every tag under it with the test ids and state attributes that
 * say which card lives there. Text and the ids a source names it by are left out, so a native ask
 * and a remote question compare as the same drawing.
 */
function domShape(locator: Locator): Promise<string[]> {
  return locator.evaluate((root) => {
    const rows: string[] = [];
    const names = ['data-testid', 'data-card-kind', 'data-state', 'data-settled', 'role', 'type'];
    const walk = (node: Element, depth: number) => {
      const attrs = names
        .map((name) => {
          const value = node.getAttribute(name);
          return value == null ? '' : `${name}=${value}`;
        })
        .filter(Boolean)
        .join(' ');
      rows.push(`${'  '.repeat(depth)}${node.tagName.toLowerCase()} ${attrs}`.trimEnd());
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

test('a native ask and a letibot question draw one card, inline and pinned, and answering resumes', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  // --- the remote side: a letibot turn whose reply carries the question card fence
  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'artifacts card dom e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const remoteId = conversationId(page);
  await waitForAnswer(alex, remoteId, 'One question before I go on');
  await openChat(alex, remoteId, true);

  const remoteDock = page.getByTestId('card-dock');
  await expect(remoteDock).toBeVisible();
  await unfoldDock(page);
  const remoteLine = page.getByTestId('card').last();
  await expect(remoteLine).toBeVisible();
  await expect(remoteLine).toHaveAttribute('data-card-kind', 'question');

  const remoteLineShape = await domShape(remoteLine);
  const remotePanelShape = await domShape(remoteDock.getByTestId('card-panel'));
  const remoteLineText = (await remoteLine.getByTestId('card-text').textContent()) ?? '';
  const remoteBodyText = (await remoteDock.getByTestId('card-title').textContent()) ?? '';
  const remoteChoices = [
    (await remoteDock.getByTestId('card-choice-1').textContent()) ?? '',
    (await remoteDock.getByTestId('card-choice-2').textContent()) ?? '',
  ];
  const remotePlaceholder = await remoteDock
    .getByTestId('card-reply-input')
    .getAttribute('placeholder');
  await shot(page, 'card-dom-remote');

  // --- the native side: the same question asked by an agent's ask tool, paused
  const assistant = await agentId(alex, 'Mock Assistant');
  await page.goto(`/c/new?agent_id=${assistant}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'e2e-ask native card');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const nativeId = conversationId(page);

  const nativeDock = page.getByTestId('card-dock');
  await expect(nativeDock).toBeVisible({ timeout: 60_000 });
  await unfoldDock(page);
  const nativeLine = page.getByTestId('card').last();
  await expect(nativeLine).toBeVisible({ timeout: 30_000 });
  await expect(nativeLine).toHaveAttribute('data-card-kind', 'question');

  // One question: the inline line, the pinned panel, the options and the reply field are the
  // same DOM as the remote card's, element for element.
  expect(await domShape(nativeLine), 'inline card line').toEqual(remoteLineShape);
  expect(await domShape(nativeDock.getByTestId('card-panel')), 'pinned card panel').toEqual(
    remotePanelShape,
  );

  // And the same words: the question, the two choices, the reply field.
  expect((await nativeLine.getByTestId('card-text').textContent()) ?? '').toBe(remoteLineText);
  expect(remoteLineText).toContain(QUESTION);
  expect((await nativeDock.getByTestId('card-title').textContent()) ?? '').toBe(remoteBodyText);
  expect(remoteBodyText).toContain(QUESTION);
  expect(nativeDock.getByTestId('card-title')).not.toHaveText('');
  expect([
    (await nativeDock.getByTestId('card-choice-1').textContent()) ?? '',
    (await nativeDock.getByTestId('card-choice-2').textContent()) ?? '',
  ]).toEqual(remoteChoices);
  expect(await nativeDock.getByTestId('card-reply-input').getAttribute('placeholder')).toBe(
    remotePlaceholder,
  );
  await shot(page, 'card-dom-native');

  // The open-card summary counts the native pause beside the remote session, which is what the
  // sidebar badge, the island and the tab title read.
  await expect
    .poll(async () => {
      const res = await alex.api.get('/api/letibot/cards/open');
      if (!res.ok()) {
        return null;
      }
      const body = (await res.json()) as {
        conversations: { conversationId: string; count: number }[];
      };
      return body.conversations.find((row) => row.conversationId === nativeId)?.count ?? 0;
    })
    .toBe(1);

  // Answering resumes the run: the dock goes, the run continues, and the turn ends with the
  // ask tool's result in the transcript.
  const resumed = page.waitForResponse(
    (r) => r.url().includes('/api/agents/chat/resume') && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  await nativeDock.getByTestId('card-choice-1').click();
  expect((await resumed).status()).toBe(200);
  await expect(page.getByTestId('card-dock')).toHaveCount(0, { timeout: 30_000 });
  await waitForAnswer(alex, nativeId, 'Tool finished: e2e tool result received.');
  await shot(page, 'card-dom-native-answered');

  await expectAlive(alex);
  await close(alex);
});
