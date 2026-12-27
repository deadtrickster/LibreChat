import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, PASSWORD, send, startChat, USERS } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The content fixes of the 12-24 user-story sweep: sidebar order, pin and rename, share from the
 * row, markdown quotes and tables, artifact cards, the pane and the sheet, mermaid labels, the
 * lightbox and the artifacts panel. Sam's account, so the pins and order it sets stay out of the
 * other specs' sidebars.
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

/* `FORM_FIELD_CSS` in client/src/utils/artifacts.ts; the spec container sees only e2e/. */
const FORM_FIELD_CSS =
  'body :is(input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=hidden],' +
  '[type=submit],[type=button],[type=reset],[type=image],[type=file]),select,textarea)' +
  ':not([class]){border:1px solid #8a8f98;border-radius:4px;padding:2px 6px;' +
  'background-color:Field;color:FieldText}';
const FORM_FIELD_STYLESHEET = `data:text/css;charset=utf-8,${encodeURIComponent(FORM_FIELD_CSS)}#form-fields.css`;

const LONG_TITLE = 'Heat pump research: sizing, noise, grants';

let artifactChat = '';
let mermaidChat = '';
let pinnedChat = '';
let imageChat = '';

async function loggedIn(browser: Browser, width: number, height: number, theme: Theme) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(
    ({ chosen }) => {
      localStorage.setItem('color-theme', chosen);
    },
    { chosen: theme },
  );
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.sam.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

const isPhone = (page: Page) => (page.viewportSize()?.width ?? 1440) <= 768;
const settle = (page: Page) => page.waitForTimeout(500);

/** The sidebar on its chat list, the drawer opened on a phone; a panel a row chose is remembered. */
async function openSidebar(page: Page) {
  const open = page.getByTestId('header-open-sidebar-button').filter({ visible: true });
  const filter = page.getByTestId('chat-filter-menu').filter({ visible: true });
  /* A landscape phone folds the sidebar to the rail: the rail's own button opens the panel. */
  const rail = page
    .getByTestId('nav-rail')
    .getByTestId('open-sidebar-button')
    .filter({ visible: true });
  /* A chat page draws its header a moment after the URL settles. */
  await expect(open.or(filter).or(rail).first()).toBeVisible();
  /* The folded panel keeps its rows laid out under the rail, so the filter alone does not say open. */
  if (
    await rail
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await rail.first().click();
    await expect(page.getByTestId('nav-rail').getByTestId('close-sidebar-button')).toBeVisible();
    await settle(page);
  }
  if (
    await filter
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    return;
  }
  if (
    await open
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await open.first().click();
    await settle(page);
  }
  if (
    !(await filter
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await choosePanel(page, 'conversations', 'Chats');
  }
  await expect(filter.first()).toBeVisible();
  await settle(page);
}

async function choosePanel(page: Page, id: string, label: string) {
  const switcher = page.getByTestId('panel-switcher-button').filter({ visible: true });
  if (
    await switcher
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await switcher.first().click();
    await page.getByText(label, { exact: true }).last().click();
  } else {
    await page.getByTestId(`nav-panel-${id}`).filter({ visible: true }).first().click();
  }
}

async function openPanel(page: Page, id: string, label: string) {
  await openSidebar(page);
  await choosePanel(page, id, label);
  await settle(page);
}

const card = (page: Page) => page.locator('[data-artifact-card]').first();
const pane = (page: Page) => page.locator('#artifact-viewer');
const pinnedRow = (page: Page) =>
  page.locator('[data-pinned-section] [data-testid="convo-item"]').first();

async function openArtifactChat(page: Page) {
  await page.goto(`/c/${artifactChat}`);
  await expect(card(page)).toBeVisible({ timeout: 30_000 });
}

async function openArtifact(page: Page) {
  await openArtifactChat(page);
  await card(page).click();
  await expect(pane(page)).toBeVisible();
  await page.waitForTimeout(800);
}

async function rowMenu(page: Page) {
  await page.goto(`/c/${pinnedChat}`);
  await openSidebar(page);
  /* The pinned row: always on screen, whatever the list's paging holds. */
  const row = pinnedRow(page);
  await row.hover();
  await row.getByRole('button', { name: 'Conversation Menu Options' }).click();
  await expect(page.getByRole('menuitem', { name: 'Share' })).toBeVisible();
  await settle(page);
}

type Row = {
  id: string;
  arrange: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  only?: 'phone' | 'wide';
  focus?: boolean;
  check?: (page: Page) => Promise<void>;
};

const images = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ });

