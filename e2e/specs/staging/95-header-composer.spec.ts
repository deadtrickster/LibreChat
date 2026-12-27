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
 * A letibot session's header and composer stack, the way a tablet showed them: four session chips
 * that must stay readable or move into one more menu, a pending card pill and the status line above
 * the composer on one column, and a message whose long paths wrap inside it. Every viewport from a
 * small phone to 1080p, the phone in landscape and the 900px tablet, in both themes. Each test
 * takes its shot before it checks anything, so an older image still leaves its before shots.
 */
const SEAT = 'artifacts-header@staging';
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [900, 1000],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

/** A provider path in front of the model id, as a self-hosted door names it. */
const LLM_LABEL = 'deepseek41/deepseek-v4.1-flash';
const SPILL = '/home/user/.cache/letibot/gc/box2.example.test/s-1797541287947235456/tmp/spill';
const OPENER =
  `[monitor] beyond the ask: wrote ${SPILL}/touch-image-test.js outside the worktree; ` +
  `added a skip to ${SPILL}/touch-image-area.js; added a skip to ${SPILL}/old-layout-test.js, ` +
  'and 3 more';

async function seedHead(mock: APIRequestContext) {
  expect((await mock.post('/_mock/head/reset')).ok()).toBeTruthy();
  expect((await mock.post('/_mock/head/models', { data: { models: [SEAT] } })).ok()).toBeTruthy();
  const llms = await mock.post('/_mock/head/llms', {
    data: {
      models: [
        { id: 'deepseek-v4.1-flash', label: LLM_LABEL, window: 524288, hosting: 'self' },
        { id: 'glm-5.4', label: 'GLM 5.4', window: 200000, hosting: 'self' },
      ],
    },
  });
  expect(llms.ok()).toBeTruthy();
}

async function shapeStatus(mock: APIRequestContext) {
  const shaped = await mock.post('/_mock/head/status', {
    data: {
      [SEAT]: { resident: 424000, window: 524288, cached_pct: 99, priority: 'interactive' },
    },
  });
  expect(shaped.ok()).toBeTruthy();
}

async function openAt(
  browser: Browser,
  viewport: { width: number; height: number },
  theme: Theme,
  /* The tablet in the report had the rail, not the open sidebar. */
  nav = false,
) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ chosen, open }) => {
      try {
        localStorage.setItem('unifiedSidebarExpanded', String(open));
        localStorage.setItem('color-theme', chosen);
      } catch {
        /* a sandboxed frame */
      }
    },
    { chosen: theme, open: nav },
  );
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

