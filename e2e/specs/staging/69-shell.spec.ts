import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { BASE_URL, PASSWORD, USERS, close, open, send, waitForAnswer } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The app as a phone shell: Back closes what covers the screen, offline is said before a send
 * fails, the app version replaces a download link that leads nowhere inside the app, the
 * download page reads on a phone, a share lands at its start, an unknown address is a page and
 * not a crash, and a toast stays clear of the header. Then reflow rows for the new surfaces.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const PHONE = { width: 390, height: 844 };
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

const overlayDepth = (page: Page) =>
  page.evaluate(
    () => (history.state as { lcOverlay?: { depth?: number } } | null)?.lcOverlay?.depth ?? 0,
  );

/**
 * The service worker installs on a fresh context's first load and may reload the page as it
 * takes control; going offline before that would measure the reload, not the app.
 */
async function settleWorker(page: Page) {
  await page
    .evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) =>
          navigator.serviceWorker.addEventListener('controllerchange', resolve),
        );
      }
    })
    .catch(() => undefined);
  await page.waitForLoadState('load');
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
}

/** The Android app's bridge as its document-start script leaves it. */
async function asAndroidApp(page: Page, available: boolean) {
  await page.addInitScript((newer) => {
    (window as unknown as { __letichat: unknown }).__letichat = {
      version: '0.3.0',
      checkUpdate: () =>
        Promise.resolve({ available: newer, versionName: newer ? '0.4.0' : '0.3.0' }),
    };
  }, available);
}

async function openSettings(page: Page, tab?: string) {
  const account = page.getByTestId('nav-user');
  const drawer = page.getByTestId('header-open-sidebar-button');
  await expect(account.or(drawer).filter({ visible: true }).first()).toBeVisible();
  if (!(await account.isVisible())) {
    await drawer.click();
  }
  await account.click();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
  if (tab) {
    await page.getByRole('tab', { name: tab }).click();
  }
}

test('Back closes the artifact sheet on a phone and stays in the chat', async ({ browser }) => {
  test.setTimeout(120_000);
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true, isMobile: true });
  try {
    await s.page.goto('/c/new');
    await send(s.page, 'e2e-mermaid the morning routine');
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const chat = new URL(s.page.url()).pathname;
    await waitForAnswer(s, chat.split('/')[2]);
    const opener = s.page.getByRole('button', { name: 'Open as artifact' }).first();
    await expect(opener).toBeVisible({ timeout: 30_000 });

    await opener.click();
    const sheet = s.page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    expect(await overlayDepth(s.page)).toBe(1);
    await s.page.goBack();
    await expect(sheet).toHaveCount(0);
    expect(new URL(s.page.url()).pathname).toBe(chat);
    await expect(s.page.getByTestId('text-input')).toBeVisible();

    // Closed in the page, the sheet takes its entry back off: the next Back is not a dead one.
    // Once opened, the diagram stays a row that opens the sheet again.
    await s.page.getByText('Mermaid diagram', { exact: true }).first().click();
    await expect(sheet).toBeVisible();
    await expect.poll(() => overlayDepth(s.page)).toBe(1);
    await sheet.getByRole('button', { name: 'Close' }).last().click();
    await expect(sheet).toHaveCount(0);
    await expect.poll(() => overlayDepth(s.page)).toBe(0);
    expect(new URL(s.page.url()).pathname).toBe(chat);
  } finally {
    await close(s);
  }
});

