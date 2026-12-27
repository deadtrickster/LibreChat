import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { close, open, startChat } from './helpers';

/** Counts each time a menu appears on the page, so a close that reopens for a frame shows up. */
async function watchMenus(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __menuShows: number };
    w.__menuShows = 0;
    const visible = () =>
      [...document.querySelectorAll<HTMLElement>('[role="menu"]')].some(
        (el) => el.checkVisibility() && el.getBoundingClientRect().height > 0,
      );
    const w2 = window as unknown as { __menuOpacity: number[] };
    w2.__menuOpacity = [];
    const opacity = () => {
      const menu = document.querySelector<HTMLElement>('[role="menu"]');
      return menu == null ? 0 : Number(getComputedStyle(menu).opacity);
    };
    let shown = visible();
    const check = () => {
      const now = visible();
      if (now && !shown) {
        w.__menuShows += 1;
      }
      shown = now;
    };
    new MutationObserver(check).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    /* A frame-long reopen may leave no mutation between two checks: sample every frame too. */
    const frame = () => {
      check();
      w2.__menuOpacity.push(opacity());
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

const shows = (page: Page) =>
  page.evaluate(() => (window as unknown as { __menuShows: number }).__menuShows);

async function toggleTwice(page: Page, trigger: Locator, press: (t: Locator) => Promise<void>) {
  await watchMenus(page);
  await press(trigger);
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(400);
  const before = await page.evaluate(
    () => (window as unknown as { __menuOpacity: number[] }).__menuOpacity.length,
  );
  await press(trigger);
  await page.waitForTimeout(1_000);
  /* A clean close only fades: the menu's opacity never rises again after the second press. */
  const fade = await page.evaluate(
    (from) => (window as unknown as { __menuOpacity: number[] }).__menuOpacity.slice(from),
    before,
  );
  const rises = fade.filter((value, i) => i > 0 && value > fade[i - 1] + 0.01);
  expect(rises, `opacity after the second press: ${fade.join(',')}`).toEqual([]);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(await shows(page)).toBe(1);
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1128, height: 1252 },
]) {
  test(`a second tap on the header menu button closes it, touch ${viewport.width}`, async ({
    browser,
  }) => {
    const s = await open(browser, 'alex', { viewport, hasTouch: true, isMobile: true });
    try {
      await startChat(s, 'hello there');
      const trigger = s.page.getByTestId('header-overflow-menu');
      await toggleTwice(s.page, trigger, (t) => t.tap());
    } finally {
      await close(s);
    }
  });
}

test('a second click on the header menu button closes it, mouse', async ({ browser }) => {
  /* The overflow menu is the compact header's: a tablet-wide window with a mouse. */
  const s = await open(browser, 'alex', { viewport: { width: 1024, height: 768 } });
  try {
    await startChat(s, 'hello there');
    const trigger = s.page.getByTestId('header-overflow-menu');
    await toggleTwice(s.page, trigger, (t) => t.click());
  } finally {
    await close(s);
  }
});
