import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { MOCK_URL, close, expectAlive, open } from './helpers';
import type { Session } from './helpers';

/**
 * The sidebar rail's icons can be read without a hover, and a reload lands on the pane the user
 * was in: the side panel, the drawer on a phone, a room inside the rooms panel, the settings
 * section. A `?panel=` link wins over the stored panel.
 */
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
/** Links that go to a page rather than open a panel. */
const ROUTE_LINKS = new Set(['insights', 'mindmap', 'library']);
const ROOMS = [
  { room: 'host', members: 3, lines: [{ text: 'rail labels e2e' }] },
  { room: 'rail-e2e', members: 2, lines: [{ text: 'the room a reload returns to' }] },
];

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedHead(mock: APIRequestContext) {
  const reset = await mock.post('/_mock/head/reset');
  expect(reset.ok(), `mock reset: ${reset.status()}`).toBeTruthy();
  const rooms = await mock.post('/_mock/head/rooms', { data: { rooms: ROOMS } });
  expect(rooms.ok(), `seed rooms: ${rooms.status()}`).toBeTruthy();
}

async function openWith(
  browser: Browser,
  viewport: { width: number; height: number },
  touch = false,
) {
  const s = await open(browser, 'alex', {
    viewport,
    hasTouch: touch,
    isMobile: touch && viewport.width < 768,
  });
  // Once per tab: a panel kept by an earlier spec's run is cleared, and every later reload of the
  // tab keeps what this spec chose.
  await s.context.addInitScript(() => {
    try {
      if (sessionStorage.getItem('e2e-rail-init') == null) {
        sessionStorage.setItem('e2e-rail-init', '1');
        localStorage.removeItem('side:panel');
        localStorage.removeItem('railLabels');
      }
    } catch {
      /* a sandboxed frame */
    }
  });
  await letibotKey(s);
  // The init script's one clearing run happens here, before the test chooses anything.
  await s.page.reload();
  await expect(s.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return s;
}

async function reload(page: Page) {
  await page.reload();
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
}

async function shot(page: Page, name: string) {
  if (SHOTS_DIR !== '') {
    await page.screenshot({ path: `${SHOTS_DIR}/rail-reload/${name}.png` });
  }
}

/** The panels the rail offers once the head has answered (rooms arrive after it does). A panel
 *  the account menu opens keeps only a hidden shortcut target in the rail. */
async function railPanels(page: Page): Promise<string[]> {
  await expect(page.getByTestId('nav-panel-letibot-rooms').first()).toBeAttached({
    timeout: 20_000,
  });
  const ids = await page
    .getByTestId('nav-rail')
    .locator('[data-testid^="nav-panel-"]:not([hidden])')
    .evaluateAll((els) =>
      els.map((el) => el.getAttribute('data-testid')!.slice('nav-panel-'.length)),
    );
  return ids.filter((id) => !ROUTE_LINKS.has(id));
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await seedHead(mock);
  await mock.dispose();
});

test('desktop: a reload lands on each panel, the room and the settings section', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const s = await openWith(browser, { width: 1440, height: 900 });
  const { page } = s;
  try {
    await reload(page);
    const panels = await railPanels(page);
    expect(panels).toEqual(expect.arrayContaining(['conversations', 'letibot-rooms']));

    for (const id of panels) {
      const button = page.getByTestId('nav-rail').getByTestId(`nav-panel-${id}`);
      if ((await button.getAttribute('aria-pressed')) !== 'true') {
        await button.click();
      }
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await reload(page);
      await expect(
        page.getByTestId('nav-rail').getByTestId(`nav-panel-${id}`),
        `reload lands on ${id}`,
      ).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
      await expect(page.getByTestId('close-sidebar-button')).toBeVisible();
    }

    // The room inside the rooms panel.
    await page.getByTestId('nav-rail').getByTestId('nav-panel-letibot-rooms').click();
    const panel = page.getByTestId('letibot-rooms-panel');
    await panel.locator('[data-testid="letibot-room-row"][data-room="rail-e2e"] button').click();
    await expect(panel.getByTestId('letibot-room-back')).toBeVisible();
    await reload(page);
    await expect(panel.getByTestId('letibot-room-back')).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByText('the room a reload returns to')).toBeVisible();
    await panel.getByTestId('letibot-room-back').click();
    await shot(page, '1440-rooms');

    // The settings section.
    await page.getByTestId('nav-user').click();
    await page.getByTestId('nav-settings').click();
    const dialog = page.getByTestId('settings-dialog');
    await dialog.getByRole('tab', { name: 'Chat' }).click();
    await expect(page).toHaveURL(/[?&]settings=chat/);
    await reload(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: 'Chat' })).toHaveAttribute('data-state', 'active');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page).not.toHaveURL(/settings=/);

    // A deep link wins over the stored panel, and leaves the address clean.
    await page.getByTestId('nav-rail').getByTestId('nav-panel-conversations').click();
    await page.goto('/c/new?panel=letibot-rooms');
    await expect(
      page.getByTestId('nav-rail').getByTestId('nav-panel-letibot-rooms'),
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
    await expect(page).not.toHaveURL(/panel=/);
    await expectAlive(s);
  } finally {
    await close(s);
  }
});

