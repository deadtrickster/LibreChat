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
  if (!(await filter.isVisible())) {
    await choosePanel(page, 'conversations', 'Chat History');
  }
  await expect(filter).toBeVisible();
}

async function choosePanel(page: Page, id: string, label: string) {
  const switcher = page.getByTestId('panel-switcher-button');
  if (await switcher.isVisible().catch(() => false)) {
    await switcher.click();
    await page.getByText(label, { exact: true }).last().click();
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
  { id: 'account-menu', arrange: accountMenu, surface: (p) => p.getByRole('menu') },
  {
    id: 'model-menu',
    arrange: async (page) => {
      await page.getByTestId('model-selector-button').click();
      await expect(page.getByRole('option').first()).toBeVisible();
      await settle(page);
    },
    surface: (p) => p.getByRole('menu').or(p.getByRole('listbox')).first(),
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
        const option = page.getByRole('option').first();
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
        ['memories', 'Memories', 'Create Memory'],
        ['bookmarks', 'Bookmarks', 'New Bookmark'],
      ]) {
        await page.goto('/c/new');
        await openPanel(page, id, label);
        await atLeast40(page.getByRole('button', { name }).first(), name);
      }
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
      const empty = await box(page.getByText('No results.'));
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
      for (const word of ['Projects', 'Chats']) {
        const advance = await page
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
