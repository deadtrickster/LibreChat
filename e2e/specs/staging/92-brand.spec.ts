import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { PASSWORD, USERS } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The letichat mark wherever the app shows one: the login page, the empty chat, the top of the
 * rail or the phone drawer, and Settings > About, through the reflow gate at every viewport and
 * theme. Then the icons the browser and the installed app read: favicons, the manifest, the push
 * badge and the service worker's precache.
 */
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  /* A Galaxy Fold's inner screen in Chrome. */
  [884, 1004],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

const MARK = 'assets/letichat-mark.svg';
const ICONS = [
  'assets/letichat-16.png',
  'assets/letichat-32.png',
  'assets/letichat-48.png',
  'assets/letichat-192.png',
  'assets/letichat-512.png',
  'assets/letichat-touch-180.png',
  'assets/letichat-maskable-512.png',
  'assets/letichat-badge-96.png',
];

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

/** Every brand image on the page is the letichat mark and has loaded; no upstream logo is left. */
async function expectOnlyLetichat(page: Page) {
  const images = await page.locator('img').evaluateAll((els) =>
    (els as HTMLImageElement[]).map((img) => ({
      src: img.getAttribute('src') ?? '',
      loaded: img.complete && img.naturalWidth > 0,
    })),
  );
  expect(
    images.filter((i) => /logo\.svg|favicon-|icon-\d|maskable-icon/.test(i.src)),
    'no image points at an upstream icon name',
  ).toEqual([]);
  for (const image of images.filter((i) => i.src.endsWith(MARK))) {
    expect(image.loaded, `${image.src} has loaded`).toBe(true);
  }
  const icons = await page
    .locator('link[rel="icon"], link[rel="apple-touch-icon"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('href') ?? ''));
  for (const href of icons) {
    expect(href, 'every page icon is a letichat icon').toMatch(
      /^data:|\/?assets\/letichat-[\w-]+\.png$/,
    );
  }
}

async function openAbout(page: Page) {
  const account = page.getByTestId('nav-user');
  const drawer = page.getByTestId('header-open-sidebar-button');
  await expect(account.or(drawer).filter({ visible: true }).first()).toBeVisible();
  if (!(await account.isVisible())) {
    await drawer.click();
  }
  await account.click();
  await page.getByTestId('nav-settings').click();
  await page.getByRole('tab', { name: 'About' }).click();
  await expect(page.getByTestId('about-brand')).toBeVisible();
}

/** The icon rail carries no mark: the brand shows in its header only with labels beside the
 *  icons. The phone drawer's header has none either: one mark per phone screen is the chat
 *  header's. */
async function openRail(page: Page) {
  const drawer = page.getByTestId('header-open-sidebar-button');
  const inDrawer = await drawer.isVisible();
  if (inDrawer) {
    await drawer.click();
    await expect(page.getByTestId('close-sidebar-button')).toBeVisible();
  }
  await expect(page.getByTestId('nav-brand-mark').filter({ visible: true })).toHaveCount(0);
}

/** The rail's top, or the drawer's header where the drawer replaces the rail. The rail's
 *  toggle reads open while its panel is shut, as a phone held sideways starts. */
const railTop = (page: Page) =>
  page
    .getByTestId('nav-brand-mark')
    .filter({ visible: true })
    .locator('..')
    .or(page.getByTestId('close-sidebar-button').locator('..'))
    .or(page.getByTestId('open-sidebar-button').filter({ visible: true }).locator('..'));

type Row = {
  id: string;
  /** Logged out: the row opens this page itself. */
  loggedOut?: string;
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  /** What must show the mark at this size; empty where the app hides it there. */
  marks: (page: Page, width: number, height: number) => Locator[];
  focus?: boolean;
};

const ROWS: Row[] = [
  {
    id: 'brand-login',
    loggedOut: '/login',
    surface: (page) => page.getByTestId('auth-brand-mark').locator('..'),
    marks: (page) => [page.getByTestId('auth-brand-mark')],
    focus: false,
  },
  {
    /* The agents landing with no agent chosen: the mark is the default agent avatar. The landing
       hides itself on a screen under 500px tall. */
    id: 'brand-empty-chat',
    arrange: async (page) => {
      await page.goto('/c/new?endpoint=agents');
      await expect(page.getByTestId('text-input')).toBeVisible();
    },
    surface: (page) => page.getByTestId('composer-surface').first(),
    marks: (page, _w, height) =>
      height > 500 ? [page.getByTestId('letichat-mark').filter({ visible: true }).first()] : [],
  },
  {
    id: 'brand-rail-top',
    arrange: openRail,
    surface: railTop,
    marks: () => [],
  },
  {
    id: 'brand-about',
    arrange: openAbout,
    surface: (page) => page.getByTestId('settings-dialog'),
    marks: (page) => [page.getByTestId('about-brand').locator('img')],
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const ctx = await context(browser, width, height, theme);
          const page = await ctx.newPage();
          try {
            if (row.loggedOut) {
              await page.goto(row.loggedOut);
              await expect(page.getByLabel('Email')).toBeVisible();
            } else {
              await logIn(page);
            }
            await row.arrange?.(page);
            for (const mark of row.marks(page, width, height)) {
              await expect(mark, `${row.id}: the mark is on screen`).toBeVisible();
            }
            await shoot(page, row.id, row.id, testInfo);
            await expectOnlyLetichat(page);
            await checkReflow(page, {
              feature: row.id,
              surface: row.surface(page),
              focus: row.focus,
            });
          } finally {
            await ctx.close();
          }
        });
      }
    }
  });
}

test('favicons, manifest, push badge and precache are the letichat icons', async ({ request }) => {
  const html = await (await request.get('/')).text();
  const links = [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/g)].map(
    (m) => m[1],
  );
  expect(links.length, 'the shell declares its icons').toBeGreaterThanOrEqual(4);
  for (const href of links) {
    expect(href).toMatch(/^assets\/letichat-/);
  }

  const manifest = (await (await request.get('/manifest.webmanifest')).json()) as {
    name: string;
    theme_color: string;
    icons: { src: string; sizes: string; purpose?: string }[];
  };
  expect(manifest.name).toBe('letichat');
  expect(manifest.theme_color).not.toBe('#009688');
  for (const icon of manifest.icons) {
    expect(icon.src).toMatch(/^assets\/letichat-/);
  }
  expect(manifest.icons.map((i) => i.purpose ?? 'any')).toEqual(
    expect.arrayContaining(['any', 'maskable', 'monochrome']),
  );

  for (const path of [...ICONS, ...links, ...manifest.icons.map((i) => i.src)]) {
    const res = await request.get(`/${path}`);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type'], path).toBe('image/png');
  }
  const mark = await request.get(`/${MARK}`);
  expect(mark.status()).toBe(200);
  expect(mark.headers()['content-type']).toMatch(/^image\/svg\+xml/);
  const ico = await request.get('/favicon.ico');
  expect(ico.status()).toBe(200);
  expect((await ico.body()).subarray(0, 4).toString('hex'), 'an ICO header').toBe('00000100');

  const sw = await (await request.get('/sw.js')).text();
  for (const icon of ICONS) {
    expect(sw, `the worker precaches ${icon}`).toContain(`"${icon}"`);
  }
  expect(sw).not.toMatch(/favicon-\d|icon-192x192|maskable-icon/);

  const push = await (await request.get('/sw-push.js')).text();
  expect(push).toContain('assets/letichat-192.png');
  expect(push).toContain('assets/letichat-badge-96.png');
});
