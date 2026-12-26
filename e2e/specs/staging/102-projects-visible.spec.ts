import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, open, MOCK_URL } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The head's projects are in the chats list's Projects section, the one place the sidebar says
 * Projects, beside the chat folders: an owner opens the sidebar and finds them with their live
 * counts, a row opens the project, and the New chat control is on the same screen.
 */
const now = Date.now();

const PROJECTS = [
  {
    name: 'stroppy',
    folders: { box1: '~/Projects/stroppy-rust' },
    keys: ['3f2a9c1b7e44'],
    default_box: 'box1',
    prefer: ['box1'],
    boxes: [
      { box: 'box1', folder: '~/Projects/stroppy-rust', path: '', key: '3f2a9c1b7e44', rank: 0 },
    ],
    model: 'darwin',
    mode: 'automode',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: now - 60_000,
    registered: true,
    sessions: [
      {
        id: 's-stroppy-sweep',
        title: 'tpcc-sweep',
        model_id: 'tpcc-sweep@box1',
        llm: 'darwin',
        workspace: '/home/alex/Projects/stroppy-rust',
        host: 'box1',
        state: 'running',
        live: true,
        remote_control: true,
        last_activity_ms: now - 60_000,
        open_cards: 0,
        project: 'stroppy',
      },
    ],
    seats: [],
    rooms: [],
    board: [],
  },
  ...['letibot', 'rano', 'fleet'].map((name, at) => ({
    name,
    folders: { box3: `~/Projects/${name}` },
    keys: [`aa11bb22cc3${at}`],
    default_box: 'box3',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: now - (at + 2) * 3_600_000,
    registered: true,
    sessions: [],
    seats: [],
    rooms: [],
    board: [],
  })),
];

async function letibotKey(s: Session, apiKey = 'e2e-token') {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seed(mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  const seeded = await mock.post('/_mock/head/projects', { data: { projects: PROJECTS } });
  expect(seeded.ok()).toBeTruthy();
}

const section = (page: Page) => page.getByTestId('sidebar-projects-section');
const headRows = (page: Page) => page.getByTestId('sidebar-letibot-project');
/** The chat folders' own control in the section: All projects, where a folder is created. */
const allProjects = (page: Page) =>
  section(page).filter({ visible: true }).getByRole('button', { name: 'All projects' });

/** The chats list, as a phone or a desktop shows it after a fresh login. */
async function openChats(page: Page) {
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  await page.evaluate(() => sessionStorage.removeItem('letibot:open-project')).catch(() => {});
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
  } else {
    const chats = page
      .getByRole('complementary', { name: 'Control Panel' })
      .getByTestId('nav-panel-conversations');
    if ((await chats.getAttribute('aria-pressed')) !== 'true') {
      await chats.click();
    }
  }
  await expect(allProjects(page)).toBeVisible();
}

/** New chat, named in words, at the head of the same list. */
const newChatControl = (page: Page) => page.getByTestId('sidebar-new-chat-row');

test.describe('projects in the chats list', () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`an owner finds the head's projects where it says Projects (${viewport.width})`, async ({
      browser,
    }) => {
      const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
      await seed(mock);
      const alex = await open(browser, 'alex', { viewport, hasTouch: viewport.width < 768 });
      const kid = await open(browser, 'kid', { viewport, hasTouch: viewport.width < 768 });
      try {
        await letibotKey(alex);
        await alex.page.goto('/c/new');
        await openChats(alex.page);
        await expect(headRows(alex.page)).toHaveCount(4);
        await expect(headRows(alex.page).nth(0)).toHaveAttribute('data-project', 'stroppy');
        await expect(
          headRows(alex.page).nth(0).getByTestId('sidebar-letibot-project-live'),
        ).toHaveText('1 live');
        /* The chat folders keep their own control beside the head's projects. */
        await expect(allProjects(alex.page)).toBeVisible();
        await expect(newChatControl(alex.page)).toBeVisible();

        /* The folders' control leads to the page where a new folder project is made. */
        await allProjects(alex.page).click();
        await expect(alex.page).toHaveURL(/\/projects/);
        await expect(alex.page.getByRole('button', { name: 'New Project' }).first()).toBeVisible();
        await alex.page.goto('/c/new');
        await openChats(alex.page);

        await headRows(alex.page).nth(0).getByRole('button').click();
        const panel = alex.page.getByTestId('letibot-projects-panel');
        await expect(panel).toBeVisible();
        await expect(panel.getByTestId('letibot-project-sessions')).toBeVisible();

        await letibotKey(kid, 'e2e-viewer-key');
        await kid.page.goto('/c/new');
        await openChats(kid.page);
        await expect(allProjects(kid.page)).toBeVisible();
        await expect(headRows(kid.page)).toHaveCount(0);
        expect(alex.errors).toEqual([]);
      } finally {
        await close(alex, kid);
        await mock.dispose();
      }
    });
  }
});

for (const [width, height] of [
  [390, 844],
  [900, 1000],
  [1440, 900],
] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`reflow ${width}x${height} chats-projects ${theme}`, async ({ browser }, testInfo) => {
      const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
      await seed(mock);
      const alex = await open(browser, 'alex', {
        viewport: { width, height },
        hasTouch: width < 768,
      });
      try {
        await letibotKey(alex);
        await alex.context.addInitScript(
          (chosen) => localStorage.setItem('color-theme', chosen),
          theme,
        );
        await alex.page.goto('/c/new');
        await openChats(alex.page);
        await expect(headRows(alex.page)).toHaveCount(4);
        await expect(newChatControl(alex.page)).toBeVisible();
        await shoot(alex.page, 'chats-projects', 'chats-projects', testInfo);
        await checkReflow(alex.page, { feature: 'chats-projects', surface: section(alex.page) });
        expect(alex.errors).toEqual([]);
      } finally {
        await close(alex);
        await mock.dispose();
      }
    });
  }
}
