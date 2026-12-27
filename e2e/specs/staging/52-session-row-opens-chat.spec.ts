import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, conversationId, expectAlive, open, send } from './helpers';

/**
 * A row in the sessions panel opens the user's chat with that session, or starts one when there is
 * none, at phone and tablet sizes. The chat that is already open on the session is a new chat
 * addressed to it, the state in which a row used to do nothing.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const TALKED = 'rowopen@staging';
const FRESH = 'rowfresh@staging';

const row = (id: string, model: string, title: string) => ({
  id,
  title,
  model_id: model,
  llm: 'glm',
  workspace: '/home/alex/projects/app',
  host: 'local',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: 1734567890000,
  open_cards: 0,
});
const TALKED_ROW = row('s-rowopen', TALKED, 'Row opens chat');
const FRESH_ROW = row('s-rowfresh', FRESH, 'Row starts chat');

const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'tablet-landscape', width: 1180, height: 820 },
];

/** Adds sessions to the models the mock head exposes, as `/v1/models` lists them. */
async function expose(mock: APIRequestContext, extra: string[]) {
  const listed = await mock.get('/head/v1/models', {
    headers: { authorization: 'Bearer e2e-token' },
  });
  const ids: string[] = ((await listed.json()).data ?? []).map((m: { id: string }) => m.id);
  const models = await mock.post('/_mock/head/models', {
    data: { models: [...new Set([...ids, ...extra])] },
  });
  expect(models.ok(), `mock models: ${models.status()}`).toBeTruthy();
}

async function letibotKey(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function openPanel(page: Page, width: number) {
  if (width <= 768) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    await page.locator('[role^="menuitem"]', { hasText: 'Sessions' }).click();
  } else {
    /* The rail entry folds its own open panel away, and the panel stays open across chats. */
    const rail = page.getByTestId('nav-panel-letibot-sessions');
    const shown =
      (await rail.getAttribute('aria-pressed')) === 'true' &&
      (await page.getByTestId('close-sidebar-button').count()) > 0;
    if (!shown) {
      await rail.click();
    }
  }
  const panel = page.getByTestId('letibot-sessions-panel');
  await expect(panel).toBeVisible();
  return panel;
}

const rowIn = (page: Page, id: string) =>
  page.locator(`[data-testid="letibot-session-row"][data-session-id="${id}"] > button`);

test('a session row opens its chat from a new chat already addressed to it', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/sessions', { data: { sessions: [TALKED_ROW, FRESH_ROW] } });
  await expose(mock, [TALKED, FRESH]);

  const alex = await open(browser, 'alex');
  await letibotKey(alex.api);
  const { page } = alex;
  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(TALKED)}`);
  await send(page, 'hello from the row spec');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const talked = conversationId(page);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(TALKED)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await openPanel(page, viewport.width);
    await rowIn(page, TALKED_ROW.id).click();
    await page.waitForURL(new RegExp(`/c/${talked}`), { timeout: 20_000 });
    await expect(
      page.getByText('hello from the row spec').first(),
      `${viewport.name}: the session's chat is on screen`,
    ).toBeVisible();
    if (viewport.width <= 768) {
      await expect(page.getByTestId('letibot-sessions-panel')).toBeHidden();
    }
  }

  await expectAlive(alex);
  await close(alex);
});

test('a session with no chat yet starts one on its model', async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/sessions', { data: { sessions: [TALKED_ROW, FRESH_ROW] } });
  await expose(mock, [TALKED, FRESH]);

  const alex = await open(browser, 'alex');
  await letibotKey(alex.api);
  const { page } = alex;
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.goto('/c/new');
    await expect(page.getByTestId('text-input')).toBeVisible();
    await openPanel(page, viewport.width);
    await rowIn(page, FRESH_ROW.id).click();
    /* A phone header names the session by its title; the box is in the tooltip and the menu. */
    const named = viewport.width < 768 ? FRESH.split('@')[0] : FRESH;
    await expect(
      page.getByTestId('model-selector-button'),
      `${viewport.name}: the new chat is on the session`,
    ).toContainText(named);
    if (viewport.width <= 768) {
      await expect(page.getByTestId('letibot-sessions-panel')).toBeHidden();
    }
  }

  await expectAlive(alex);
  await close(alex);
});
