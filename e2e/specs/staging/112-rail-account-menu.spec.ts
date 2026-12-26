import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { PASSWORD, USERS } from './helpers';
import type { Who } from './helpers';

/**
 * The rail keeps the daily panels; the builders and libraries open from the account menu. Every
 * account is offered the same panels as before, wherever they sit: the panel ids are written out
 * per account so two builds can be compared, and the rail and the open menu are shot.
 */
const SHOTS = process.env.E2E_SHOTS_DIR ?? '';
const REPORT = process.env.E2E_REPORT_DIR ?? '';
const SIZES: [number, number][] = [
  [320, 640],
  [390, 844],
  [844, 390],
  [1440, 900],
];

async function login(browser: Browser, who: Who, size: [number, number], theme: string) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    hasTouch: size[0] < 1024,
  });
  await context.addInitScript((chosen) => {
    try {
      localStorage.setItem('navVisible', 'false');
      localStorage.setItem('color-theme', chosen);
    } catch {
      /* a sandboxed frame */
    }
  }, theme);
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function shoot(page: Page, name: string) {
  if (SHOTS === '') {
    return;
  }
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Every panel the account is offered, in the rail, its hidden targets or the drawer. */
async function panelIds(page: Page): Promise<string[]> {
  const ids = await page
    .locator('[data-testid^="nav-panel-"]')
    .evaluateAll((all) => all.map((el) => el.getAttribute('data-testid') ?? ''));
  return [...new Set(ids)].sort();
}

for (const who of ['alex', 'kid'] as const) {
  test(`${who} is offered the same panels, the builders from the account menu`, async ({
    browser,
  }) => {
    const { context, page } = await login(browser, who, [1440, 900], 'light');
    try {
      const ids = await panelIds(page);
      const rail = await page
        .getByTestId('nav-rail')
        .locator('[data-testid^="nav-panel-"]:visible')
        .evaluateAll((all) => all.map((el) => el.getAttribute('data-testid') ?? ''));
      await page.getByTestId('nav-user').filter({ visible: true }).first().click();
      const menu = await page
        .locator('[data-testid^="nav-menu-panel-"]')
        .evaluateAll((all) => all.map((el) => el.getAttribute('data-testid') ?? ''));
      // A link mounts once its config query answers; the menu, opened later, may list it first.
      const wanted = menu.map((item) => item.replace('nav-menu-', 'nav-'));
      await expect.poll(() => panelIds(page)).toEqual(expect.arrayContaining(wanted));
      if (REPORT !== '') {
        fs.writeFileSync(
          path.join(REPORT, `panels-${who}.json`),
          JSON.stringify({ ids: await panelIds(page), first: ids, rail, menu }, null, 2),
        );
      }
    } finally {
      await context.close();
    }
  });
}

for (const [width, height] of SIZES) {
  for (const theme of ['light', 'dark']) {
    test(`rail and account menu ${width}x${height} ${theme}`, async ({ browser }) => {
      const { context, page } = await login(browser, 'alex', [width, height], theme);
      try {
        const phone = width < 768;
        if (phone) {
          await page.getByTestId('header-open-sidebar-button').click();
        }
        await shoot(page, `rail-${width}x${height}-${theme}`);
        await page.getByTestId('nav-user').filter({ visible: true }).first().click();
        await expect(page.getByRole('menu').first()).toBeVisible();
        await shoot(page, `account-menu-${width}x${height}-${theme}`);
      } finally {
        await context.close();
      }
    });
  }
}
