import { expect, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { apiAs, landingSettled, USERS, PASSWORD } from './helpers';
import type { Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * A child's account by role: Kid (USER) and Pip (KID) are refused the operator's surfaces on the
 * server and not offered them in the page, while Alex (ADMIN) keeps every one. Then the panes the
 * role table changes, measured at every width, light and dark.
 */

const KIDS: Who[] = ['kid', 'pip'];
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
  [884, 1104],
];
const THEMES = ['light', 'dark'] as const;

test.beforeAll(async () => {
  const { api: admin, userId: alexId } = await apiAs('alex');
  const { userId: kidId } = await apiAs('kid');
  const res = await admin.put(`/api/assistant/family/${kidId}/guardianship`, {
    data: { guardians: [alexId], ageBand: 'child8' },
  });
  expect(res.ok(), `guardianship ${res.status()}`).toBeTruthy();
  await admin.dispose();
});

async function endpointNames(api: APIRequestContext): Promise<string[]> {
  const res = await api.get('/api/endpoints');
  expect(res.ok()).toBeTruthy();
  return Object.keys(await res.json());
}

test.describe('the server, by role', () => {
  for (const who of KIDS) {
    test(`${who}: letibot, keys and account controls are refused`, async () => {
      const { api } = await apiAs(who);
      expect(await endpointNames(api)).not.toContain('letibot');
      for (const path of [
        '/api/letibot/rooms?endpoint=letibot',
        '/api/letibot/attention?endpoint=letibot',
        '/api/letibot/sessions?endpoint=letibot',
        '/api/letibot/seats?endpoint=letibot',
      ]) {
        const res = await api.get(path);
        expect(res.status(), path).toBe(403);
      }
      expect((await api.put('/api/keys', { data: { name: 'letibot', value: 'k' } })).status()).toBe(
        403,
      );
      expect((await api.post('/api/convos/archive/all', { data: {} })).status()).toBe(403);
      expect((await api.delete('/api/convos/all')).status()).toBe(403);
      expect((await api.post('/api/push/prefs', { data: { cards: true } })).status()).toBe(403);
      const memories = await api.patch('/api/memories/preferences', { data: { memories: false } });
      expect(memories.status()).toBe(403);
      expect((await api.post('/api/auth/2fa/enable', { data: {} })).status()).toBe(403);
      expect((await api.delete('/api/user/delete')).status()).toBe(403);
      expect((await api.get('/api/projects')).status()).toBe(403);
      expect((await api.get('/api/prompts/groups')).status()).toBe(403);
      const ask = await api.post('/api/social/contacts/requests', { data: { to: 'sam' } });
      expect(ask.status()).toBe(403);
      await api.dispose();
    });

    test(`${who}: the library is its role's bases only`, async () => {
      const { api } = await apiAs(who);
      const status = await (await api.get('/api/library/status')).json();
      expect(status).toEqual({ enabled: true, share: true });
      const adult = await api.post('/api/library/page', {
        data: { cite: 'e2ebook.12.p0123456789ab' },
      });
      expect(adult.status()).toBe(404);
      const kids = await api.post('/api/library/page', { data: { cite: 'e2edoc.-.s1' } });
      expect(kids.ok()).toBeTruthy();
      expect((await api.get('/api/library/pageimg?book=e2ebook&page=12')).status()).toBe(404);
      const bases = (await (await api.get('/api/library/bases')).json()).bases;
      expect(bases.map((b: { base: string }) => b.base).sort()).toEqual(['kids', 'stem-wiki']);
      await api.dispose();
    });

    test(`${who}: only the MCP servers named for its role`, async () => {
      const { api } = await apiAs(who);
      const res = await api.get('/api/mcp/servers');
      expect(res.ok()).toBeTruthy();
      const names = Object.keys(await res.json()).sort();
      expect(names).toEqual(['counter', 'games', 'imagegen']);
      await api.dispose();
    });
  }

  test('a request to a child goes to its guardian, who answers it', async () => {
    /* Only an adult role sends requests; Alex, the guardian, is the one adult seeded here. */
    const { api: kid, userId: kidId } = await apiAs('kid');
    const { api: alex } = await apiAs('alex');
    const sent = await alex.post('/api/social/contacts/requests', { data: { to: 'kid' } });
    expect(sent.ok(), `request ${sent.status()}`).toBeTruthy();
    const { requestId } = await sent.json();
    expect(await (await kid.get('/api/social/contacts/requests')).json()).toEqual({
      incoming: [],
      outgoing: [],
    });
    const answer = { data: { accept: false } };
    expect((await kid.post(`/api/social/contacts/requests/${requestId}`, answer)).status()).toBe(
      403,
    );
    const listed = await (await alex.get('/api/social/contacts/requests')).json();
    expect(listed.incoming).toEqual(
      expect.arrayContaining([expect.objectContaining({ requestId, forKid: kidId })]),
    );
    const declined = await alex.post(`/api/social/contacts/requests/${requestId}`, {
      data: { accept: false, forKid: kidId },
    });
    expect(declined.ok()).toBeTruthy();
    await Promise.all([kid.dispose(), alex.dispose()]);
  });

  test('alex keeps letibot, every MCP server and every base', async () => {
    const { api } = await apiAs('alex');
    expect(await endpointNames(api)).toContain('letibot');
    const names = Object.keys(await (await api.get('/api/mcp/servers')).json());
    expect(names).toEqual(expect.arrayContaining(['cad', 'probe', 'web', 'home', 'games']));
    const adult = await api.post('/api/library/page', {
      data: { cite: 'e2ebook.12.p0123456789ab' },
    });
    expect(adult.ok()).toBeTruthy();
    const { image_url: imageUrl } = await adult.json();
    expect(imageUrl).toContain('sig=');
    expect((await api.get(imageUrl)).ok()).toBeTruthy();
    await api.dispose();
  });
});

async function openAt(browser: Browser, who: Who, viewport: [number, number], theme: string) {
  const [width, height] = viewport;
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    isMobile: width < 768,
  });
  await context.addInitScript(
    ({ nav, chosen }) => {
      try {
        localStorage.setItem('navVisible', nav);
        localStorage.setItem('color-theme', chosen);
      } catch {
        /* a sandboxed frame */
      }
    },
    { nav: String(width >= 768), chosen: theme },
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { page, context, errors };
}

