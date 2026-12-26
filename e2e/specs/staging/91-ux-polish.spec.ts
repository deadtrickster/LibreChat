import { expect, test } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { apiAs, close, openMenuPanel, PASSWORD, pickerRow, startChat, USERS } from './helpers';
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
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(
    ({ nav, chosen }) => {
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
    },
    { nav: String(width >= 768), chosen: theme },
  );
  return ctx;
}

async function mockFiles(ctx: BrowserContext) {
  await ctx.route(/\/api\/files(?:\?.*)?$/, (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: SAMPLE_FILES }) : route.continue(),
  );
}

async function loggedIn(
  browser: Browser,
  width: number,
  height: number,
  theme: Theme,
  files = false,
) {
  const ctx = await context(browser, width, height, theme);
  if (files) {
    await mockFiles(ctx);
  }
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

/** The sidebar on its chat list; a panel another test chose is remembered by the account. */
async function openSidebar(page: Page) {
  const open = page.getByTestId('header-open-sidebar-button');
  const filter = page.getByTestId('chat-filter-menu');
  const switcher = page.getByTestId('panel-switcher-button');
  const rail = page.getByTestId('nav-panel-conversations');
  const ready = (l: Locator) => l.filter({ visible: true }).first();
  await expect(ready(open.or(filter).or(switcher).or(rail))).toBeVisible();
  if (await open.isVisible()) {
    await open.click();
  }
  await expect(ready(filter.or(switcher).or(rail))).toBeVisible();
  // A phone on its side opens on the chat with the panel shut. Playwright calls its faded
  // content visible, so open it from the rail before asking which panel it shows.
  const railOpen = page.getByTestId('open-sidebar-button').filter({ visible: true });
  if ((await railOpen.count()) > 0) {
    await railOpen.first().click();
  }
  const shownFilter = page.locator('nav:not([aria-hidden="true"])').getByTestId('chat-filter-menu');
  if (!(await shownFilter.isVisible())) {
    await choosePanel(page, 'conversations', 'Chat History');
  }
  await expect(shownFilter).toBeVisible();
}

/** Panels the account menu opens on a wide screen; a phone keeps them in the drawer switcher. */
const MENU_PANELS = new Set(['agents', 'skills', 'prompts', 'mcp-builder', 'personas']);

async function choosePanel(page: Page, id: string, label: string) {
  const switcher = page.getByTestId('panel-switcher-button');
  if (await switcher.isVisible().catch(() => false)) {
    await switcher.click();
    await page.getByText(label, { exact: true }).last().click();
  } else if (MENU_PANELS.has(id)) {
    await openMenuPanel(page, id);
  } else {
    await page.getByTestId(`nav-panel-${id}`).filter({ visible: true }).first().click();
  }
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

/** A side panel: the switcher in the phone drawer, the rail on a wider screen. */
async function openPanel(page: Page, id: string, label: string) {
  await openSidebar(page);
  await choosePanel(page, id, label);
  await settle(page);
}

/** Menus zoom in from 95%; measure them at rest. */
const settle = (page: Page) => page.waitForTimeout(500);

async function accountMenu(page: Page) {
  await openSidebar(page);
  await page.getByTestId('nav-user').click();
  await expect(page.getByTestId('nav-settings')).toBeVisible();
  await settle(page);
}

async function myFiles(page: Page) {
  await accountMenu(page);
  await page.getByTestId('nav-files').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForTimeout(500);
}

async function inviteDialog(page: Page) {
  await page.goto(`/c/${chatId}`);
  await openSidebar(page);
  await page.getByTestId('convo-item').first().hover();
  await page.getByRole('button', { name: 'Conversation Menu Options' }).first().click();
  await page.getByRole('menuitem', { name: /invite people/i }).click();
  await expect(page.getByRole('list', { name: 'Members' })).toBeVisible();
  await page.waitForTimeout(500);
}

const SAMPLE_FILES = [
  {
    _id: 'f1',
    file_id: 'f1',
    filename: 'design-notes.txt',
    filepath: '/api/files/f1/design-notes.txt',
    type: 'text/plain',
    source: 'local',
    context: 'message_attachment',
    bytes: 48210,
    updatedAt: '2026-12-20T10:00:00.000Z',
    object: 'file',
    usage: 0,
  },
  {
    _id: 'f2',
    file_id: 'f2',
    filename: 'quarterly-report.csv',
    filepath: '/api/files/f2/quarterly-report.csv',
    type: 'text/csv',
    source: 'openai',
    context: 'assistants_output',
    bytes: 1284000,
    updatedAt: '2026-12-18T10:00:00.000Z',
    object: 'file',
    usage: 0,
  },
  {
    _id: 'f3',
    file_id: 'f3',
    filename: 'project-brief.pdf',
    filepath: '/api/files/f3/project-brief.pdf',
    type: 'application/pdf',
    source: 'azure',
    context: 'assistants',
    bytes: 8388608,
    updatedAt: '2026-12-16T10:00:00.000Z',
    object: 'file',
    usage: 0,
  },
];

async function myFilesWithRows(page: Page) {
  await myFiles(page);
  await expect(page.getByRole('dialog').getByText('design-notes.txt')).toBeVisible();
}

/** Archived chats open from the Data section of the settings. */
const archived = (page: Page) => page.getByRole('dialog', { name: 'Archived chats' });

async function archivedDialog(page: Page) {
  await page.goto('/c/new?settings=data');
  await page.getByRole('button', { name: 'Archived chats' }).click();
  const dialog = archived(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Name', exact: true })).toBeVisible();
  await settle(page);
}

/** Saved memories live in the settings' Memories section. */
async function memoriesSettings(page: Page) {
  await page.goto('/c/new?settings=memories');
  await expect(page.getByRole('button', { name: 'Create Memory' })).toBeVisible();
  await settle(page);
}

/** The saved memories block without the settings chrome: the toolbar's parent holds the list. */
const savedMemories = (page: Page) =>
  page
    .getByTestId('settings-dialog')
    .locator('div')
    .filter({ has: page.locator('#memory-search') })
    .filter({ has: page.getByRole('button', { name: 'Create Memory' }) })
    .last()
    .locator('xpath=..');

async function promptsFilterMenu(page: Page) {
  await openPanel(page, 'prompts', 'Prompts');
  await page.locator('[aria-label="Filter Prompts"]').click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await settle(page);
}

const marketplaceHeader = (page: Page) =>
  page.locator('main[aria-labelledby="marketplace-heading"] > div').first();

async function searchPrefill(page: Page) {
  await searchEnabled(page);
  await page.goto('/search?q=design');
  const field = searchField(page);
  await expect(field).toBeVisible();
  await expect(field).toHaveValue('design');
}

async function searchOtherPanel(page: Page) {
  await searchEnabled(page);
  await page.goto('/search');
  /** The drawer layout begins at the 768px max-width breakpoint, not below it. */
  const phone = (page.viewportSize()?.width ?? 1440) <= 768;
  if (!phone) {
    await openMenuPanel(page, 'prompts');
  }
  await expect(searchField(page)).toBeVisible();
}

const dialogClose = (page: Page) =>
  page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).last();
const mermaidTools = (page: Page) =>
  page.getByRole('button', { name: 'Show Code' }).first().locator('xpath=..');

const searchField = (page: Page) =>
  page.getByTestId('nav-search-input').filter({ visible: true }).first();

/** Production answers this from its search index; staging has none, so the specs say yes. */
async function searchEnabled(page: Page) {
  await page.route('**/api/search/enable', (route) => route.fulfill({ json: true }));
}

type Row = {
  id: string;
  /** A page a logged-out visitor opens; without it the row logs in first. */
  anonymous?: string;
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  layers?: (page: Page) => Locator[];
  /** Text the reflow gate may see as cut: screen-reader-only labels. */
  allowEllipsis?: (page: Page) => Locator[];
  /** Phone rows skip the wider viewports, wide rows the phones. */
  only?: 'phone' | 'wide';
  /** False inside a modal: the stop before the surface is behind the dialog's focus trap. */
  focus?: boolean;
  /** Serve the sample file rows from the first request; the app loads them before the dialog opens. */
  files?: boolean;
};

let chatId = '';
let reasonChat = '';
let mermaidChat = '';
let longChat = '';
const LONG_LINE =
  'A rather long paragraph to see how the message column wraps prose across the width of the screen. ';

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
    surface: (p) => p.getByRole('link', { name: 'Sign in' }).locator('xpath=..'),
  },
  {
    id: 'auth-forgot',
    anonymous: '/forgot-password',
    surface: (p) => p.getByRole('link', { name: 'Back to sign in' }).first(),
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
  { id: 'account-menu', arrange: accountMenu, surface: (p) => p.getByRole('menu') },
  {
    id: 'model-menu',
    arrange: async (page) => {
      await page.getByTestId('model-selector-button').click();
      await expect(pickerRow(page).first()).toBeVisible();
      await settle(page);
    },
    surface: (p) => p.getByRole('tree').or(p.getByRole('listbox')).first(),
    allowEllipsis: (p) => [p.getByText('selected', { exact: true })],
    focus: false,
  },
  { id: 'dialog-close', arrange: myFiles, surface: dialogClose, focus: false },
  {
    id: 'panel-create',
    arrange: (page) => openPanel(page, 'prompts', 'Prompts'),
    surface: (p) => p.getByRole('button', { name: 'Create Prompt' }),
  },
  {
    id: 'agent-builder',
    arrange: (page) => openPanel(page, 'agents', 'Agent Builder'),
    surface: (p) => p.locator('form.touch-floor'),
  },
  {
    id: 'message-thoughts',
    arrange: async (page) => {
      await page.goto(`/c/${reasonChat}`);
      await expect(page.getByRole('button', { name: /thoughts/i }).first()).toBeVisible();
    },
    surface: (p) => p.getByRole('button', { name: /thoughts/i }).first(),
  },
  {
    id: 'message-show-more',
    arrange: async (page) => {
      await page.goto(`/c/${longChat}`);
      await expect(page.getByRole('button', { name: 'Show more' }).first()).toBeVisible();
    },
    surface: (p) => p.getByRole('button', { name: 'Show more' }).first(),
  },
  {
    id: 'mermaid-toolbar',
    arrange: async (page) => {
      await page.goto(`/c/${mermaidChat}`);
      await expect(page.getByRole('button', { name: 'Show Code' }).first()).toBeVisible();
    },
    surface: mermaidTools,
  },
  {
    id: 'marketplace-chips',
    arrange: async (page) => {
      await page.goto('/agents');
      await expect(page.getByRole('tablist').first()).toBeVisible();
    },
    surface: (p) => p.getByRole('tablist').first(),
  },
  {
    id: 'invite-members',
    arrange: inviteDialog,
    surface: (p) => p.getByRole('list', { name: 'Members' }),
    focus: false,
  },
  {
    id: 'search-field',
    arrange: async (page) => {
      await searchEnabled(page);
      await page.goto('/search');
      await expect(searchField(page)).toBeVisible();
    },
    surface: searchField,
  },
  {
    id: 'panel-prompts',
    arrange: (page) => openPanel(page, 'prompts', 'Prompts'),
    surface: (p) => p.locator('#prompts-panel'),
  },
  {
    id: 'panel-memories',
    arrange: memoriesSettings,
    surface: savedMemories,
    focus: false,
  },
  {
    id: 'panel-bookmarks',
    arrange: (page) => openPanel(page, 'bookmarks', 'Bookmarks'),
    surface: (p) => p.getByRole('region', { name: 'Bookmarks' }),
  },
  {
    id: 'panel-mcp',
    arrange: (page) => openPanel(page, 'mcp-builder', 'MCP Servers'),
    surface: (p) => p.getByRole('region', { name: 'MCP Servers' }),
  },
  {
    id: 'panel-skills',
    arrange: (page) => openPanel(page, 'skills', 'Skills'),
    surface: (p) => p.getByTestId('skills-panel'),
  },
  {
    id: 'prompts-filter-menu',
    arrange: promptsFilterMenu,
    surface: (p) => p.getByRole('listbox'),
    focus: false,
  },
  {
    id: 'my-files',
    files: true,
    arrange: myFilesWithRows,
    surface: (p) => p.getByRole('dialog'),
    focus: false,
  },
  {
    id: 'archived-chats',
    arrange: archivedDialog,
    surface: archived,
    focus: false,
  },
  {
    id: 'invite-tabs',
    arrange: inviteDialog,
    surface: (p) => p.getByRole('radiogroup'),
    focus: false,
  },
  {
    id: 'marketplace-header',
    arrange: async (page) => {
      await page.goto('/agents');
      await expect(marketplaceHeader(page)).toBeVisible();
    },
    surface: marketplaceHeader,
  },
  {
    id: 'search-prefill',
    arrange: searchPrefill,
    surface: searchField,
  },
  {
    id: 'search-other-panel',
    arrange: searchOtherPanel,
    surface: searchField,
  },
];

test.beforeAll(async ({ browser }) => {
  // Four chats, each waiting for its answer, can outlast the default hook timeout on a busy box.
  test.setTimeout(300_000);
  const { ctx, page } = await loggedIn(browser, 1400, 900, 'light');
  const { api, userId } = await apiAs('alex');
  const s: Session = { who: 'alex', context: ctx, page, api, userId, errors: [] };
  // A draft typed while the landing settles can be wiped once; the second try lands.
  chatId = await startChat(s, 'A question for the toolbar row').catch(() =>
    startChat(s, 'A question for the toolbar row'),
  );
  const seed = (text: string) => startChat(s, text).catch(() => startChat(s, text));
  reasonChat = await seed('e2e-reason please think about it');
  mermaidChat = await seed('e2e-mermaid draw a flow');
  longChat = await seed(
    `Long message ${LONG_LINE.repeat(6)}\n\n\`\`\`\n${'x'.repeat(240)}\n\`\`\``,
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
            ({ ctx, page } = await loggedIn(browser, width, height, theme, row.files));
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
              allowEllipsis: row.allowEllipsis?.(page),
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
        ['/register', 'Sign in'],
        ['/forgot-password', 'Back to sign in'],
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
      /* The composer starts below the floating header, its draft field beside the bar. */
      const top = await box(header(page));
      expect(bottom.y).toBeGreaterThanOrEqual(top.y + top.height);
      const field = await box(page.getByTestId('text-input'));
      expect(field.width).toBeGreaterThan(200);
      expect(field.y).toBeGreaterThanOrEqual(top.y + top.height);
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

test.describe('fixes, round two', () => {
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
  const tall40 = async (l: Locator, name: string) => {
    expect((await box(l)).height, `${name} height`).toBeGreaterThanOrEqual(40);
  };

  test('menu rows are 40px on a touch screen and compact with a mouse', async ({ browser }) => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await accountMenu(page);
        const settings = await box(page.getByTestId('nav-settings'));
        if (touch) {
          expect(settings.height, 'account menu row').toBeGreaterThanOrEqual(40);
        } else {
          expect(settings.height, 'account menu row with a mouse').toBeLessThan(40);
        }
        await page.keyboard.press('Escape');
        await page.goto('/c/new');
        await page.getByTestId('model-selector-button').click();
        const option = pickerRow(page).first();
        await expect(option).toBeVisible();
        await settle(page);
        if (touch) {
          await tall40(option, 'model menu row');
          await atLeast40(page.getByRole('button', { name: /^(Pin|Unpin)$/ }).first(), 'pin');
        } else {
          expect((await box(option)).height, 'model menu row with a mouse').toBeLessThan(40);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('the shared dialog close is 40px on a touch screen', async ({ browser }) => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await myFiles(page);
        const close40 = await box(dialogClose(page));
        if (touch) {
          expect(close40.height, 'dialog close').toBeGreaterThanOrEqual(40);
          expect(close40.width, 'dialog close').toBeGreaterThanOrEqual(40);
        } else {
          expect(close40.height, 'dialog close with a mouse').toBeLessThan(40);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('side panel create buttons are 40px on a phone', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      for (const [id, label, name] of [
        ['prompts', 'Prompts', 'Create Prompt'],
        ['bookmarks', 'Bookmarks', 'New Bookmark'],
      ]) {
        await page.goto('/c/new');
        await openPanel(page, id, label);
        await atLeast40(page.getByRole('button', { name }).first(), name);
      }
      await memoriesSettings(page);
      await atLeast40(page.getByRole('button', { name: 'Create Memory' }), 'Create Memory');
    } finally {
      await ctx.close();
    }
  });

  test('every agent builder control is 40px on a phone', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      await openPanel(page, 'agents', 'Agent Builder');
      const form = page.locator('form.touch-floor');
      await expect(form).toBeVisible();
      await page.waitForTimeout(500);
      const small = await form.evaluate((root) =>
        [
          ...root.querySelectorAll<HTMLElement>(
            'button, a[href], [role="button"], input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [type="range"])',
          ),
        ]
          .filter((el) => !el.matches('[role="switch"], [role="checkbox"], [role="slider"]'))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden';
          })
          .map((el) => {
            const r = el.getBoundingClientRect();
            const name = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30);
            return { name, w: Math.round(r.width), h: Math.round(r.height) };
          })
          .filter((c) => c.w < 40 || c.h < 40),
      );
      expect(small, 'agent builder controls under 40px').toEqual([]);
    } finally {
      await ctx.close();
    }
  });

  test('the My Files empty state stays on a 320px screen', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 320, 640, 'light');
    try {
      await myFiles(page);
      const empty = await box(page.getByText('You have no files yet.'));
      expect(empty.x, 'empty state left').toBeGreaterThanOrEqual(0);
      expect(empty.x + empty.width, 'empty state right').toBeLessThanOrEqual(320);
    } finally {
      await ctx.close();
    }
  });

  test('the invite dialog closes the menu behind it and its initials read in dark', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'dark');
    try {
      await inviteDialog(page);
      // By CSS: the dialog hides the page behind it from the accessibility tree.
      await expect(page.locator('[role="menu"]').filter({ visible: true })).toHaveCount(0);
      const ratio = await page
        .getByRole('list', { name: 'Members' })
        .locator('span[aria-hidden="true"]')
        .first()
        .evaluate((el) => {
          const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
          const lum = (c: number[]) => {
            const f = (v: number) => {
              const x = v / 255;
              return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
            };
            return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
          };
          const cs = getComputedStyle(el);
          const a = lum(rgb(cs.color));
          const b = lum(rgb(cs.backgroundColor));
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      expect(ratio, 'avatar initials contrast').toBeGreaterThanOrEqual(4.5);
    } finally {
      await ctx.close();
    }
  });

  test('controls inside messages are 40px on a phone', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      await page.goto(`/c/${reasonChat}`);
      await tall40(page.getByRole('button', { name: /thoughts/i }).first(), 'Thoughts');
      await page.goto(`/c/${longChat}`);
      await tall40(page.getByRole('button', { name: 'Show more' }).first(), 'Show more');
      await page.goto(`/c/${mermaidChat}`);
      for (const name of ['Open as artifact', 'Export diagram', 'Show Code']) {
        await atLeast40(page.getByRole('button', { name }).first(), name);
      }
    } finally {
      await ctx.close();
    }
  });

  test('marketplace chips are 40px tall on a phone', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      await page.goto('/agents');
      await tall40(page.getByRole('tab').first(), 'category chip');
      await tall40(page.getByTestId('agent-sort-dropdown'), 'sort');
    } finally {
      await ctx.close();
    }
  });

  test('section headings keep their last letter in the word', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSidebar(page);
      // The rail has a Projects entry too; measure the headings in the chat list.
      for (const word of ['Projects', 'Chats']) {
        const advance = await sidebarList(page)
          .getByRole('button', { name: word, exact: true })
          .first()
          .locator('span')
          .first()
          .evaluate((span) => {
            const text = span.firstChild as Text;
            const at = (i: number) => {
              const r = document.createRange();
              r.setStart(text, i);
              r.setEnd(text, i + 1);
              return r.getBoundingClientRect().left;
            };
            return at(text.length - 1) - at(text.length - 2);
          });
        // Inter's `t` advances about 4px at this size; the gap made it 6.
        expect(advance, `"t" advance in ${word}`).toBeLessThan(5);
      }
    } finally {
      await ctx.close();
    }
  });

  test('search has a visible field on a phone and on a desktop', async ({ browser }) => {
    for (const [width, height, collapsed] of [
      [390, 844, false],
      [1440, 900, false],
      [1440, 900, true],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await searchEnabled(page);
        if (collapsed) {
          await page.evaluate(() => localStorage.setItem('unifiedSidebarExpanded', 'false'));
        }
        await page.goto('/search');
        const field = searchField(page);
        await expect(
          field,
          `search field at ${width}, sidebar collapsed ${collapsed}`,
        ).toBeVisible();
        const b = await box(field);
        expect(b.x + b.width).toBeLessThanOrEqual(width);
        await expect(page.getByTestId('nav-search-input').filter({ visible: true })).toHaveCount(1);
      } finally {
        await ctx.close();
      }
    }
  });
});

