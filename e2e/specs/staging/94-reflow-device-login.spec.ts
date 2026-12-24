import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { BASE_URL, PASSWORD, USERS } from './helpers';
import type { Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The reflow gate for sign-in by code: the TV page waiting and expired, and the phone's
 * /activate page as a person, as an admin with the account list, and with a typed code refused.
 * Every viewport including 1080p and 720p TVs and the phone in landscape, both themes.
 */
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1280, 720],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

/** One code for every /activate row: looking at it does not spend it. */
let userCode = '';
test.beforeAll(async () => {
  const anon = await pwRequest.newContext({ baseURL: BASE_URL });
  const res = await anon.post('/api/auth/device/code', {
    data: { name: 'Living room TV with a long name for the layout' },
  });
  expect(res.ok()).toBeTruthy();
  userCode = (await res.json()).user_code;
  await anon.dispose();
});

const FAKE_CODE = {
  device_code: 'reflow-device-code',
  user_code: 'BCDF-GHJK',
  verification_uri: '/activate',
  verification_uri_complete: '/activate?code=BCDF-GHJK',
  expires_in: 600,
  interval: 5,
};

/** The TV rows draw from a fixed code so a hundred page loads do not spend the code limit. */
async function fakeDevice(page: Page, poll: 'authorization_pending' | 'expired_token') {
  await page.route('**/api/auth/device/code', (route) => route.fulfill({ json: FAKE_CODE }));
  await page.route('**/api/auth/device/token', (route) =>
    route.fulfill({ status: 400, json: { error: poll, interval: 1 } }),
  );
}

async function openAt(
  browser: Browser,
  viewport: { width: number; height: number },
  theme: Theme,
  who: Who | null,
) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript((chosen) => localStorage.setItem('color-theme', chosen), theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  if (who) {
    await page.goto('/login');
    await page.getByLabel('Email').fill(USERS[who].email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByTestId('login-button').click();
    await page.waitForURL(/\/c\//, { timeout: 30_000 });
  }
  return { context, page, errors };
}

type Row = {
  id: string;
  who: Who | null;
  arrange: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
};

const ROWS: Row[] = [
  {
    id: 'device-login-tv',
    who: null,
    arrange: async (page) => {
      await fakeDevice(page, 'authorization_pending');
      await page.goto('/device-login');
      await expect(page.getByTestId('device-login-qr')).toBeVisible({ timeout: 20_000 });
    },
    surface: (p) => p.getByTestId('device-login'),
  },
  {
    id: 'device-login-expired',
    who: null,
    arrange: async (page) => {
      await fakeDevice(page, 'expired_token');
      await page.goto('/device-login');
      await expect(page.getByTestId('device-login-new-code')).toBeVisible({ timeout: 20_000 });
    },
    surface: (p) => p.getByTestId('device-login'),
  },
  {
    id: 'activate-person',
    who: 'kid',
    arrange: async (page) => {
      await page.goto(`/activate?code=${userCode}`);
      await expect(page.getByTestId('activate-approve')).toBeVisible({ timeout: 20_000 });
    },
    surface: (p) => p.getByTestId('activate'),
  },
  {
    id: 'activate-admin',
    who: 'alex',
    arrange: async (page) => {
      await page.goto(`/activate?code=${userCode}`);
      await expect(page.getByTestId('activate-accounts')).toBeVisible({ timeout: 20_000 });
    },
    surface: (p) => p.getByTestId('activate'),
  },
  {
    id: 'activate-enter',
    who: 'sam',
    arrange: async (page) => {
      await page.goto('/activate');
      await page.getByTestId('activate-code-input').fill('BCD');
      await page.getByTestId('activate-continue').click();
      await expect(page.getByTestId('activate-error')).toBeVisible();
    },
    surface: (p) => p.getByTestId('activate'),
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const s = await openAt(browser, { width, height }, theme, row.who);
          try {
            await row.arrange(s.page);
            const surface = row.surface(s.page);
            await expect(surface.first()).toBeVisible({ timeout: 20_000 });
            await shoot(s.page, row.id, row.id, testInfo);
            await checkReflow(s.page, { feature: row.id, surface });
            expect(s.errors).toEqual([]);
          } finally {
            await s.context.close();
          }
        });
      }
    }
  });
}