const drawerWidth = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;

/** The rail, or the drawer where the header offers the sidebar button instead (768 and under). */
async function openNav(page: Page) {
  const button = page.getByTestId('header-open-sidebar-button');
  if (drawerWidth(page) || (await button.isVisible())) {
    await button.click();
    await expect(navSurface(page)).toBeVisible();
  }
}

const navSurface = (page: Page) =>
  page.locator('#mobile-drawer').or(page.getByTestId('nav-rail')).first();

/** Every nav panel id on the rail or in the drawer, and the account menu's text. */
async function offered(page: Page): Promise<{ panels: string[]; menu: string }> {
  await openNav(page);
  const panels = await page
    .locator('[data-testid^="nav-panel-"]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
  await page.getByTestId('nav-user').click();
  const menu = await page.getByRole('menu').first().innerText();
  await page.keyboard.press('Escape');
  return { panels: [...new Set(panels)].sort(), menu };
}

const OPERATOR_PANELS = [
  'nav-panel-letibot-attention',
  'nav-panel-letibot-sessions',
  'nav-panel-letibot-rooms',
  'nav-panel-letibot-boards',
  'nav-panel-memories',
  'nav-panel-bookmarks',
  'nav-panel-mindmap',
];
const MENU_WORDS = ['Agent Builder', 'Prompts', 'Skills', 'MCP Settings', 'Personas'];

test.describe('the page, by role', () => {
  for (const who of KIDS) {
    test(`${who}: no operator panel, builder or account control`, async ({ browser }) => {
      const { page, context, errors } = await openAt(browser, who, [1440, 900], 'light');
      const { panels, menu } = await offered(page);
      for (const id of OPERATOR_PANELS) {
        expect(panels, id).not.toContain(id);
      }
      for (const word of MENU_WORDS) {
        expect(menu, word).not.toContain(word);
      }
      for (const [tab, gone] of [
        [
          'data',
          [
            'Import',
            'Archive all',
            'Provider API keys',
            'Delete all chats',
            'saved memories',
            'TTS cache',
          ],
        ],
        ['account', ['Delete account', 'Two-Factor']],
        ['about', ['Commit', 'Branch', 'Copy diagnostics']],
        ['general', ['letibot']],
        ['chat', ['Toggle command', 'While generating', 'Tool detail', 'Steady streaming']],
        ['speech', ['Engine', 'Decibel', 'en-heart', 'cache TTS', 'persona replies']],
      ] as const) {
        await page.goto(`/c/new?settings=${tab}`);
        const dialog = page.getByTestId('settings-dialog');
        await expect(dialog).toBeVisible();
        const text = await dialog.innerText();
        for (const word of gone) {
          expect(text, `${tab}: ${word}`).not.toContain(word);
        }
      }
      for (const path of ['/boards', '/mindmap', '/skills', '/projects']) {
        await page.goto(path);
        await page.waitForURL(/\/c\/new/, { timeout: 15_000 });
      }
      await expect(page.getByText('New project')).toHaveCount(0);
      /* The seeded agents are Alex's: Kid's guardian is Alex, Pip has none. */
      const contact = page.getByText('Contact:', { exact: false });
      await expect(contact).toHaveCount(who === 'kid' ? 1 : 0);
      await page.goto('/contacts');
      await expect(page.getByText('Add contact')).toHaveCount(0);
      await expect(page.getByText('Requests')).toHaveCount(0);
      expect(errors).toEqual([]);
      await context.close();
    });
  }

  test('alex: every panel, builder and account control is still offered', async ({ browser }) => {
    const { page, context, errors } = await openAt(browser, 'alex', [1440, 900], 'light');
    const { panels, menu } = await offered(page);
    for (const id of [
      'nav-panel-letibot-sessions',
      'nav-panel-letibot-rooms',
      'nav-panel-memories',
      'nav-panel-bookmarks',
    ]) {
      expect(panels, id).toContain(id);
    }
    for (const word of ['Agent Builder', 'Prompts', 'MCP Settings']) {
      expect(menu, word).toContain(word);
    }
    for (const [tab, kept] of [
      ['data', ['Import', 'Archive all', 'Delete all chats']],
      ['account', ['Delete account']],
      ['about', ['Commit', 'Branch']],
    ] as const) {
      await page.goto(`/c/new?settings=${tab}`);
      const text = await page.getByTestId('settings-dialog').innerText();
      for (const word of kept) {
        expect(text, `${tab}: ${word}`).toContain(word);
      }
    }
    expect(errors).toEqual([]);
    await context.close();
  });
});

type Pane = {
  id: string;
  arrange: (page: Page) => Promise<void>;
  surface: (page: Page) => ReturnType<Page['locator']>;
  only?: [number, number];
};

const settingsPane = (tab: string): Pane => ({
  id: `kid-settings-${tab}`,
  arrange: async (page) => {
    await page.goto(`/c/new?settings=${tab}`);
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
  },
  surface: (page) => page.getByTestId('settings-dialog'),
});

const PANES: Pane[] = [
  settingsPane('general'),
  settingsPane('data'),
  settingsPane('account'),
  settingsPane('about'),
  {
    id: 'kid-nav',
    arrange: async (page) => {
      await openNav(page);
    },
    surface: navSurface,
  },
  {
    id: 'kid-library',
    arrange: async (page) => {
      await page.goto('/library');
      await expect(page.getByTestId('library-search')).toBeVisible();
    },
    surface: (page) => page.getByTestId('library-view'),
  },
  {
    id: 'kid-palette',
    arrange: async (page) => {
      await page.getByTestId('composer-palette-button').click();
      await expect(page.getByTestId('composer-palette-search')).toBeVisible();
      await page.waitForTimeout(300);
    },
    surface: (page) =>
      page
        .locator('[data-chat-pane-portal]')
        .filter({ has: page.getByTestId('composer-palette-search') }),
  },
  {
    id: 'kid-tv-account',
    only: [1920, 1080],
    arrange: async (page) => {
      await page.goto('/tv');
      await page.locator('[data-tv-id="open-account"]').click();
      await expect(page.locator('[data-tv-id="back"]')).toBeFocused();
    },
    surface: (page) => page.locator('main.tv-screen'),
  },
  {
    id: 'kid-tv-recent',
    only: [1920, 1080],
    arrange: async (page) => {
      await page.goto('/tv');
      await page.locator('[data-tv-id="open-recent"]').click();
      await expect(page.getByTestId('tv-recent')).toBeVisible();
      await landingSettled(page);
    },
    surface: (page) => page.locator('main.tv-screen'),
  },
];

for (const viewport of VIEWPORTS) {
  const [width, height] = viewport;
  test.describe(`kid panes ${width}x${height}`, () => {
    for (const pane of PANES.filter(
      (p) => !p.only || (p.only[0] === width && p.only[1] === height),
    )) {
      for (const theme of THEMES) {
        test(`${pane.id} ${theme}`, async ({ browser }, testInfo) => {
          const { page, context, errors } = await openAt(browser, 'kid', viewport, theme);
          try {
            await pane.arrange(page);
            const surface = pane.surface(page);
            await shoot(page, pane.id, pane.id, testInfo);
            await checkReflow(page, { feature: pane.id, surface });
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        });
      }
    }
  });
}