async function openLightbox(page: Page) {
  await page.goto(`/c/${imageChat}`);
  await expect(images(page).first()).toBeVisible({ timeout: 30_000 });
  await images(page).first().click();
  await expect(page.getByTestId('dialog-image-surface')).toBeVisible();
  await page.waitForTimeout(800);
}

const ROWS: Row[] = [
  { id: 'artifact-card', arrange: openArtifactChat, surface: card },
  {
    id: 'markdown-quote-table',
    arrange: openArtifactChat,
    surface: (p) => p.locator('.markdown table').first(),
    focus: false,
  },
  { id: 'artifact-pane', only: 'wide', arrange: openArtifact, surface: pane },
  {
    id: 'artifact-sheet',
    only: 'phone',
    arrange: openArtifact,
    surface: pane,
    focus: false,
    // The page behind the sheet is dimmed and blurred, so its header does not read through.
    check: async (page) => {
      const backdrop = await page.locator('[data-artifact-backdrop]').evaluate((el) => {
        const style = getComputedStyle(el);
        const channels = style.backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [];
        const alpha = channels.length > 3 ? channels[3] : 1;
        return { dim: alpha * Number(style.opacity), filter: style.backdropFilter };
      });
      expect(backdrop.dim, 'backdrop dim').toBeGreaterThanOrEqual(0.26);
      expect(backdrop.filter, 'backdrop blur').toContain('blur');
    },
  },
  {
    id: 'sidebar-pinned',
    arrange: async (page) => {
      await openSidebar(page);
      await expect(pinnedRow(page)).toBeVisible();
    },
    surface: pinnedRow,
  },
  { id: 'row-menu-share', arrange: rowMenu, surface: (p) => p.getByRole('menu'), focus: false },
  {
    id: 'lightbox-fit',
    arrange: openLightbox,
    surface: (p) => p.getByTestId('dialog-image-surface'),
    focus: false,
  },
  {
    id: 'artifacts-gallery',
    arrange: async (page) => {
      await openPanel(page, 'artifacts-gallery', 'Artifacts');
      await expect(page.getByTestId('artifacts-gallery-item').first()).toBeVisible();
      await page.getByTestId('artifacts-gallery-item').first().getByRole('button').click();
      await expect(page.getByTestId('artifacts-gallery-open')).toBeVisible();
    },
    surface: (p) => p.getByTestId('artifacts-gallery'),
  },
];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const { ctx, page } = await loggedIn(browser, 1400, 900, 'light');
  const { api, userId } = await apiAs('sam');
  const s: Session = { who: 'sam', context: ctx, page, api, userId, errors: [] };
  const seed = (text: string) => startChat(s, text).catch(() => startChat(s, text));
  /* A worker restarts after a failure and runs this again: it reuses what an earlier run made,
     so the sidebar keeps one pin and the panel one calculator. */
  const pinRes = await api.get('/api/convos?pinned=true&limit=100');
  const pins: { conversationId: string; title?: string }[] = pinRes.ok()
    ? ((await pinRes.json()).conversations ?? [])
    : [];
  pinnedChat = pins.find((c) => c.title === LONG_TITLE)?.conversationId ?? '';
  for (const c of pins.filter((pin) => pin.conversationId !== pinnedChat)) {
    await api.post('/api/convos/pin', {
      data: { arg: { conversationId: c.conversationId, pinned: false } },
    });
  }
  const galleryRes = await api.get('/api/artifacts/gallery?limit=50');
  const gallery: { conversationId: string; title: string }[] = galleryRes.ok()
    ? ((await galleryRes.json()).items ?? [])
    : [];
  artifactChat =
    gallery.find((item) => item.title === 'Radiator upsizing calculator')?.conversationId ?? '';

  if (pinnedChat === '') {
    pinnedChat = await seed('A question to pin');
    const renamed = await api.post('/api/convos/update', {
      data: { arg: { conversationId: pinnedChat, title: LONG_TITLE } },
    });
    expect(renamed.ok(), `rename: ${renamed.status()}`).toBeTruthy();
    const pinned = await api.post('/api/convos/pin', {
      data: { arg: { conversationId: pinnedChat, pinned: true } },
    });
    expect(pinned.ok(), `pin: ${pinned.status()}`).toBeTruthy();
  }
  if (artifactChat === '') {
    artifactChat = await seed('e2e-artifact size my radiators');
  }
  mermaidChat = await seed('e2e-mermaid draw a flow');
  imageChat = await startChat(s, 'e2e-image draw the living room', {
    until: 'Tool finished',
  }).catch(() => startChat(s, 'e2e-image draw the living room', { until: 'Tool finished' }));
  await close(s);
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    for (const row of ROWS) {
      if ((row.only === 'phone' && width > 768) || (row.only === 'wide' && width <= 768)) {
        continue;
      }
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const { ctx, page } = await loggedIn(browser, width, height, theme);
          try {
            await row.arrange(page);
            await expect(row.surface(page).first()).toBeVisible();
            await page.waitForLoadState('load');
            await shoot(page, row.id, row.id, testInfo);
            await checkReflow(page, {
              feature: row.id,
              surface: row.surface(page),
              focus: row.focus,
            });
            await row.check?.(page);
          } finally {
            await ctx.close();
          }
        });
      }
    }
  });
}

