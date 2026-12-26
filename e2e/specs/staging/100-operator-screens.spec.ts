import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  landingSettled,
  messageBodies,
  open,
  send,
  waitForAnswer,
} from './helpers';

/**
 * The operator's phone screens, recreated: a letibot chat whose reply carries background turns
 * (a daemon restart, a seat joining twice, monitor notes and deploy announces, each with a no-op
 * answer) folds each run of notes to one line and keeps the answers; head-api's live `event: row` frames draw as notes and a prompt
 * line; a new native chat shows one mark and a readable model chip.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 900, height: 1000 },
] as const;
const THEMES = ['light', 'dark'] as const;
/* The operator's Mac screen of the same chat. */
const DESKTOP = { width: 2560, height: 1600 } as const;
const LAPTOP = { width: 1440, height: 900 } as const;

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  }
}

async function seed(mock: APIRequestContext, api: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  const sessions = await mock.post('/_mock/head/sessions', {
    data: {
      sessions: [
        {
          id: 'e2e-session-id',
          model_id: SESSION,
          workspace: '/home/alex/projects/app',
          state: 'idle',
          live: true,
          remote_control: true,
          project: 'letibot',
        },
      ],
    },
  });
  expect(sessions.ok()).toBeTruthy();
  const projects = await mock.post('/_mock/head/projects', {
    data: {
      projects: [
        {
          name: 'letibot',
          folders: { box3: '~/Projects/letibot' },
          keys: ['42ce9f1aae08'],
          default_box: 'box3',
          model: 'glm-coding',
          mode: 'automode',
          engine: 'letibot',
          open_cards: 0,
          open_rows: 0,
          last_activity_ms: Date.now(),
          registered: true,
          sessions: [],
          seats: [],
          rooms: [],
          board: [],
        },
      ],
    },
  });
  expect(projects.ok()).toBeTruthy();
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function setTheme(page: Page, theme: (typeof THEMES)[number]) {
  await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
  await page.reload();
}

test.describe.configure({ mode: 'serial' });

test('the notes of a reply fold run by run, and the model answers between them stay prose', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await seed(mock, alex.api);
    const page = alex.page;
    await page.setViewportSize(VIEWPORTS[0]);
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, 'e2e-operator-screen anything new?');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(page);
    await waitForAnswer(alex, id, 'Nothing pending.');
    for (const viewport of [...VIEWPORTS, LAPTOP, DESKTOP]) {
      await page.setViewportSize(viewport);
      for (const theme of THEMES) {
        await page.goto(`/c/${id}`);
        await setTheme(page, theme);
        const body = messageBodies(page).last();
        // Each run of notes is one line; the model's answers between them stay prose.
        const groups = body.getByTestId('background-group');
        await expect(groups).toHaveCount(4, { timeout: 30_000 });
        const first = groups.first();
        await expect(first.getByTestId('background-summary')).toContainText('restart');
        await expect(first.getByTestId('background-summary')).toContainText('room');
        await expect(groups.nth(1).getByTestId('background-summary')).toContainText('monitor');
        await expect(body).toContainText('Standing by.');
        await expect(body).toContainText('Nothing pending on my side.');
        await expect(body.getByTestId('background-reply')).toHaveCount(0);
        await expect(body).not.toContainText('[restart]');
        await expect(body).toContainText('Go tests/vet green');
        const vp = `${viewport.width}x${viewport.height}`;
        await shot(page, testInfo, `operator-chat-folded-${vp}-${theme}`);
        for (let i = 0; i < 4; i++) {
          await groups.nth(i).getByTestId('background-summary').click();
        }
        await expect(first.getByTestId('background-rows')).toBeVisible();
        await expect(first.getByTestId('note-times')).toHaveText('×2');
        await expect(body).not.toContainText('cc-e90320f4');
        await expect(first.getByTestId('notice-room').first()).toHaveText('#letibot');
        // A join line names its sender itself; the announces carry theirs as a short handle.
        await expect(first).toContainText(
          'mac-build-with-claude-de (letibot, idle) joined the room',
        );
        await expect(groups.nth(1).getByTestId('notice-from').first()).toHaveText('letibot');
        await shot(page, testInfo, `operator-chat-open-${vp}-${theme}`);
      }
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test("head-api's live rows draw as a note and a prompt line, once each", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await seed(mock, alex.api);
    const page = alex.page;
    await page.setViewportSize(VIEWPORTS[0]);
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, 'e2e-live-rows fix the dock');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(page);
    await waitForAnswer(alex, id, 'reflow at 320 is green');
    await page.goto(`/c/${id}`);
    const body = messageBodies(page).last();
    await expect(body.locator('[data-kind="room"]')).toHaveCount(1, { timeout: 30_000 });
    await expect(body.locator('[data-kind="prompt"]')).toContainText(
      'also check the reflow at 320',
    );
    await expect(body).toContainText('Looking at the dock now.');
    for (const theme of THEMES) {
      await setTheme(page, theme);
      await expect(body.locator('[data-kind="room"]')).toHaveCount(1, { timeout: 30_000 });
      await shot(page, testInfo, `live-rows-390x844-${theme}`);
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('a new native chat shows one mark and the whole model name', async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  const alex = await open(browser, 'alex');
  try {
    const page = alex.page;
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      for (const theme of THEMES) {
        await page.goto('/c/new');
        await setTheme(page, theme);
        const chip = page.getByTestId('model-selector-button');
        await expect(chip).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId('header-brand-mark')).toHaveCount(0);
        const cut = await chip
          .locator('span.truncate')
          .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
        expect(cut, 'model chip text is cut').toBe(false);
        // The landing title types itself in; shoot it whole.
        await landingSettled(page);
        await shot(page, testInfo, `native-new-chat-${viewport.width}x${viewport.height}-${theme}`);
      }
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});
