import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page, TestInfo } from '@playwright/test';
import { PASSWORD, USERS, apiAs, close, conversationId, send, waitForAnswer } from './helpers';
import type { Session } from './helpers';

/**
 * The chat's chrome as the 12-24 user stories found it: the phone overflow menu, the header's
 * title and chips, the picker on a session chat, the rail on a short screen, the login controls
 * and the sideways phone. Each step says what a person sees, with a shot per theme.
 */
const SHOTS = process.env.E2E_SHOTS_DIR ?? '';
const SESSION = 'artifacts@staging';
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.copyFileSync(testInfo.outputPath(`${name}.png`), path.join(SHOTS, `${name}.png`));
  }
}

async function login(
  browser: Browser,
  viewport: { width: number; height: number },
  theme: Theme,
  touch = viewport.width < 768,
): Promise<Session> {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
  await context.addInitScript((chosen) => {
    try {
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
  return { who: 'alex', context, page, api, userId, errors };
}

/** One letibot chat for the whole file, with a long title, made once. */
let sessionChat = '';
const TITLE = 'Plan the artifact store migration for the spring release';

test.beforeAll(async ({ browser }) => {
  const s = await login(browser, { width: 1440, height: 900 }, 'light');
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, 'chrome check');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  sessionChat = conversationId(s.page);
  await waitForAnswer(s, sessionChat);
  const renamed = await s.api.post('/api/convos/update', {
    data: { arg: { conversationId: sessionChat, title: TITLE } },
  });
  expect(renamed.ok()).toBeTruthy();
  await close(s);
});

async function openSession(s: Session) {
  await s.page.goto(`/c/${sessionChat}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await expect(s.page.getByTestId('model-selector-button')).toContainText('artifacts');
}

const shownMenu = (page: Page) => page.locator('[role="menu"]:visible').last();

/** Menus fade in and out: a shot waits for the motion to end. */
const settled = (page: Page) => page.waitForTimeout(400);

for (const theme of THEMES) {
  test(`phone overflow: groups, whole mode text, way back (${theme})`, async ({
    browser,
  }, testInfo) => {
    const s = await login(browser, { width: 344, height: 882 }, theme);
    await openSession(s);
    const page = s.page;

    /* The header: the title keeps a readable measure beside the picker, on two lines. */
    const title = page.getByTestId('header-conversation-title');
    await expect(title).toBeVisible();
    expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(70);
    await expect(page.getByTestId('header-new-chat-button')).toBeHidden();
    await shot(page, testInfo, `phone-header-344-${theme}`);

    await page.getByTestId('header-overflow-menu').click();
    const menu = shownMenu(page);
    await expect(menu).toBeVisible();
    const rows = await menu.locator('[role^="menuitem"]').count();
    expect(rows, 'the top list is a short list').toBeLessThanOrEqual(24);
    await expect(menu.getByRole('menuitem', { name: 'New chat' })).toBeVisible();
    await expect(page.getByTestId('header-section-mode')).toContainText('Mode');
    await expect(menu.locator('[id^="header-verb-"]')).toHaveCount(0);
    await settled(page);
    await shot(page, testInfo, `phone-overflow-344-${theme}`);

    await page.getByTestId('header-section-mode').click();
    await expect(page.getByTestId('header-section-back')).toBeFocused();
    for (const mode of ['default', 'writes-allowed', 'allow-all']) {
      const about = page.getByTestId(`letibot-mode-${mode}-about`);
      if ((await about.count()) === 0) {
        continue;
      }
      const whole = await about.evaluate(
        (node) =>
          node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1,
      );
      expect(whole, `${mode}: the description is shown whole`).toBe(true);
    }
    await settled(page);
    await shot(page, testInfo, `phone-overflow-mode-344-${theme}`);

    await page.getByTestId('header-section-back').click();
    await expect(page.getByTestId('header-section-mode')).toBeVisible();
    await page.getByTestId('header-section-commands').click();
    await expect(page.getByRole('menuitem', { name: '/compact' })).toBeVisible();
    await settled(page);
    await shot(page, testInfo, `phone-overflow-commands-344-${theme}`);
    await page.keyboard.press('Escape');

    /* Opened again, the menu starts at its top list. */
    await page.getByTestId('header-overflow-menu').click();
    await expect(page.getByTestId('header-section-mode')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(s.errors).toEqual([]);
    await close(s);
  });

  test(`a phone held sideways opens on the chat (${theme})`, async ({ browser }, testInfo) => {
    const s = await login(browser, { width: 882, height: 344 }, theme, true);
    await openSession(s);
    const rail = s.page.getByTestId('nav-rail');
    await expect(rail).toBeVisible();
    const aside = rail.locator('xpath=ancestor::aside[1]');
    const width = (await aside.boundingBox())!.width;
    expect(width, 'the side panel stays closed: the rail alone').toBeLessThan(140);
    /* The account stays in reach at the foot of the rail. */
    const foot = s.page.getByTestId('rail-foot');
    const box = (await foot.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(344 + 1);
    await shot(s.page, testInfo, `landscape-882x344-${theme}`);
    await close(s);
  });

  test(`the picker names the session and points to the others (${theme})`, async ({
    browser,
  }, testInfo) => {
    const s = await login(browser, { width: 1440, height: 900 }, theme);
    await openSession(s);
    await s.page.getByTestId('model-selector-button').click();
    const current = s.page.getByTestId('model-selector-letibot-current');
    await expect(current).toContainText(SESSION);
    await expect(current).toHaveAttribute('aria-selected', 'true');
    await expect(s.page.locator('#model-search')).toHaveAttribute('aria-label', /search/i);
    await shot(s.page, testInfo, `picker-session-1440-${theme}`);
    await s.page.getByTestId('model-selector-letibot-sessions').click();
    await expect(s.page.getByRole('heading', { name: 'Sessions' })).toBeVisible();
    await close(s);
  });

  test(`picker search lists each agent once (${theme})`, async ({ browser }, testInfo) => {
    const s = await login(browser, { width: 390, height: 844 }, theme);
    await s.page.getByTestId('model-selector-button').click();
    await s.page.locator('#model-search').fill('mock');
    /* The search list, not the short one: the Mock endpoint's own models show only there. */
    await expect(s.page.getByRole('option', { name: /^mock-chat\b(?!-)/ })).toBeVisible();
    await expect(s.page.getByRole('option', { name: /Mock Assistant/ })).toHaveCount(1);
    await expect(s.page.getByRole('option', { name: /Mock Helper/ })).toHaveCount(1);
    await shot(s.page, testInfo, `picker-search-390-${theme}`);
    await close(s);
  });

  test(`wide header chips use the room they have (${theme})`, async ({ browser }, testInfo) => {
    const s = await login(browser, { width: 1812, height: 1000 }, theme);
    await openSession(s);
    const chips = s.page.getByTestId('header-session-chips').locator('button span.truncate');
    await expect(chips.first()).toBeVisible();
    for (let i = 0; i < (await chips.count()); i++) {
      const cut = await chips.nth(i).evaluate((node) => node.scrollWidth > node.clientWidth + 1);
      expect(cut, `chip ${i} is cut while the bar has room`).toBe(false);
    }
    await shot(s.page, testInfo, `header-wide-1812-${theme}`);
    await close(s);
  });

  test(`rail: labels toggle shows its state, tooltips do not pile up (${theme})`, async ({
    browser,
  }, testInfo) => {
    const s = await login(browser, { width: 1440, height: 900 }, theme, false);
    /* The toggle's state is its fill, the pressed fill of the nav buttons: on and off differ. */
    const toggle = s.page.getByTestId('rail-labels-toggle');
    const fill = () => toggle.evaluate((node) => getComputedStyle(node).backgroundColor);
    const first = await fill();
    const pressed = await toggle.getAttribute('aria-pressed');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', pressed === 'true' ? 'false' : 'true');
    await s.page.mouse.move(700, 500);
    await expect.poll(fill).not.toBe(first);
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
      await toggle.click();
      await s.page.mouse.move(700, 500);
    }
    await shot(s.page, testInfo, `rail-labels-1440-${theme}`);
    await s.page.getByTestId('nav-rail').getByTestId('close-sidebar-button').focus();
    for (let i = 0; i < 5; i++) {
      await s.page.keyboard.press('Tab');
      await s.page.waitForTimeout(60);
    }
    await s.page.waitForTimeout(250);
    expect(await s.page.locator('.tooltip:visible').count()).toBeLessThanOrEqual(1);
    await shot(s.page, testInfo, `rail-tab-1440-${theme}`);
    await close(s);
  });

  test(`login controls say what they are (${theme})`, async ({ browser }, testInfo) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript((chosen) => localStorage.setItem('color-theme', chosen), theme);
    const page = await context.newPage();
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Toggle theme' })).toContainText('Theme');
    await expect(page.getByRole('button', { name: 'Toggle high contrast' })).toContainText(
      'Contrast',
    );
    await shot(page, testInfo, `login-390-${theme}`);
    await context.close();
  });

  test(`phone drawer on a letibot panel: no marketplace row, one title (${theme})`, async ({
    browser,
  }, testInfo) => {
    const s = await login(browser, { width: 390, height: 844 }, theme);
    await expect(s.page.getByTestId('header-brand-mark')).toBeVisible();
    await s.page.getByTestId('header-open-sidebar-button').click();
    await s.page.getByTestId('panel-switcher-button').click();
    await s.page.locator('[role^="menuitem"]', { hasText: 'Sessions' }).click();
    await expect(s.page.getByTestId('nav-agents-marketplace-button')).toHaveCount(0);
    await expect(s.page.getByRole('heading', { name: 'Sessions' })).toHaveClass(/sr-only/);
    await expect(s.page.locator('[role="menu"]:visible')).toHaveCount(0);
    await settled(s.page);
    await shot(s.page, testInfo, `drawer-sessions-390-${theme}`);
    await close(s);
  });
}

for (const theme of THEMES) {
  test(`a phone's landing names the agent once its title settles (${theme})`, async ({
    browser,
  }, testInfo) => {
    const s = await login(browser, { width: 344, height: 882 }, theme);
    await s.page.goto('/c/new');
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await expect(s.page.getByTestId('model-selector-loading')).toHaveCount(0);
    await s.page.waitForTimeout(2500);
    await shot(s.page, testInfo, `landing-344-${theme}`);
    await close(s);
  });
}
