import { expect, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, PASSWORD, USERS } from './helpers';
import type { Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The reflow gate for the chat trash: the Trash dialog with long, Cyrillic and selected rows,
 * and the Undo toast after a delete. Every viewport and the open foldable, both themes.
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
  [884, 1104],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

const WHO: Who = 'kid';
const LONG_TITLE =
  'Review the artifact build for the quarterly release checklist and confirm every checksum before the signoff with the whole team';
const CYR_TITLE = 'Вопрос о сборке артефактов для проверки перед выпуском';
const TOAST_TITLE = 'Reflow toast chat';

type Listed = { conversationId: string; title?: string };

async function importChats(api: APIRequestContext, titles: string[]) {
  const now = Date.now();
  const payload = titles.map((name, i) => ({
    uuid: `reflow-trash-${now}-${i}`,
    name,
    created_at: new Date(now - (titles.length - i) * 60_000).toISOString(),
    chat_messages: [
      { uuid: `h-${now}-${i}`, sender: 'human', text: `Question for ${name}` },
      { uuid: `a-${now}-${i}`, sender: 'assistant', text: `Answer for ${name}` },
    ],
  }));
  const res = await api.post('/api/convos/import', {
    multipart: {
      file: {
        name: 'chats.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(payload)),
      },
    },
  });
  expect(res.status()).toBe(201);
}

async function allChats(api: APIRequestContext): Promise<Listed[]> {
  const listed = (await (await api.get('/api/convos?limit=100')).json()).conversations as Listed[];
  const trashed = (await (await api.get('/api/convos/trash')).json()).conversations as Listed[];
  return [...listed, ...trashed];
}

async function idOf(api: APIRequestContext, title: string): Promise<string> {
  let id: string | undefined;
  await expect
    .poll(async () => {
      id = (await allChats(api)).find((c) => c.title === title)?.conversationId;
      return id != null;
    })
    .toBe(true);
  return id as string;
}

/** Three chats in the trash, and one live chat for the toast rows to delete. */
test.beforeAll(async () => {
  test.setTimeout(120_000);
  const { api } = await apiAs(WHO);
  const titles = [LONG_TITLE, CYR_TITLE, 'Short', TOAST_TITLE];
  const known = new Set((await allChats(api)).map((c) => c.title));
  const missing = titles.filter((t) => !known.has(t));
  if (missing.length > 0) {
    await importChats(api, missing);
  }
  for (const title of [LONG_TITLE, CYR_TITLE, 'Short']) {
    const id = await idOf(api, title);
    await api.delete('/api/convos', { data: { arg: { conversationId: id } } });
  }
  await api.dispose();
});

async function openAt(browser: Browser, viewport: { width: number; height: number }, theme: Theme) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ nav, theme: chosen }) => {
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
    },
    { nav: String(viewport.width >= 768), theme },
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[WHO].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs(WHO);
  return { who: WHO, context, page, api, userId, errors };
}

/** Up to 768px the sidebar is a drawer behind a header button, and it may already be open. */
async function showSidebar(page: Page, target: Locator) {
  const drawer = page.getByTestId('header-open-sidebar-button');
  if (!(await target.isVisible()) && (await drawer.isVisible())) {
    await drawer.click();
    return;
  }
  /* A short landscape screen starts with the panel folded behind the chat, the rail alone
     showing: the rail's Chats opens it. */
  const sidebar = page.getByRole('complementary', { name: 'Control Panel' });
  const box = await sidebar.boundingBox();
  if (box != null && box.width < 120) {
    await page.getByTestId('nav-rail').getByTestId('nav-panel-conversations').click();
    await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeGreaterThan(120);
  }
}

type Row = {
  id: string;
  arrange: (page: Page, api: APIRequestContext) => Promise<void>;
  surface: (page: Page) => Locator;
};

const ROWS: Row[] = [
  {
    id: 'trash-view',
    arrange: async (page, api) => {
      /* The toast rows leave their chat in the trash; the view measures the same three. */
      const toastChat = await idOf(api, TOAST_TITLE);
      await api.post('/api/convos/trash/restore', { data: { conversationIds: [toastChat] } });
      await showSidebar(page, page.getByTestId('nav-user'));
      await page.getByTestId('nav-user').click();
      await page.getByTestId('nav-trash').click();
      await expect(page.getByTestId('trash-row')).toHaveCount(3, { timeout: 20_000 });
      /* One row selected, so the bulk buttons are on screen too. */
      await page.getByTestId('trash-row').first().getByRole('checkbox').click();
      await expect(page.getByTestId('trash-restore-selected')).toBeVisible();
    },
    surface: (p) => p.getByTestId('trash-dialog'),
  },
  {
    id: 'trash-undo-toast',
    arrange: async (page, api) => {
      const id = await idOf(api, TOAST_TITLE);
      await api.post('/api/convos/trash/restore', { data: { conversationIds: [id] } });
      await page.reload();
      await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
      const item = page.locator(`[data-testid="convo-item"][data-conversation-id="${id}"]`);
      await showSidebar(page, item);
      await expect(item).toBeVisible({ timeout: 20_000 });
      await item.hover();
      /* A phone shows a placeholder trigger until the row's menu is first opened. */
      const menu = page.locator(`[id="conversation-menu-${id}"]`);
      if (await menu.isVisible()) {
        await menu.click();
      } else {
        await item.getByTestId('convo-options-trigger').click();
      }
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      const dialog = page.locator('#delete-conversation-dialog');
      await dialog.getByRole('button', { name: 'Delete' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId('toast-action')).toBeVisible();
      /* Pointer over the toast holds its timer while the checks run. */
      await page.getByTestId('toast-action').hover();
    },
    surface: (p) => p.locator('.toast-root .alert-root').filter({ hasText: 'Moved to Trash' }),
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const s = await openAt(browser, { width, height }, theme);
          try {
            await row.arrange(s.page, s.api);
            const surface = row.surface(s.page);
            await expect(surface.first()).toBeVisible({ timeout: 20_000 });
            await shoot(s.page, row.id, row.id, testInfo);
            await checkReflow(s.page, { feature: row.id, surface });
            expect(s.errors).toEqual([]);
          } finally {
            await close(s);
          }
        });
      }
    }
  });
}