test('Back steps out of a thread, then out of a room, and the address stays', async ({
  browser,
}) => {
  const s = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    const key = await s.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok()).toBeTruthy();
    const seeded = await mock.post('/_mock/head/rooms', {
      data: {
        rooms: [
          {
            room: 'host',
            members: 2,
            lines: [
              { text: 'the gate is red', unread: false },
              { text: 'say it again', thread: 1, unread: false },
            ],
          },
        ],
        foreign: [],
      },
    });
    expect(seeded.ok()).toBeTruthy();

    await s.page.goto('/c/new');
    const panel = s.page.getByTestId('letibot-rooms-panel');
    const button = s.page.getByTestId('nav-panel-letibot-rooms');
    await expect(button).toBeVisible();
    if (!(await panel.isVisible())) {
      await button.click();
    }
    const url = s.page.url();
    const row = panel.locator('[data-testid="letibot-room-row"][data-room="host"]');
    await row.click();
    await expect(panel.getByTestId('letibot-room-composer')).toBeVisible();
    await panel.getByTestId('letibot-room-thread').click();
    await expect(panel.locator('[data-testid="letibot-room-message"]')).toHaveCount(2);

    await s.page.goBack();
    await expect(panel.getByTestId('letibot-room-thread')).toBeVisible();
    await s.page.goBack();
    await expect(row).toBeVisible();
    expect(s.page.url()).toBe(url);

    // The panel's own back button leaves no entry behind for Back to find.
    await row.click();
    await expect(panel.getByTestId('letibot-room-composer')).toBeVisible();
    await panel.getByTestId('letibot-room-back').click();
    await expect(row).toBeVisible();
    await expect.poll(() => overlayDepth(s.page)).toBe(0);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('offline is said before a send, and the message waits in the composer', async ({
  browser,
}) => {
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true });
  try {
    await s.page.goto('/c/new');
    const input = s.page.getByTestId('text-input');
    await expect(input).toBeVisible();
    const notice = s.page.getByTestId('offline-notice');
    await expect(notice).toHaveCount(0);
    await settleWorker(s.page);

    await s.context.setOffline(true);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("You're offline");
    await input.fill('kept while offline');
    await input.press('Enter');
    await expect(notice).toContainText('was not sent');
    await expect(input).toHaveValue('kept while offline');
    expect(new URL(s.page.url()).pathname).toBe('/c/new');
    await expect(s.page.getByText('Error connecting to server')).toHaveCount(0);

    await s.context.setOffline(false);
    await expect(notice).toHaveCount(0);
    await expect(input).toHaveValue('kept while offline');
    await s.page.getByTestId('send-button').click();
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  } finally {
    await s.context.setOffline(false).catch(() => undefined);
    await close(s);
  }
});

/* Playwright's offline mode does not reach the service worker's own fetches, so the worker's
   fallback is covered by swOffline.spec.ts; here the page it serves is checked as a page. */
test('the offline page names the state, offers a retry and reloads when online', async ({
  request,
}) => {
  const res = await request.get('/offline.html');
  expect(res.status()).toBe(200);
  expect(res.headers()['cache-control']).toContain('no-store');
  const html = await res.text();
  expect(html).toContain("You're offline");
  expect(html).toContain('id="retry"');
  expect(html).toContain("addEventListener('online'");
  const sw = await (await request.get('/sw.js')).text();
  expect(sw).toContain('sw-offline.js');
});

test('inside the Android app About shows the app version and asks it for an update', async ({
  browser,
}) => {
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true });
  try {
    await asAndroidApp(s.page, true);
    await s.page.goto('/c/new');
    await openSettings(s.page, 'About');
    await expect(s.page.getByTestId('about-android-app')).toHaveCount(0);
    const row = s.page.getByTestId('about-android-installed');
    await expect(row).toContainText('This app: version 0.3.0');
    await row.getByTestId('about-android-check').click();
    await expect(row).toContainText('Version 0.4.0 is ready');
  } finally {
    await close(s);
  }
});

test('Settings opens General on notifications first', async ({ browser }) => {
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true });
  try {
    await openSettings(s.page, 'General');
    const dialog = s.page.getByTestId('settings-dialog');
    const first = dialog.getByText('Notifications', { exact: true }).first();
    const later = dialog.getByText('Appearance', { exact: true }).first();
    await expect(first).toBeVisible();
    const [a, b] = [await first.boundingBox(), await later.boundingBox()];
    expect(a!.y).toBeLessThan(b!.y);
  } finally {
    await close(s);
  }
});

test('the download page reads on a phone, /download leads to it, and app links are served', async ({
  browser,
}) => {
  const anon = await pwRequest.newContext({ baseURL: BASE_URL, maxRedirects: 0 });
  try {
    const bare = await anon.get('/download');
    expect(bare.status()).toBe(302);
    expect(bare.headers().location).toBe('/download/android');
    const links = await anon.get('/.well-known/assetlinks.json');
    expect(links.status()).toBe(200);
    expect(links.headers()['content-type']).toMatch(/^application\/json/);
    const body = (await links.json()) as { target: { sha256_cert_fingerprints: string[] } }[];
    expect(body[0].target.sha256_cert_fingerprints[0]).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  } finally {
    await anon.dispose();
  }

  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 } });
  const page = await ctx.newPage();
  try {
    await page.goto('/download/android');
    const hash = page.locator('code');
    await expect(hash).toBeVisible();
    const box = await hash.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(412);
    await expect(page.locator('main svg')).toBeVisible();
    await page.getByRole('link', { name: /Back to the chats/ }).click();
    await page.waitForURL(/\/(login|c\/)/);
  } finally {
    await ctx.close();
  }
});

