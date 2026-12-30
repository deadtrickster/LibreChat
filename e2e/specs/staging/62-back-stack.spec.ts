import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Session } from './helpers';
import { close, open, send, waitForAnswer } from './helpers';

/**
 * Back on a phone, as the Android app does it: an open dialog, menu or drawer closes first, then
 * history goes back one screen. Every entry must be a screen the person saw, so Back never lands
 * on an empty new chat they already left.
 */
const PHONE = { width: 390, height: 844 };

/** The Android app's overlay rule, verbatim. 'closed', or 'none' and the app goes back. */
const OVERLAY_BACK = `(function () {
  function shown(e) { return e.getClientRects().length > 0; }
  var open = Array.prototype.some.call(
    document.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"],[aria-modal="true"]'), shown);
  if (open) {
    (document.activeElement || document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    return 'closed';
  }
  var close = document.getElementById('close-sidebar-button');
  if (close && document.documentElement.hasAttribute('data-drawer-nav') && shown(close)) {
    close.click();
    return 'closed';
  }
  return 'none';
})()`;

async function back(page: Page): Promise<'closed' | 'back'> {
  if ((await page.evaluate(OVERLAY_BACK)) === 'closed') {
    return 'closed';
  }
  await page.goBack();
  return 'back';
}

const depth = (page: Page) => page.evaluate(() => history.length);
const path = (page: Page) => new URL(page.url()).pathname;
const drawerClose = (page: Page) => page.getByTestId('close-sidebar-button');

async function openDrawer(page: Page) {
  await page.getByTestId('header-open-sidebar-button').click();
  await expect(drawerClose(page)).toBeVisible();
}

async function switchPanel(page: Page, name: string) {
  await page.getByTestId('panel-switcher-button').click();
  await page.locator('[role^="menuitem"]', { hasText: name }).click();
  await expect(page.locator('[role="menu"]:visible')).toHaveCount(0);
}

/** Sends from the new chat on screen and waits for the chat it becomes. */
async function firstTurn(s: Session, text: string): Promise<string> {
  await send(s.page, text);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = path(s.page).split('/')[2];
  await waitForAnswer(s, id);
  return id;
}

test('back on a phone closes what is open, then walks only the screens the person saw', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true, isMobile: true });
  const { page } = s;
  try {
    const before = page.url();
    await page.goto('/c/new');
    await expect(page.getByTestId('text-input')).toBeVisible();
    const start = await depth(page);

    // The first turn makes the new chat into the chat: no second entry for the empty one.
    const a = await firstTurn(s, 'back stack: apples');
    expect(await depth(page)).toBe(start);

    /* A panel switch in the drawer is not a screen. The drawer is one: it owns the entry Back
       steps out of, which is the only reason the history is one deeper here. */
    await openDrawer(page);
    await switchPanel(page, 'Sessions');
    await expect(page.getByTestId('letibot-sessions-panel')).toBeVisible();
    await switchPanel(page, 'Chat History');
    expect(await depth(page)).toBe(start + 1);
    expect(await back(page)).toBe('closed');
    await expect(drawerClose(page)).toBeHidden();
    expect(path(page)).toBe(`/c/${a}`);

    await page.getByTestId('header-new-chat-button').click();
    await page.waitForURL(/\/c\/new/);
    const b = await firstTurn(s, 'back stack: pears');
    expect(await depth(page)).toBe(start + 1);

    /* A chat opened from the drawer is one screen, not two: the navigation lands on top of the
       entry the drawer had just pushed, and the hook steps past it — Back leaves the chat instead
       of stopping on a drawer that is already closed. */
    await openDrawer(page);
    await page.locator(`[data-testid="convo-item"][data-conversation-id="${a}"]`).click();
    await page.waitForURL(new RegExp(`/c/${a}$`));
    await expect(drawerClose(page)).toBeHidden();
    expect(await depth(page)).toBe(start + 2);

    // A dialog is not a screen either; Back closes it, then the drawer under it.
    // One entry above the chat — the drawer's. The dialog takes none, which is why Back closes it
    // without moving through the history at all.
    await openDrawer(page);
    await page.getByTestId('nav-user').click();
    await page.getByTestId('nav-settings').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('tablist')).toBeVisible();
    expect(await depth(page)).toBe(start + 3);
    expect(await back(page)).toBe('closed');
    await expect(dialog).toHaveCount(0);
    // The account menu fades out after the dialog; until then Back would close it, not the drawer.
    await expect(page.locator('[role="menu"]:visible')).toHaveCount(0);
    if (await drawerClose(page).isVisible()) {
      expect(await back(page)).toBe('closed');
      await expect(drawerClose(page)).toBeHidden();
    }
    expect(path(page)).toBe(`/c/${a}`);

    // Back walks the chats in the order they were seen, then to the screen before them.
    expect(await back(page)).toBe('back');
    await expect(page).toHaveURL(new RegExp(`/c/${b}$`));
    await expect(page.getByTestId('text-input')).toBeVisible();
    expect(await back(page)).toBe('back');
    await expect(page).toHaveURL(new RegExp(`/c/${a}$`));
    await expect(page.getByTestId('text-input')).toBeVisible();
    // The router keeps its index on every entry, or a later Back reads a stale one.
    expect(await page.evaluate(() => typeof (history.state as { idx?: unknown })?.idx)).toBe(
      'number',
    );
    expect(await back(page)).toBe('back');
    expect(page.url()).toBe(before);
  } finally {
    await close(s);
  }
});
