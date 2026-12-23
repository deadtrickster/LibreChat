import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, PASSWORD, startChat, USERS } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The app's own surfaces outside letibot rendering, through the reflow gate at every viewport and
 * theme, then the boxes each fix sets, read directly.
 */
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

async function loggedIn(browser: Browser, width: number, height: number, theme: Theme) {
  const ctx = await context(browser, width, height, theme);
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

async function openSidebar(page: Page) {
  const open = page.getByTestId('header-open-sidebar-button');
  if (await open.isVisible().catch(() => false)) {
    await open.click();
  }
  await expect(page.getByTestId('chat-filter-menu')).toBeVisible();
}

const sidebarHeader = (page: Page) =>
  page
    .locator('div')
    .filter({ has: page.getByTestId('panel-switcher-button') })
    .filter({ has: page.getByTestId('nav-user') })
    .last();
const sidebarList = (page: Page) =>
  page.locator('nav').filter({ has: page.getByTestId('chat-filter-menu') });
const toolbar = (page: Page) =>
  page
    .locator('div.group')
    .filter({ has: page.getByTestId('copy-response-button') })
    .last();
const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();

type Row = {
  id: string;
  /** A page a logged-out visitor opens; without it the row logs in first. */
  anonymous?: string;
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  layers?: (page: Page) => Locator[];
  /** Phone rows skip the wider viewports, wide rows the phones. */
  only?: 'phone' | 'wide';
  /** False inside a modal: the stop before the surface is behind the dialog's focus trap. */
  focus?: boolean;
};

let chatId = '';

const ROWS: Row[] = [
  { id: 'sidebar-header', only: 'phone', arrange: openSidebar, surface: sidebarHeader },
  { id: 'sidebar-sections', arrange: openSidebar, surface: sidebarList },
  {
    id: 'auth-login-signup',
    anonymous: '/login',
    surface: (p) => p.getByRole('link', { name: 'Sign up' }).locator('xpath=..'),
  },
  {
    id: 'auth-register-login',
    anonymous: '/register',
    surface: (p) => p.getByRole('link', { name: 'Login' }).locator('xpath=..'),
  },
  {
    id: 'auth-forgot',
    anonymous: '/forgot-password',
    surface: (p) => p.getByRole('link', { name: 'Back to Login' }).first(),
  },
  {
    id: 'settings-close',
    arrange: async (page) => {
      await openSidebar(page);
      await page.getByTestId('nav-user').click();
      await page.getByTestId('nav-settings').click();
      await expect(page.getByRole('button', { name: 'Close Settings' })).toBeVisible();
      // The dialog zooms in; measure it at rest.
      await page.waitForTimeout(500);
    },
    surface: (p) => p.getByRole('button', { name: 'Close Settings' }),
    focus: false,
  },
  {
    id: 'message-toolbar',
    arrange: async (page) => {
      await page.goto(`/c/${chatId}`);
      await expect(page.getByTestId('copy-response-button').last()).toBeVisible();
    },
    surface: toolbar,
  },
  {
    id: 'landing-greeting',
    only: 'wide',
    surface: composer,
    layers: (p) => [header(p), p.getByText('Default agent with image generation'), composer(p)],
  },
];

test.beforeAll(async ({ browser }) => {
  const { ctx, page } = await loggedIn(browser, 1400, 900, 'light');
  const { api, userId } = await apiAs('alex');
  const s: Session = { who: 'alex', context: ctx, page, api, userId, errors: [] };
  // A draft typed while the landing settles can be wiped once; the second try lands.
  chatId = await startChat(s, 'A question for the toolbar row').catch(() =>
    startChat(s, 'A question for the toolbar row'),
  );
  await close(s);
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    for (const row of ROWS) {
      if ((row.only === 'phone' && width >= 768) || (row.only === 'wide' && width < 768)) {
        continue;
      }
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          let ctx;
          let page: Page;
          if (row.anonymous) {
            ctx = await context(browser, width, height, theme);
            page = await ctx.newPage();
            await page.goto(row.anonymous);
          } else {
            ({ ctx, page } = await loggedIn(browser, width, height, theme));
          }
          try {
            await row.arrange?.(page);
            await expect(row.surface(page).first()).toBeVisible();
            await page.waitForLoadState('load');
            await shoot(page, row.id, row.id, testInfo);
            await checkReflow(page, {
              feature: row.id,
              surface: row.surface(page),
              layers: row.layers?.(page),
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

test.describe('fixes', () => {
  const box = async (l: Locator) => {
    const b = await l.boundingBox();
    expect(b, 'the control is laid out').not.toBeNull();
    return b!;
  };
  const atLeast40 = async (l: Locator, name: string) => {
    const b = await box(l);
    expect(b.width, `${name} width`).toBeGreaterThanOrEqual(40);
    expect(b.height, `${name} height`).toBeGreaterThanOrEqual(40);
  };

  test('the phone sidebar controls are 40px', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      await openSidebar(page);
      await atLeast40(page.getByTestId('nav-new-chat-fab'), 'new chat');
      await atLeast40(page.getByTestId('nav-user'), 'account');
      await atLeast40(page.getByTestId('chat-filter-menu'), 'chat filter');
      await atLeast40(page.getByRole('button', { name: 'All projects' }).first(), 'all projects');
      await atLeast40(page.getByTestId('convo-options-trigger').first(), 'conversation menu');
      const chats = await box(page.getByRole('button', { name: 'Chats', exact: true }));
      expect(chats.height, 'chats heading').toBeGreaterThanOrEqual(40);
    } finally {
      await ctx.close();
    }
  });

  test('the sign-in links are 40px tall on a phone', async ({ browser }) => {
    const ctx = await context(browser, 390, 844, 'light');
    const page = await ctx.newPage();
    try {
      for (const [path, name] of [
        ['/login', 'Sign up'],
        ['/register', 'Login'],
        ['/forgot-password', 'Back to Login'],
      ]) {
        await page.goto(path);
        const link = await box(page.getByRole('link', { name }).first());
        expect(link.height, `${name} on ${path}`).toBeGreaterThanOrEqual(40);
      }
    } finally {
      await ctx.close();
    }
  });

  test('the settings close button is 40px on a phone', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      await openSidebar(page);
      await page.getByTestId('nav-user').click();
      await page.getByTestId('nav-settings').click();
      const closeButton = page.getByRole('button', { name: 'Close Settings' });
      await expect(closeButton).toBeVisible();
      await page.waitForTimeout(500);
      await atLeast40(closeButton, 'close settings');
    } finally {
      await ctx.close();
    }
  });

  test('the message toolbar is 40px on a phone and compact on a desktop', async ({ browser }) => {
    for (const [width, height, wide] of [
      [390, 844, false],
      [1440, 900, true],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await page.goto(`/c/${chatId}`);
        const copy = page.getByTestId('copy-response-button').last();
        if (wide) {
          expect((await box(copy)).height, 'desktop copy').toBeLessThan(36);
        } else {
          await atLeast40(copy, 'copy');
          await atLeast40(page.getByTestId('regenerate-generation-button').last(), 'regenerate');
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('a phone on its side keeps the greeting out from under the header', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 844, 390, 'light');
    try {
      await page.goto('/c/new');
      await expect(page.getByTestId('text-input')).toBeVisible();
      await expect(page.getByText('Default agent with image generation')).toBeHidden();
      const bottom = await box(composer(page));
      expect(bottom.y + bottom.height).toBeLessThanOrEqual(390);
    } finally {
      await ctx.close();
    }
  });

  test('the invite dialog names the owner of a chat nobody has joined', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await page.goto(`/c/${chatId}`);
      await page.getByTestId('convo-item').first().hover();
      await page.getByRole('button', { name: 'Conversation Menu Options' }).first().click();
      await page.getByRole('menuitem', { name: /invite people/i }).click();
      const members = page.getByRole('list', { name: 'Members' });
      await expect(members).toContainText('Alex');
      await expect(members).not.toContainText(/[0-9a-f]{24}/);
    } finally {
      await ctx.close();
    }
  });
});
