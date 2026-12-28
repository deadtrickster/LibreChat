import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import {
  MOCK_URL,
  PASSWORD,
  USERS,
  apiAs,
  close,
  conversationId,
  openChat,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The header as the TUI draws it: a breadcrumb `project › handle`, then the session's figures on
 * the same row - model · ctx/window · % cached · the last turn's tok/s · wall time · out - which
 * give way from the tail as the row narrows. No model row above the composer. A chat in a project
 * and one without, at every width from a small phone to 1080p and a phone on its side, both themes.
 */
const IN_PROJECT = 'letibot-artifacts@staging';
const NO_PROJECT = 'scratch-notes@staging';
const PROJECT = 'letibot';
const LLM_LABEL = 'deepseek41/deepseek-v4.1-flash';
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];
const FACTS = ['llm', 'context', 'cached', 'rate', 'time', 'out'];

const sessionRow = (model: string, project?: string) => ({
  id: `s-${model.split('@')[0]}`,
  title: model.split('@')[0],
  model_id: model,
  llm: 'deepseek-v4.1-flash',
  workspace: '/home/alex/Projects/letibot',
  host: 'staging',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: Date.now() - 60_000,
  open_cards: 0,
  ...(project ? { project } : {}),
});

async function seedHead(mock: APIRequestContext) {
  expect((await mock.post('/_mock/head/reset')).ok()).toBeTruthy();
  const models = await mock.post('/_mock/head/models', {
    data: { models: [IN_PROJECT, NO_PROJECT] },
  });
  expect(models.ok()).toBeTruthy();
  const llms = await mock.post('/_mock/head/llms', {
    data: {
      models: [{ id: 'deepseek-v4.1-flash', label: LLM_LABEL, window: 524288, hosting: 'self' }],
    },
  });
  expect(llms.ok()).toBeTruthy();
}