test('desktop: tooltips and names on every icon, labels kept across a reload', async ({
  browser,
}) => {
  const s = await openWith(browser, { width: 1440, height: 900 });
  const { page } = s;
  try {
    const rail = page.getByTestId('nav-rail');
    await expect(rail.getByTestId('nav-panel-letibot-rooms')).toBeAttached({ timeout: 20_000 });
    for (const control of await rail.locator('button:not([hidden]), a[href]').all()) {
      expect(await control.getAttribute('aria-label'), await control.innerHTML()).toBeTruthy();
    }
    await rail.getByTestId('nav-panel-letibot-rooms').hover();
    await expect(page.getByRole('tooltip').filter({ hasText: 'Rooms' })).toBeVisible();

    await expect(rail.getByTestId('rail-label')).toHaveCount(0);
    await rail.getByTestId('rail-labels-toggle').click();
    const panels = await rail.locator('[data-testid^="nav-panel-"]:not([hidden])').count();
    await expect(rail.getByTestId('rail-label')).not.toHaveCount(0);
    expect(await rail.getByTestId('rail-label').count()).toBeGreaterThanOrEqual(panels + 3);
    await reload(page);
    await expect(rail).toHaveAttribute('data-labelled', '');
    await shot(page, '1440-labels');
    await rail.getByTestId('rail-labels-toggle').click();
    await expect(rail.getByTestId('rail-label')).toHaveCount(0);
  } finally {
    await close(s);
  }
});

test('tablet: labels by default on touch, a long press names an icon, 40px targets', async ({
  browser,
}) => {
  const s = await openWith(browser, { width: 820, height: 1180 }, true);
  const { page } = s;
  try {
    const rail = page.getByTestId('nav-rail');
    const rooms = rail.getByTestId('nav-panel-letibot-rooms');
    await expect(rooms).toBeAttached({ timeout: 20_000 });
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    if (coarse) {
      await expect(rail).toHaveAttribute('data-labelled', '');
      await rail.getByTestId('rail-labels-toggle').click();
    }
    await expect(rail).not.toHaveAttribute('data-labelled', '');

    const box = (await rooms.boundingBox())!;
    await rooms.dispatchEvent('pointerdown', {
      pointerType: 'touch',
      clientX: box.x + 4,
      clientY: box.y + 4,
    });
    await page.waitForTimeout(700);
    await expect(page.getByTestId('rail-label-peek')).toHaveText('Rooms');
    await shot(page, '820-peek');
    await rooms.dispatchEvent('pointerup', { pointerType: 'touch' });

    if (coarse) {
      for (const control of await rail
        .locator('[data-testid^="nav-panel-"]:not([hidden])')
        .all()) {
        const b = (await control.boundingBox())!;
        expect(
          Math.min(b.width, b.height),
          await control.getAttribute('data-testid'),
        ).toBeGreaterThanOrEqual(40);
      }
    }
  } finally {
    await close(s);
  }
});

test('phone: every switcher entry has words, and a reload reopens the drawer on its panel', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const s = await openWith(browser, { width: 390, height: 844 }, true);
  const { page } = s;
  try {
    await reload(page);
    await page.getByTestId('header-open-sidebar-button').click();
    const drawer = page.locator('#mobile-drawer');
    await expect(drawer.getByTestId('nav-panel-letibot-rooms')).toBeAttached({ timeout: 20_000 });
    const ids = (
      await drawer
        .locator('[data-testid^="nav-panel-"]')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.slice(10)))
    ).filter((id) => !ROUTE_LINKS.has(id));

    await drawer.getByTestId('panel-switcher-button').click();
    const items = page.getByRole('menu').locator('[role^="menuitem"]');
    await expect(items.first()).toBeVisible();
    const words = await items.allInnerTexts();
    expect(words.length).toBeGreaterThanOrEqual(ids.length);
    for (const word of words) {
      expect(word.trim(), 'a switcher entry with no words').not.toBe('');
    }
    for (const item of await items.all()) {
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    }
    await shot(page, '390-switcher');
    await page.keyboard.press('Escape');

    for (const id of ids) {
      if (!(await page.getByTestId('close-sidebar-button').isVisible())) {
        await page.getByTestId('header-open-sidebar-button').click();
      }
      const target = drawer.getByTestId(`nav-panel-${id}`);
      await drawer.getByTestId('panel-switcher-button').click();
      // The switcher's entry carries the link's id as its element id.
      await page.locator(`[role="menu"] [id="nav-panel-${id}"]`).click();
      // The account menus stay mounted and hidden; the switcher's own menu unmounts on close.
      await expect(page.getByRole('menu', { name: 'Control Panel' })).toHaveCount(0);
      await expect(target).toHaveAttribute('aria-pressed', 'true');
      const name = (await drawer.getByTestId('panel-switcher-button').innerText()).trim();
      expect(name).not.toBe('');

      await reload(page);
      await expect(
        page.getByTestId('close-sidebar-button'),
        `drawer reopened on ${id}`,
      ).toBeVisible({
        timeout: 20_000,
      });
      await expect(drawer.getByTestId(`nav-panel-${id}`)).toHaveAttribute('aria-pressed', 'true', {
        timeout: 20_000,
      });
      await expect(drawer.getByTestId('panel-switcher-button')).toHaveText(name);
    }

    // A closed drawer stays closed across a reload.
    await page.getByTestId('close-sidebar-button').click();
    await expect(page.getByTestId('close-sidebar-button')).toHaveCount(0);
    await reload(page);
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('close-sidebar-button')).toHaveCount(0);
    await expectAlive(s);
  } finally {
    await close(s);
  }
});