test('a share fills the composer from its start and leaves the address', async ({ browser }) => {
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true });
  try {
    const manifest = (await (await s.api.get('/manifest.webmanifest')).json()) as {
      description?: string;
      share_target?: { action: string; method: string; params: Record<string, string> };
    };
    expect(manifest.description).toMatch(/letichat/);
    expect(manifest.share_target).toMatchObject({
      action: 'c/new',
      method: 'GET',
      params: { title: 'share_title', text: 'share_text', url: 'share_url' },
    });

    const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of the shared note`).join(
      '\n',
    );
    const query = new URLSearchParams({
      share_title: 'Shared subject',
      share_text: long,
      share_url: 'https://example.test/shared',
    });
    await s.page.goto(`/c/new?${query}`);
    const input = s.page.getByTestId('text-input');
    await expect(input).toHaveValue(/^Shared subject\nline 1 of/);
    await expect(input).toHaveValue(/example\.test\/shared$/);
    await expect.poll(() => input.evaluate((el) => el.scrollTop)).toBe(0);
    await expect.poll(() => new URL(s.page.url()).search).toBe('');

    await s.page.goto('/c/new?prompt=from%20a%20link');
    await expect(input).toHaveValue('from a link');
    await expect.poll(() => new URL(s.page.url()).search).toBe('');
  } finally {
    await close(s);
  }
});

test('an unknown address is a not-found page with the way back', async ({ browser }) => {
  const s = await open(browser, 'alex', { viewport: PHONE });
  try {
    await s.page.goto('/no-such-place');
    const page = s.page.getByTestId('route-not-found');
    await expect(page).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(s.page.getByText('Status::')).toHaveCount(0);
    await expect(s.page.getByText('Oops!')).toHaveCount(0);
    await s.page.getByTestId('route-not-found-home').click();
    await expect(s.page.getByTestId('text-input')).toBeVisible();
  } finally {
    await close(s);
  }
});

test('the conversation-not-found toast sits below the header', async ({ browser }) => {
  const s = await open(browser, 'alex', { viewport: PHONE });
  try {
    await s.page.goto('/c/000000000000000000000000');
    const toast = s.page.locator('.alert-root', { hasText: 'Conversation not found' });
    await expect(toast).toBeVisible({ timeout: 30_000 });
    const header = await s.page.getByTestId('header-open-sidebar-button').boundingBox();
    const box = await toast.boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  } finally {
    await close(s);
  }
});

test('the first paint carries the mark', async ({ request }) => {
  const html = await (await request.get('/login')).text();
  expect(html).toMatch(/<div id="loading-container">\s*<!--[^>]*-->\s*<svg\s+class="boot-mark"/);
});

/* Reflow rows: the new surfaces at every viewport, light and dark. */
type Row = {
  id: string;
  loggedOut?: string;
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  focus?: boolean;
};

async function context(browser: Browser, width: number, height: number, theme: Theme) {
  const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 768 });
  await ctx.addInitScript(
    ({ nav, chosen }) => {
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
    },
    { nav: String(width >= 768), chosen: theme },
  );
  return ctx;
}

async function logIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
}

const ROWS: Row[] = [
  {
    id: 'shell-not-found',
    arrange: async (page) => {
      await page.goto('/no-such-place');
    },
    surface: (page) => page.getByTestId('route-not-found'),
  },
  {
    id: 'shell-offline-notice',
    arrange: async (page) => {
      await settleWorker(page);
      await page.context().setOffline(true);
      const input = page.getByTestId('text-input');
      await input.fill('kept while offline');
      await input.press('Enter');
      await expect(page.getByTestId('offline-notice')).toContainText('was not sent');
    },
    surface: (page) => page.getByTestId('offline-notice'),
    focus: false,
  },
  {
    id: 'shell-about-app',
    arrange: async (page) => {
      await asAndroidApp(page, false);
      await page.reload();
      await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
      await openSettings(page, 'About');
      await page.getByTestId('about-android-check').click();
      await expect(page.getByTestId('about-android-installed')).toContainText('newest version');
    },
    surface: (page) => page.getByTestId('about-android-installed'),
  },
  {
    id: 'shell-offline-page',
    loggedOut: '/offline.html',
    arrange: async (page) => {
      await expect(page.getByRole('heading', { name: "You're offline" })).toBeVisible();
    },
    surface: (page) => page.locator('body'),
  },
  {
    id: 'shell-download',
    loggedOut: '/download/android',
    surface: (page) => page.locator('main'),
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const ctx = await context(browser, width, height, theme);
          const page = await ctx.newPage();
          try {
            if (row.loggedOut) {
              await page.emulateMedia({ colorScheme: theme });
              await page.goto(row.loggedOut);
            } else {
              await logIn(page);
            }
            await row.arrange?.(page);
            await shoot(page, row.id, row.id, testInfo);
            await checkReflow(page, {
              feature: row.id,
              surface: row.surface(page),
              focus: row.focus,
            });
          } finally {
            await ctx.setOffline(false).catch(() => undefined);
            await ctx.close();
          }
        });
      }
    }
  });
}