async function seedSessions(mock: APIRequestContext) {
  const sessions = await mock.post('/_mock/head/sessions', {
    data: { sessions: [sessionRow(IN_PROJECT, PROJECT), sessionRow(NO_PROJECT)] },
  });
  expect(sessions.ok()).toBeTruthy();
  const projects = await mock.post('/_mock/head/projects', {
    data: {
      projects: [
        {
          name: PROJECT,
          folders: { staging: '~/Projects/letibot' },
          keys: ['aa11bb22cc33'],
          default_box: 'staging',
          model: '',
          mode: '',
          engine: 'letibot',
          open_cards: 0,
          open_rows: 0,
          last_activity_ms: 0,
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
}

/** The report's reading: 419k of a 524k window, 99% cached, yellow near the wall. */
async function shapeStatus(mock: APIRequestContext) {
  const last_turn = { tok_per_s: 45.4, duration_ms: 12_300, out_tokens: 1_234 };
  const shaped = await mock.post('/_mock/head/status', {
    data: {
      [IN_PROJECT]: { resident: 419_000, window: 524_288, cached_pct: 99, last_turn },
      [NO_PROJECT]: { resident: 41_234, window: 524_288, cached_pct: 92, last_turn },
    },
  });
  expect(shaped.ok()).toBeTruthy();
}

async function openAt(browser: Browser, viewport: { width: number; height: number }, theme: Theme) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 1024 });
  await context.addInitScript((chosen) => {
    try {
      localStorage.setItem('unifiedSidebarExpanded', 'false');
      localStorage.setItem('color-theme', chosen);
    } catch {
      /* a sandboxed frame */
    }
  }, theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs('alex');
  return { who: 'alex', context, page, api, userId, errors } as Session;
}

const CHAT_FILE = path.join(
  process.env.E2E_REPORT_DIR ?? os.tmpdir(),
  'header-breadcrumb-chats.json',
);
let chats: Record<string, string> = {};

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  if (fs.existsSync(CHAT_FILE)) {
    chats = JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')) as Record<string, string>;
    return;
  }
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await seedHead(mock);
  const s = await openAt(browser, { width: 1280, height: 900 }, 'light');
  try {
    const key = await s.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
    for (const seat of [IN_PROJECT, NO_PROJECT]) {
      await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(seat)}`);
      await expect(s.page.getByTestId('text-input')).toBeVisible();
      /* `1` is answered with plain text: no card rises over the header. */
      await send(s.page, '1');
      await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
      chats[seat] = conversationId(s.page);
      await waitForAnswer(s, chats[seat]);
    }
    fs.writeFileSync(CHAT_FILE, JSON.stringify(chats));
  } finally {
    await close(s);
    await mock.dispose();
  }
});

const header = (page: Page) => page.getByTestId('chat-header');

/** The facts on the row's first line, in order: the ones a reader sees. */
function visibleFacts(page: Page): Promise<string[]> {
  return page.getByTestId('letibot-status-bar').evaluate((bar, names) => {
    const top = bar.getBoundingClientRect().top;
    const out: string[] = [];
    for (const name of names) {
      const el = bar.querySelector(`[data-testid="letibot-status-${name}"]`);
      if (el == null) {
        continue;
      }
      const box = el.getBoundingClientRect();
      /* A clipped fact sits on the hidden second line, a full row height down. */
      if (box.width > 0 && box.top < top + 16) {
        out.push(name);
      }
    }
    return out;
  }, FACTS);
}

async function checkRow(page: Page, width: number, inProject: boolean) {
  const bar = header(page).getByTestId('letibot-status-bar');
  await expect(bar).toBeVisible();
  await expect(page.getByTestId('letibot-status-bar')).toHaveCount(1);
  await expect(bar).toContainText('419k');
  const [h, b] = await Promise.all([header(page).boundingBox(), bar.boundingBox()]);
  expect(h!.height, 'the header keeps its height').toBeLessThanOrEqual(52.5);
  expect(b!.height, 'the row is one line').toBeLessThanOrEqual(24.5);
  expect(b!.y + b!.height).toBeLessThanOrEqual(h!.y + h!.height);
  const shown = await visibleFacts(page);
  /* Deletion from the tail: what is shown is always a prefix of the TUI's order. */
  const order = FACTS.filter((name) => shown.includes(name));
  expect(shown).toEqual(order);
  const wide = width >= 1024;
  if (!wide) {
    expect(shown[0], 'the model stays the longest').toBe('llm');
  }
  if (wide) {
    expect(shown, 'the context stays beside the chips').toContain('context');
  }
  if (width >= 1920) {
    expect(shown, 'a 1080p header has room for every figure').toEqual(FACTS.slice(1));
  }
  await expect(page.getByTestId('letibot-status-context')).toHaveClass(/text-status-warning/);

  const nav = page.getByRole('navigation', { name: 'Breadcrumb' });
  if (!inProject) {
    await expect(nav).toHaveCount(0);
    await expect(page.getByTestId('model-selector-button')).not.toContainText('/');
    return shown;
  }
  await expect(nav).toBeVisible();
  const crumb = page.getByTestId('letibot-crumb-project');
  await expect(crumb).toHaveAttribute('title', PROJECT);
  await expect(page.getByTestId('model-selector-button')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('model-selector-button')).not.toContainText(`${PROJECT}/`);
  const target = await crumb.boundingBox();
  if (width < 1024) {
    expect(target!.width, 'a 40px touch target').toBeGreaterThanOrEqual(39.5);
    expect(target!.height, 'a 40px touch target').toBeGreaterThanOrEqual(39.5);
  }
  return shown;
}

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const theme of THEMES) {
      for (const seat of [IN_PROJECT, NO_PROJECT]) {
        const inProject = seat === IN_PROJECT;
        const state = inProject ? 'project' : 'no-project';
        test(`header-breadcrumb ${state} ${theme}`, async ({ browser }, testInfo) => {
          const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
          await seedSessions(mock);
          await shapeStatus(mock);
          const s = await openAt(browser, { width, height }, theme);
          try {
            await openChat(s, chats[seat], true);
            if (inProject) {
              await expect(s.page.getByTestId('letibot-breadcrumb')).toBeVisible({
                timeout: 20_000,
              });
            }
            await expect(s.page.getByTestId('letibot-status-bar')).toContainText(
              inProject ? '419k' : '41k',
            );
            await s.page.waitForTimeout(400);
            await shoot(s.page, 'header-breadcrumb', state, testInfo);
            if (inProject) {
              const shown = await checkRow(s.page, width, true);
              testInfo.annotations.push({ type: 'facts', description: shown.join(',') });
            } else {
              await expect(s.page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
            }
            await checkReflow(s.page, {
              feature: 'header-breadcrumb',
              surface: header(s.page),
              allowEllipsis: [
                s.page.getByTestId('model-selector-button'),
                s.page.getByTestId('letibot-crumb-project'),
                s.page.getByTestId('letibot-status-llm'),
                s.page.getByTestId('header-conversation-title'),
              ],
            });
            expect(s.errors).toEqual([]);
          } finally {
            await close(s);
            await mock.dispose();
          }
        });
      }
    }
  });
}

test('the project crumb opens the project page', async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await seedSessions(mock);
  await shapeStatus(mock);
  const s = await openAt(browser, { width: 1440, height: 900 }, 'light');
  try {
    await openChat(s, chats[IN_PROJECT], true);
    await s.page.getByTestId('letibot-crumb-project').click();
    await expect(s.page.getByTestId('letibot-projects-panel')).toBeVisible({ timeout: 15_000 });
  } finally {
    await close(s);
    await mock.dispose();
  }
});