test.describe('content fixes', () => {
  test('US-29: the chat just used is first in the sidebar', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await page.goto(`/c/${mermaidChat}`);
      await send(page, 'One more thing about the flow');
      await openSidebar(page);
      const pinned = await page.locator('[data-pinned-section] [data-testid="convo-item"]').count();
      const first = page
        .locator('[data-testid="convo-item"]')
        .filter({ visible: true })
        .nth(pinned);
      await expect(first).toHaveAttribute('data-conversation-id', mermaidChat, { timeout: 30_000 });
    } finally {
      await ctx.close();
    }
  });

  test('US-34 US-77: pinned title uses the row, Unpin shows on focus and undoes', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      /* Earlier runs on a kept stack pinned their own chats: this chat is the only pin. A new turn
         keeps it on the Chats list's first page, where focus follows it after the unpin. */
      const { api } = await apiAs('sam');
      await page.goto(`/c/${pinnedChat}`);
      await send(page, 'Still pinned?');
      await page.waitForTimeout(3000);
      await page.goto('/c/new');
      await openSidebar(page);
      const pins = await page
        .locator('[data-pinned-section] [data-testid="convo-item"]')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-conversation-id') ?? ''));
      for (const id of pins.filter((id) => id !== pinnedChat)) {
        await api.post('/api/convos/pin', { data: { arg: { conversationId: id, pinned: false } } });
      }
      await api.dispose();
      await page.reload();
      await openSidebar(page);
      const row = pinnedRow(page);
      await expect(page.locator('[data-pinned-section] [data-testid="convo-item"]')).toHaveCount(1);
      const title = row.locator('[data-conversation-link] span.min-w-0').first();
      /* The hidden badge takes no width: the title runs to the row's end, as an unpinned one does. */
      const titleBox = await title.boundingBox();
      const rowBox = await row.boundingBox();
      expect(
        (rowBox?.x ?? 0) + (rowBox?.width ?? 0) - ((titleBox?.x ?? 0) + (titleBox?.width ?? 0)),
        'room left after the pinned title',
      ).toBeLessThanOrEqual(16);

      await row.locator('[data-conversation-link]').focus();
      await page.keyboard.press('Tab');
      const unpin = row.getByTestId('convo-unpin-button');
      await expect(unpin).toBeFocused();
      await expect(unpin).toHaveCSS('opacity', '1');
      await page.keyboard.press('Enter');

      const undo = page.getByTestId('toast-action');
      await expect(undo).toHaveText('Undo');
      await expect(page.locator('[data-pinned-section]')).toHaveCount(0);
      const listed = page.locator(
        `[data-conversation-id="${pinnedChat}"] [data-conversation-link]`,
      );
      await expect(listed.first()).toBeFocused();
      await undo.click();
      await expect(pinnedRow(page)).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test('US-76: rename shows the start of a long title', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSidebar(page);
      const row = pinnedRow(page);
      await row.hover();
      await row.getByRole('button', { name: 'Conversation Menu Options' }).click();
      await page.getByRole('menuitem', { name: 'Rename' }).click();
      const field = page.getByRole('textbox', { name: /title/i });
      await expect(field).toBeFocused();
      await page.waitForTimeout(200);
      expect(await field.evaluate((el) => el.scrollLeft)).toBe(0);
      await page.keyboard.press('Escape');
    } finally {
      await ctx.close();
    }
  });

  test('US-78: Share is in the row menu and Chat options steps aside', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await rowMenu(page);
      await page.getByRole('menuitem', { name: 'Share' }).click();
      await expect(page.getByRole('dialog', { name: /share link/i })).toBeVisible();
      await expect(page.getByRole('menu')).toHaveCount(0);
      await page.keyboard.press('Escape');

      await page.locator('#export-menu-button').click();
      await page.getByTestId('share-conversation-menu-item').click();
      await expect(page.getByRole('dialog', { name: /share link/i })).toBeVisible();
      await expect(page.getByRole('menu')).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('US-79: one set of quote marks, headers aligned with their cells', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openArtifactChat(page);
      const quote = page.locator('.markdown blockquote p').first();
      expect(await quote.evaluate((el) => getComputedStyle(el, '::before').content)).toBe('none');
      expect(Number(await quote.evaluate((el) => getComputedStyle(el).fontWeight))).toBeLessThan(
        500,
      );
      const th = page.locator('.markdown th').first();
      expect(await th.evaluate((el) => getComputedStyle(el).textAlign)).toMatch(/start|left/);
    } finally {
      await ctx.close();
    }
  });

  test('US-31 US-74 US-30: the card opens the pane, the sidebar folds, Esc closes', async ({
    browser,
  }, testInfo) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openArtifactChat(page);
      await expect(card(page)).toContainText('Radiator upsizing calculator');
      await expect(card(page)).toContainText('Open');
      await openSidebar(page);
      await card(page).click();
      await expect(pane(page)).toBeVisible();
      const expanded = () => page.evaluate(() => localStorage.getItem('unifiedSidebarExpanded'));
      await expect.poll(expanded, { message: 'the sidebar folds for the pane' }).toBe('false');

      await page.getByRole('radio', { name: 'Preview' }).click();
      const input = page.frameLocator('#artifact-viewer iframe').first().locator('input#rated');
      const border = (field: Locator) =>
        field.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth));
      /* The preview needs Sandpack's bundler from the internet, which a staging box may not reach. */
      if (await input.isVisible({ timeout: 30_000 }).catch(() => false)) {
        expect(await border(input), 'the plain field keeps a border').toBeGreaterThanOrEqual(1);
      } else {
        testInfo.annotations.push({
          type: 'skip-part',
          description: 'Sandpack bundler unreachable',
        });
      }

      await card(page).focus();
      await page.keyboard.press('Escape');
      await expect(pane(page)).toBeHidden();
      await expect.poll(expanded, { message: 'the sidebar comes back' }).toBe('true');
    } finally {
      await ctx.close();
    }
  });

  test('US-30: a plain field keeps its border under Tailwind preflight', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      /* Preflight's own rules, then the stylesheet the pane adds: what Sandpack serves, offline. */
      await page.setContent(
        `<html><head><link rel="stylesheet" href="${FORM_FIELD_STYLESHEET}">` +
          '<style>*,::before,::after{border-width:0;border-style:solid}' +
          'button,input,select,textarea{padding:0;margin:0}</style></head><body>' +
          '<input id="plain" type="number" value="1200">' +
          '<input id="styled" class="border-0" type="number"></body></html>',
      );
      const width = (id: string) =>
        page.locator(`#${id}`).evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth));
      expect(await width('plain'), 'a plain field has a border').toBeGreaterThanOrEqual(1);
      expect(await width('styled'), 'a classed field is left to its author').toBe(0);
    } finally {
      await ctx.close();
    }
  });

  test('US-68: the phone sheet names its artifact', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      await openArtifact(page);
      await expect(page.getByTestId('artifact-sheet-title')).toHaveText(
        'Radiator upsizing calculator',
      );
    } finally {
      await ctx.close();
    }
  });

  test('US-69: a mermaid edge label sits on a solid backing', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await page.goto(`/c/${mermaidChat}`);
      await page.getByRole('button', { name: 'Open as artifact' }).first().click();
      await page.getByRole('radio', { name: 'Preview' }).click();
      /* The pane draws the diagram as an image, so its SVG source is read for the label style. */
      const diagram = pane(page)
        .getByRole('img', { name: /mermaid/i })
        .first();
      await expect(diagram).toBeVisible({ timeout: 20_000 });
      const svg = await diagram.evaluate(async (img) =>
        (await fetch((img as HTMLImageElement).src)).text(),
      );
      expect(svg).toMatch(/\.edgeLabel rect\s*\{\s*opacity:\s*1/);
      expect(svg).toMatch(/\.labelBkg\s*\{\s*background-color:\s*transparent/);
    } finally {
      await ctx.close();
    }
  });

  test('US-75: the lightbox fits a small image and logs no size error', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('image size')) {
        errors.push(msg.text());
      }
    });
    try {
      await page.goto(`/c/${imageChat}`);
      const thumb = images(page).first().locator('img');
      await expect(thumb).toBeVisible({ timeout: 30_000 });
      const thumbWidth = (await thumb.boundingBox())?.width ?? 0;
      await openLightbox(page);
      const big = page.locator('[data-current="true"] img');
      const bigWidth = (await big.boundingBox())?.width ?? 0;
      expect(bigWidth, 'the lightbox is not smaller than the thumbnail').toBeGreaterThanOrEqual(
        thumbWidth,
      );
      expect(errors).toEqual([]);
      await expect(page.getByRole('button', { name: 'Hide Image Details' })).toHaveCount(0);
    } finally {
      await ctx.close();
    }
  });

  test('US-28: the artifacts panel lists the artifact and opens it in its chat', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await page.goto('/c/new');
      await openPanel(page, 'artifacts-gallery', 'Artifacts');
      const item = page
        .getByTestId('artifacts-gallery-item')
        .filter({ hasText: 'Radiator upsizing calculator' })
        .first();
      await expect(item).toBeVisible();
      await item.getByRole('button').first().click();
      await expect(page.getByTestId('artifacts-gallery-frame')).toBeVisible();
      await page.getByTestId('artifacts-gallery-open').click();
      await page.waitForURL(/\/c\/(?!new)[^/?#]+/);
      await expect(pane(page)).toBeVisible({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });

  test('US-67: a chat with no model title is named by its first prompt', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    const { api } = await apiAs('sam');
    try {
      await page.goto('/c/new?endpoint=Broke&model=broke-500');
      await expect(page.getByTestId('text-input')).toBeVisible();
      await send(page, 'What time does the school bus come on Monday?');
      await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
      const id = page.url().match(/\/c\/([^/?#]+)/)?.[1] ?? '';
      await expect
        .poll(
          async () => {
            const res = await api.get(`/api/convos/${id}`);
            return res.ok() ? (await res.json()).title : null;
          },
          { timeout: 30_000 },
        )
        .toBe('What time does the school bus come on...');
    } finally {
      await api.dispose();
      await ctx.close();
    }
  });
});
