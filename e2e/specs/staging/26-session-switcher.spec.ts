import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, expectAlive, open } from './helpers';

/**
 * The session switcher lists the user's letibot sessions by the machine each one runs on and wakes
 * a stored one: the wake is an act on the row, and the chat opens on the session's own model.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own model, so the endpoint offers a letibot chat without another spec's session. */
const SESSION = 'switcher@staging';
const WOKEN = 'switcher-notes@staging';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

const LIVE = {
  id: 's-switcher-live',
  title: 'Ship the switcher',
  model_id: SESSION,
  llm: 'glm',
  workspace: '/home/alex/projects/app',
  host: 'local',
  state: 'idle',
  live: true,
  last_activity_ms: 1734567890000,
  open_cards: 0,
};
const STOPPED = {
  id: 's-switcher-stopped',
  title: 'Trip notes',
  model_id: WOKEN,
  llm: 'glm',
  workspace: '/home/alex/projects/notes',
  host: 'box1',
  state: 'stopped',
  live: false,
  last_activity_ms: 1734567830000,
  open_cards: 0,
};
/** A session another machine holds: the list names its holder, so no wake is offered. */
const HELD = {
  id: 's-switcher-held',
  title: 'Release notes',
  model_id: 'switcher-release@staging',
  llm: 'glm',
  workspace: '/home/alex/projects/app',
  host: 'box2',
  state: 'stopped',
  live: false,
  held: true,
  last_activity_ms: 1734564230000,
  open_cards: 0,
};

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: {
      name: 'letibot',
      value: JSON.stringify({ apiKey: 'e2e-token' }),
      expiresAt: null,
    },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedSessions(mock: APIRequestContext, sessions: Record<string, unknown>[]) {
  const seeded = await mock.post('/_mock/head/sessions', { data: { sessions } });
  expect(seeded.ok(), `seed sessions: ${seeded.status()}`).toBeTruthy();
}

async function wakeups(mock: APIRequestContext) {
  const state: { wakeups: { id: string }[] } = await (await mock.get('/_mock/head/state')).json();
  return state.wakeups.map((entry) => entry.id);
}

/** A screenshot in the test's own output dir, and beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, path.basename(file)));
  }
}

/** The panel at one size and theme, freshly loaded: each shot shows what the user first sees. */
async function openPanel(page: Page, viewport: { width: number; height: number }, theme: string) {
  await page.setViewportSize(viewport);
  /* Init scripts run in the order added, so the last one sets the theme this load reads. */
  await page.context().addInitScript((value) => localStorage.setItem('color-theme', value), theme);
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  /* On a phone the nav is a drawer (phone-ux): its switcher lists the panels, the sessions one
   * among them; from md the rail's own button. */
  if (viewport.width < 768) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    await page.locator('[role^="menuitem"]', { hasText: 'letibot sessions' }).click();
  } else if (!(await page.getByTestId('letibot-sessions-panel').isVisible())) {
    /* The rail remembers the open panel across loads; a second click would close it. */
    await page.getByTestId('nav-panel-letibot-sessions').click();
  }
  const panel = page.getByTestId('letibot-sessions-panel');
  await expect(panel).toBeVisible();
  return panel;
}

function rowOf(panel: Page, sessionId: string) {
  return panel.locator(`[data-testid="letibot-session-row"][data-session-id="${sessionId}"]`);
}

test('the panel lists the sessions of every machine the head knows', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSessions(mock, [LIVE, STOPPED, HELD]);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const panel = await openPanel(page, viewport, theme);
      await expect(panel.getByRole('heading', { name: 'staging', exact: true })).toBeVisible();
      await expect(panel.getByTestId('letibot-sessions-hint')).toBeVisible();
      await expect(panel.getByRole('heading', { name: 'box1' })).toBeVisible();
      await expect(panel.getByRole('heading', { name: 'box2' })).toBeVisible();
      await expect(rowOf(panel, LIVE.id)).toContainText(LIVE.title);
      await expect(rowOf(panel, STOPPED.id)).toContainText(STOPPED.title);
      await expect(rowOf(panel, HELD.id)).toContainText('Held on box2');
      await expect(rowOf(panel, HELD.id).getByTestId('letibot-session-wake')).toHaveCount(0);
      await shot(page, testInfo, `switcher-list-${viewport.width}x${viewport.height}-${theme}`);
    }
  }

  await expectAlive(alex);
  await close(alex);
});

test('waking a stored session opens its chat on its own model', async ({ browser }, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSessions(mock, [LIVE, STOPPED]);

  const panel = await openPanel(page, { width: 1440, height: 900 }, 'light');
  /** A held wake lets the "Waking..." state be seen rather than raced past. */
  await page.route('**/api/letibot/sessions/*/wake', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await rowOf(panel, STOPPED.id).click();
  await expect(rowOf(panel, STOPPED.id)).toContainText('Waking...');
  await shot(page, testInfo, 'switcher-waking-1440x900-light');

  await expect
    .poll(() => wakeups(mock), { message: 'the wake reached head-api' })
    .toContain(STOPPED.id);
  await expect(rowOf(panel, STOPPED.id)).toHaveAttribute('data-live', 'true');
  await expect(page.getByTestId('model-selector-button')).toContainText(WOKEN);

  // A live row opens the chat without waking anything: the wake count stays where it was.
  const woke = await wakeups(mock);
  await rowOf(panel, LIVE.id).click();
  await expect(page.getByTestId('model-selector-button')).toContainText(SESSION);
  expect(await wakeups(mock)).toEqual(woke);

  await expectAlive(alex);
  await close(alex);
});

test('a session another machine holds names its holder and offers no wake', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSessions(mock, [LIVE, HELD]);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const panel = await openPanel(page, viewport, theme);
      const row = rowOf(panel, HELD.id);
      await expect(row.getByTestId('letibot-session-held')).toHaveText('Held on box2');
      await expect(row.getByTestId('letibot-session-held')).toHaveAttribute(
        'title',
        'Held by the head in /home/alex/projects/app (pid 4242)',
      );
      await expect(row.getByRole('button')).toHaveCount(0);
      await row.getByTestId('letibot-session-held').click();
      await expect(row.getByTestId('letibot-session-error')).toHaveCount(0);
      await shot(page, testInfo, `switcher-held-${viewport.width}x${viewport.height}-${theme}`);
    }
  }
  expect(await wakeups(mock), 'a held session wakes nothing').toEqual([]);

  await expectAlive(alex);
  await close(alex);
});