/** The chat survives worker restarts through this file: a failed test starts the next worker, and
 *  a second chat on the seat would raise the card island over the header. */
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'header-composer-chat.json');
let chatId = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  if (fs.existsSync(CHAT_FILE)) {
    /* The head keeps the card and the doors it was seeded with: a reset here would clear them. */
    chatId = (JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')) as { id: string }).id;
    await mock.dispose();
    return;
  }
  await seedHead(mock);
  const s = await openAt(browser, { width: 1280, height: 900 }, 'light');
  try {
    const key = await s.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
    await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEAT)}`);
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    /* Any opener but `1` is answered with a tool row and a card, which leaves one card waiting. */
    await send(s.page, OPENER);
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    chatId = conversationId(s.page);
    await waitForAnswer(s, chatId, 'One question before I go on');
    fs.writeFileSync(CHAT_FILE, JSON.stringify({ id: chatId }));
  } finally {
    await close(s);
    await mock.dispose();
  }
});

const header = (page: Page) => page.getByTestId('chat-header');

/** The header's session controls: each chip on screen shows its whole value, the rest are in the
 *  more menu, and the four together are the drawer, model, mode and priority. */
async function checkChips(page: Page, width: number) {
  const row = page.getByTestId('letibot-chip-row');
  const folded = (await row.count()) === 0;
  if (folded) {
    /* A narrow pane keeps the phone's arrangement: the rows live in the header's one overflow. */
    expect(width, 'only a narrow pane folds the chips away').toBeLessThan(1024);
    await page.getByTestId('header-overflow-menu').click();
    await expect(page.getByTestId('letibot-model-open')).toContainText(LLM_LABEL);
    await page.keyboard.press('Escape');
    return;
  }
  const shown = Number(await row.getAttribute('data-fit'));
  const chips = [
    'letibot-model-chip',
    'letibot-mode-chip',
    'letibot-drawer-open',
    'letibot-priority-chip',
  ];
  for (const [index, id] of chips.entries()) {
    await expect(page.getByTestId(id)).toHaveCount(index < shown ? 1 : 0);
  }
  if (shown >= 1) {
    const model = page.getByTestId('letibot-model-chip');
    await expect(model, 'the provider path is in the tooltip, not the chip').toHaveText(
      'deepseek-v4.1-flash',
    );
    await expect(model).toHaveAttribute('aria-label', `Model: ${LLM_LABEL}`);
  }
  /* No chip on screen is cut: its value span shows all of its text. */
  const cut = await row.evaluate((el) =>
    Array.from(el.querySelectorAll<HTMLElement>(':scope > button span.truncate'))
      .filter((span) => span.scrollWidth > span.clientWidth + 1)
      .map((span) => span.textContent),
  );
  expect(cut, 'chips cut to a stub').toEqual([]);
  if (shown < chips.length) {
    await page.getByTestId('letibot-chip-more').click();
    if (shown < 4) {
      await expect(page.getByRole('menuitemradio', { name: 'Interactive' })).toHaveAttribute(
        'aria-checked',
        'true',
      );
    }
    if (shown < 3) {
      await expect(page.getByRole('menuitem', { name: /^Subagents/ })).toBeVisible();
    }
    await page.keyboard.press('Escape');
  }
}

/** The session's facts ride the header row, inside it, and the composer stack keeps no line of
 *  its own for them: the pill sits on the composer. */
async function checkComposerStack(page: Page) {
  const pill = page.getByTestId('card-expand');
  const header = page.getByTestId('chat-header');
  const bar = header.getByTestId('letibot-status-bar');
  await expect(pill).toBeVisible();
  await expect(bar).toBeVisible();
  const [h, b] = await Promise.all([header.boundingBox(), bar.boundingBox()]);
  expect(h && b, 'both boxes measured').toBeTruthy();
  expect(b!.y >= h!.y && b!.y + b!.height <= h!.y + h!.height, 'facts inside the header row').toBe(
    true,
  );
  const border = await bar.evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(border, 'the facts draw no box of their own').toBe('0px');
}

/** The opener's paths break inside the message instead of running past it; code keeps its rule. */
async function checkWrap(page: Page) {
  const message = page.locator('.message-content', { hasText: 'beyond the ask' }).first();
  await message.scrollIntoViewIfNeeded();
  const facts = await message.evaluate((el) => ({
    wrap: getComputedStyle(el).overflowWrap,
    overflow: el.scrollWidth - el.clientWidth,
  }));
  expect(facts.wrap).toBe('anywhere');
  expect(facts.overflow, 'no sideways overflow').toBeLessThanOrEqual(1);
  const pre = await page.evaluate(() => {
    const host = document.querySelector('.message-content');
    if (!host) {
      return null;
    }
    const probe = document.createElement('pre');
    host.appendChild(probe);
    const wrap = getComputedStyle(probe).overflowWrap;
    probe.remove();
    return wrap;
  });
  expect(pre, 'a code block keeps the normal rule').toBe('normal');
}

async function arrange(page: Page) {
  /* The card comes up open; the report's strip is the folded pill. */
  const collapse = page.getByTestId('card-collapse');
  await expect(collapse.or(page.getByTestId('card-expand'))).toBeVisible({ timeout: 30_000 });
  if (await collapse.isVisible()) {
    await collapse.click();
  }
  await expect(page.getByTestId('card-expand')).toBeVisible();
  /* Narrow headers delete the context first; the state dot says the facts arrived. */
  await expect(page.getByTestId('letibot-state-dot')).toBeVisible();
}

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const theme of THEMES) {
      test(`header-composer ${theme}`, async ({ browser }, testInfo) => {
        const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
        await shapeStatus(mock);
        const s = await openAt(browser, { width, height }, theme);
        try {
          await openChat(s, chatId, true);
          await arrange(s.page);
          await s.page.waitForTimeout(400);
          await shoot(s.page, 'header-composer', 'page', testInfo);
          await checkChips(s.page, width);
          await checkComposerStack(s.page);
          await checkWrap(s.page);
          await checkReflow(s.page, {
            feature: 'header-chips',
            surface: header(s.page),
            layers: [s.page.getByTestId('composer-surface').first()],
            allowEllipsis: [
              s.page.getByTestId('model-selector-button'),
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
  });
}

test('900x1000 with the sidebar open keeps the chips readable', async ({ browser }, testInfo) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await shapeStatus(mock);
  const s = await openAt(browser, { width: 900, height: 1000 }, 'dark', true);
  try {
    await openChat(s, chatId, true);
    await arrange(s.page);
    await shoot(s.page, 'header-composer', 'sidebar-open', testInfo);
    await checkChips(s.page, 900);
  } finally {
    await close(s);
    await mock.dispose();
  }
});