test.describe('fixes, round three', () => {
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
  const tall40 = async (l: Locator, name: string) => {
    expect((await box(l)).height, `${name} height`).toBeGreaterThanOrEqual(40);
  };
  /** A compact switch takes taps on an invisible ::before layer around its track. */
  const hitBox = async (l: Locator) => {
    const b = await box(l);
    const layer = await l.evaluate((el) => {
      const s = getComputedStyle(el, '::before');
      return s.content === 'none' || s.position !== 'absolute'
        ? { width: 0, height: 0 }
        : { width: parseFloat(s.width) || 0, height: parseFloat(s.height) || 0 };
    });
    return { width: Math.max(b.width, layer.width), height: Math.max(b.height, layer.height) };
  };

  test('side panel filters and toggles are 40px on a phone and compact with a mouse', async ({
    browser,
  }) => {
    const panels: {
      id: string;
      label: string;
      input: string;
      toggle?: (page: Page) => Locator;
      admin: boolean;
      open?: (page: Page) => Promise<void>;
    }[] = [
      {
        id: 'prompts',
        label: 'Prompts',
        input: '#prompts-filter',
        toggle: (p) => p.getByRole('switch', { name: 'Auto-send' }),
        admin: true,
      },
      {
        id: 'memories',
        label: 'Memories',
        input: '#memory-search',
        admin: true,
        open: memoriesSettings,
      },
      { id: 'bookmarks', label: 'Bookmarks', input: '#bookmarks-filter', admin: false },
      { id: 'mcp-builder', label: 'MCP Servers', input: '#mcp-filter', admin: true },
      {
        id: 'skills',
        label: 'Skills',
        input: '#skills-filter',
        toggle: (p) => p.getByRole('button', { name: 'My Skills' }),
        admin: true,
      },
    ];
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        for (const panel of panels) {
          if (panel.open) {
            await panel.open(page);
          } else {
            await page.goto('/c/new');
            await openPanel(page, panel.id, panel.label);
          }
          const input = page.locator(panel.input);
          await expect(input).toBeVisible();
          const inputBox = await box(input);
          if (touch) {
            expect(inputBox.height, `${panel.label} filter`).toBeGreaterThanOrEqual(40);
          } else {
            expect(inputBox.height, `${panel.label} filter with a mouse`).toBeLessThan(40);
          }
          if (panel.toggle) {
            const toggle = panel.toggle(page).filter({ visible: true }).first();
            await expect(toggle).toBeVisible();
            const toggleBox = await hitBox(toggle);
            if (touch) {
              expect(toggleBox.height, `${panel.label} toggle`).toBeGreaterThanOrEqual(40);
            } else {
              expect(toggleBox.height, `${panel.label} toggle with a mouse`).toBeLessThan(40);
            }
          }
          if (panel.id === 'prompts') {
            const trigger = page.locator('[aria-label="Filter Prompts"]');
            await expect(trigger).toBeVisible();
            if (touch) {
              await atLeast40(trigger, 'prompts filter trigger');
            } else {
              const triggerBox = await box(trigger);
              expect(triggerBox.width, 'prompts filter trigger with a mouse').toBeLessThan(40);
              expect(triggerBox.height, 'prompts filter trigger with a mouse').toBeLessThan(40);
            }
          }
          if (panel.admin) {
            const admin = page
              .getByRole('button', { name: 'Admin Settings' })
              .filter({ visible: true })
              .last();
            await expect(admin).toBeVisible();
            const adminBox = await box(admin);
            if (touch) {
              expect(adminBox.height, `${panel.label} Admin Settings`).toBeGreaterThanOrEqual(40);
            } else {
              expect(adminBox.height, `${panel.label} Admin Settings with a mouse`).toBeLessThan(
                40,
              );
            }
          }
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('the prompts filter menu is 40px on a phone and compact with a mouse', async ({
    browser,
  }) => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await promptsFilterMenu(page);
        const option = page.getByRole('option').first();
        await expect(option).toBeVisible();
        const optionBox = await box(option);
        if (touch) {
          expect(optionBox.height, 'prompts filter option').toBeGreaterThanOrEqual(40);
        } else {
          expect(optionBox.height, 'prompts filter option with a mouse').toBeLessThan(40);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('My Files keeps its controls inside the dialog and targets 40px on a phone', async ({
    browser,
  }) => {
    for (const [width, height] of [
      [320, 640],
      [375, 667],
      [390, 844],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light', true);
      try {
        await myFilesWithRows(page);
        const dialog = page.getByRole('dialog');
        const dialogBox = await box(dialog);
        await atLeast40(dialog.getByRole('checkbox', { name: 'Select All' }), 'Select All');
        await atLeast40(
          dialog.getByRole('checkbox', { name: 'Select design-notes.txt' }),
          'row checkbox',
        );
        await tall40(dialog.getByRole('radio').first(), 'Files and Trash switch');
        await atLeast40(dialog.getByRole('button', { name: /^Actions/ }).first(), 'row actions');
        /* Storage is a filter on every width; on a phone it sits behind Filters. */
        const filters = dialog.getByRole('button', { name: 'Filters' });
        const sort = dialog.getByRole('button', { name: 'Sort' });
        for (const [control, name] of [
          [filters, 'Filters'],
          [sort, 'Sort'],
        ] as const) {
          await atLeast40(control, name);
          const b = await box(control);
          expect(b.x, `${name} left`).toBeGreaterThanOrEqual(dialogBox.x - 1);
          expect(b.x + b.width, `${name} right`).toBeLessThanOrEqual(
            dialogBox.x + dialogBox.width + 1,
          );
        }
        const row = dialog.getByRole('row').filter({ hasText: 'design-notes' }).first();
        expect((await box(row)).height, 'My Files row height').toBeLessThanOrEqual(64);
        await filters.click();
        await expect(page.getByText('Stored in')).toBeVisible();
        const option = page.getByRole('menu').locator('[role^="menuitem"]').first();
        await tall40(option, 'Storage filter option');
        const optionBox = await box(option);
        expect(optionBox.x + optionBox.width, 'Storage option right').toBeLessThanOrEqual(width);
        await page.keyboard.press('Escape');
      } finally {
        await ctx.close();
      }
    }
  });

  test('My Files keeps its compact desktop density', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light', true);
    try {
      await myFilesWithRows(page);
      const dialog = page.getByRole('dialog');
      const selectAll = await box(dialog.getByRole('checkbox', { name: 'Select All' }));
      expect(selectAll.width, 'desktop Select All width').toBeLessThan(40);
      expect(selectAll.height, 'desktop Select All height').toBeLessThan(40);
      const filters = await box(dialog.getByRole('button', { name: 'Filters' }));
      expect(filters.height, 'desktop Filters height').toBeLessThan(40);
      const actions = await box(dialog.getByRole('button', { name: /^Actions/ }).first());
      expect(actions.height, 'desktop row actions height').toBeLessThan(40);
      expect((await box(dialog.getByRole('radio').first())).height).toBeLessThan(40);
    } finally {
      await ctx.close();
    }
  });

  test('archived chats sort header is 40px on a phone and compact with a mouse', async ({
    browser,
  }) => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await archivedDialog(page);
        const nameHeader = archived(page).getByRole('button', { name: 'Name', exact: true });
        if (touch) {
          await atLeast40(nameHeader, 'archived Name header');
        } else {
          expect((await box(nameHeader)).height, 'archived Name header with a mouse').toBeLessThan(
            40,
          );
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('invite tabs are 40px on a phone and 28px with a mouse', async ({ browser }) => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await inviteDialog(page);
        const tab = page.getByRole('radio').first();
        await expect(tab).toBeVisible();
        const tabBox = await box(tab);
        if (touch) {
          expect(tabBox.height, 'invite tab').toBeGreaterThanOrEqual(40);
        } else {
          expect(tabBox.height, 'invite tab with a mouse').toBeLessThanOrEqual(30);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('marketplace sidebar and admin controls are 40px on a phone and 36px with a mouse', async ({
    browser,
  }) => {
    for (const [width, height, touch] of [
      [390, 844, true],
      [1440, 900, false],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await page.goto('/agents');
        await expect(marketplaceHeader(page)).toBeVisible();
        const admin = page
          .getByRole('button', { name: 'Admin Settings' })
          .filter({ visible: true })
          .first();
        await expect(admin).toBeVisible();
        const adminBox = await box(admin);
        if (touch) {
          await atLeast40(admin, 'marketplace Admin Settings');
          const open = page.getByTestId('header-open-sidebar-button');
          if (await open.isVisible().catch(() => false)) {
            await atLeast40(open, 'marketplace open sidebar');
          }
        } else {
          expect(adminBox.width, 'marketplace Admin Settings with a mouse').toBeLessThan(40);
          expect(adminBox.height, 'marketplace Admin Settings with a mouse').toBeLessThan(40);
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test('search prefills from q, syncs typing into the URL, and stays visible off the conversations panel', async ({
    browser,
  }) => {
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ] as const) {
      const { ctx, page } = await loggedIn(browser, width, height, 'light');
      try {
        await searchEnabled(page);
        await page.goto('/search?q=design&keep=1');
        const field = searchField(page);
        await expect(field).toBeVisible();
        await expect(field).toHaveValue('design');
        await field.fill('quarterly');
        await expect(page).toHaveURL(/[?&]q=quarterly(?:&|$)/);
        await expect(page).toHaveURL(/[?&]keep=1(?:&|$)/);
        await searchOtherPanel(page);
        await expect(page.getByTestId('nav-search-input').filter({ visible: true })).toHaveCount(1);
      } finally {
        await ctx.close();
      }
    }
  });
});
