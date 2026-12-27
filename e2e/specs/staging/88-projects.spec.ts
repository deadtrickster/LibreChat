import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { close, open, MOCK_URL } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Projects: the Projects panel lists projects across boxes, a project's page shows its sessions
 * (box as a detail line), its Claude Code seats as presence, its rooms and board rows, and "new
 * session here" starts a letibot session in the project on one of its boxes, or in another folder
 * checked on that box, which can be saved as a project of its own. The reflow rows measure the
 * list, the page and the form at every viewport in both themes.
 */
const now = Date.now();
const SEAT_CC = 'box1/cc-5f1e2d3c-4b5a-4968-8776-655443322110';

const SESSIONS = [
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
    open_cards: 1,
    project: 'stroppy',
  },
  {
    id: 's-stroppy-docs',
    title: 'driver-docs',
    model_id: 'driver-docs@box2',
    llm: 'glm-coding',
    workspace: '/srv/stroppy-rust',
    host: 'box2',
    state: 'stopped',
    live: false,
    remote_control: true,
    last_activity_ms: now - 3 * 3_600_000,
    open_cards: 0,
    project: 'stroppy',
  },
];

const STROPPY = {
  name: 'stroppy',
  folders: { box1: '~/Projects/stroppy-rust', box2: '/srv/stroppy-rust' },
  keys: ['3f2a9c1b7e44', '9b1c0d2e3f40'],
  default_box: 'box2',
  prefer: ['box2', 'box1'],
  boxes: [
    {
      box: 'box2',
      folder: '/srv/stroppy-rust',
      path: '/srv/stroppy-rust',
      key: '9b1c0d2e3f40',
      rank: 0,
    },
    {
      box: 'box1',
      folder: '~/Projects/stroppy-rust',
      path: '/home/alex/Projects/stroppy-rust',
      key: '3f2a9c1b7e44',
      rank: 1,
    },
  ],
  model: 'darwin',
  mode: 'automode',
  engine: 'letibot',
  open_cards: 1,
  open_rows: 3,
  last_activity_ms: now - 60_000,
  registered: true,
  sessions: SESSIONS,
  seats: [
    {
      name: 'cc@box1',
      id: SEAT_CC,
      seat_id: SEAT_CC,
      kind: 'external',
      connected: true,
      project: '3f2a9c1b7e44',
      project_name: 'stroppy',
      label: 'stroppy-rust',
      doing: 'reading the sweep results for the warehouse scale run',
      box: 'box1',
    },
    {
      name: 'tpcc-sweep@box1',
      id: 'box1/s-stroppy-sweep',
      seat_id: 'box1/s-stroppy-sweep',
      kind: 'session',
      connected: true,
      project: '3f2a9c1b7e44',
      project_name: 'stroppy',
      label: 'stroppy-rust',
      doing: 'in turn',
      box: 'box1',
    },
  ],
  rooms: [
    { room: 'project/3f2a9c1b7e44', box: 'box1' },
    { room: 'project/9b1c0d2e3f40', box: 'box2' },
  ],
  board: [
    {
      seat: SEAT_CC,
      name: 'cc@box1',
      box: 'box1',
      rows: [
        {
          content: 'compare the sweep with the baseline',
          status: 'in_progress',
          by: 'model',
          when: null,
          needs: [],
        },
        {
          content: 'which warehouse count goes in the report',
          status: 'pending',
          by: 'model',
          when: null,
          needs: [{ kind: 'operator', content: '' }],
        },
      ],
    },
    {
      seat: 'box1/s-stroppy-sweep',
      name: 'tpcc-sweep@box1',
      box: 'box1',
      rows: [
        {
          content: 'run the 64-warehouse pass',
          status: 'pending',
          by: 'operator',
          when: null,
          needs: [],
        },
      ],
    },
  ],
};

const PROJECTS = [
  STROPPY,
  {
    name: 'letibot',
    folders: { box3: '~/Projects/letibot' },
    keys: ['aa11bb22cc33'],
    default_box: 'box3',
    model: 'glm-coding',
    mode: 'automode',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 12,
    last_activity_ms: now - 10 * 60_000,
    registered: true,
    sessions: [],
    seats: [],
    rooms: [],
    board: [],
  },
  {
    name: 'fleet',
    folders: { box3: '~' },
    keys: ['dd44ee55ff66'],
    default_box: 'box3',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: now - 2 * 86_400_000,
    registered: true,
    sessions: [],
    seats: [],
    rooms: [],
    board: [],
  },
  {
    name: 'scratch-tool-with-a-long-folder-label',
    folders: { box2: '~/scratch/scratch-tool-with-a-long-folder-label' },
    keys: ['0123456789ab'],
    default_box: 'box2',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: 0,
    registered: false,
    sessions: [],
    seats: [],
    rooms: [],
    board: [],
  },
];

type Log = { t: number; method: string; path: string; body?: Record<string, unknown> };

async function letibotKey(s: Session, apiKey = 'e2e-token') {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/* Folders on the boxes besides the projects' own, for "other folder" and "save as project". */
const LONG_FOLDER =
  '~/scratch/experiments/a-folder-with-a-rather-long-name-that-has-to-wrap-somewhere/and-deeper';
const DIRS = [
  { box: 'box1', path: '~/scratch/new.tool', git: true },
  { box: 'box1', path: LONG_FOLDER, git: false },
];

async function seed(mock: APIRequestContext, extra: Record<string, unknown> = {}) {
  await mock.post('/_mock/head/reset');
  const sessions = await mock.post('/_mock/head/sessions', { data: { sessions: SESSIONS } });
  expect(sessions.ok()).toBeTruthy();
  const projects = await mock.post('/_mock/head/projects', {
    data: { projects: PROJECTS, dirs: DIRS, ...extra },
  });
  expect(projects.ok()).toBeTruthy();
}

const projectsPanel = (page: Page) => page.getByTestId('letibot-projects-panel');

async function openProjects(page: Page) {
  const panel = projectsPanel(page);
  const rail = page.getByTestId('nav-panel-letibot-projects');
  const mounted = await rail
    .waitFor({ state: 'attached', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (mounted && (await rail.isVisible().catch(() => false))) {
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: /^Projects$/ });
    await expect(item).toBeVisible();
    await item.click();
    await expect(page.locator('[role="menu"]').filter({ hasText: 'Projects' })).toBeHidden();
  }
  await expect(panel).toBeVisible();
  return panel;
}

function projectRow(panel: Locator, name: string) {
  return panel.locator(`[data-testid="letibot-project-row"][data-project="${name}"]`);
}

async function openStroppy(page: Page) {
  const panel = await openProjects(page);
  await projectRow(panel, 'stroppy').getByRole('button').first().click();
  await expect(panel.getByTestId('letibot-project-sessions')).toBeVisible();
  return panel;
}

test.describe('projects', () => {
  let mock: APIRequestContext;
  test.beforeEach(async () => {
    mock = await pwRequest.newContext({ baseURL: MOCK_URL });
    await seed(mock);
  });
  test.afterEach(async () => {
    await mock.dispose();
  });

  test('the list orders by activity, pins first, marks an auto-project, and is owner-only', async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openProjects(alex.page);
    const rows = panel.getByTestId('letibot-project-row');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0)).toHaveAttribute('data-project', 'stroppy');
    await expect(rows.nth(1)).toHaveAttribute('data-project', 'letibot');
    const stroppy = projectRow(panel, 'stroppy');
    await expect(stroppy).toHaveAttribute('data-live', 'true');
    await expect(stroppy.getByTestId('letibot-project-detail')).toContainText('1 live · 2 boxes');
    await expect(stroppy.getByTestId('letibot-project-cards')).toHaveText('1 card');
    await expect(stroppy.getByTestId('letibot-project-rows')).toHaveText('3 rows');
    const auto = projectRow(panel, 'scratch-tool-with-a-long-folder-label');
    await expect(auto.getByTestId('letibot-project-auto')).toHaveText('auto');
    await shoot(alex.page, 'projects', 'list', testInfo);

    await projectRow(panel, 'fleet').getByTestId('letibot-project-pin').click();
    await expect(rows.nth(0)).toHaveAttribute('data-project', 'fleet');
    await expect(projectRow(panel, 'fleet')).toHaveAttribute('data-pinned', 'true');
    await alex.page.reload();
    await expect(
      (await openProjects(alex.page)).getByTestId('letibot-project-row').nth(0),
    ).toHaveAttribute('data-project', 'fleet');

    const kid = await open(browser, 'kid');
    await letibotKey(kid, 'e2e-viewer-key');
    await kid.page.goto('/c/new');
    await expect(kid.page.getByTestId('text-input')).toBeVisible();
    await expect(kid.page.getByTestId('nav-panel-letibot-projects')).toHaveCount(0);
    await close(alex, kid);
  });

  test('a project page: sessions with their box, seats as presence, rooms, and board rows', async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);

    const sessions = panel.locator(
      '[data-testid="letibot-project-sessions"] [data-testid="letibot-session-row"]',
    );
    await expect(sessions).toHaveCount(2);
    await expect(sessions.nth(0)).toHaveAttribute('data-session-id', 's-stroppy-sweep');
    await expect(sessions.nth(0).getByTestId('letibot-session-detail')).toContainText(
      /box1 · .*darwin/,
    );
    await expect(sessions.nth(1).getByTestId('letibot-session-detail')).toContainText(
      /box2 · .*glm-coding/,
    );
    await expect(sessions.nth(1).getByTestId('letibot-session-wake')).toHaveText('Wake');

    const seats = panel.getByTestId('letibot-project-seat');
    await expect(seats).toHaveCount(1);
    await expect(seats.first()).toHaveText(
      'cc@box1 · reading the sweep results for the warehouse scale run',
    );
    await expect(panel.getByTestId('letibot-project-room')).toHaveCount(2);
    await expect(panel.getByTestId('letibot-project-room').first()).toHaveText('stroppybox1');
    await expect(panel.getByTestId('letibot-project-board-seat')).toHaveCount(2);
    await expect(panel.getByTestId('letibot-seat-todo-row')).toHaveCount(3);
    await shoot(alex.page, 'projects', 'page', testInfo);

    // The seat's DM is its board and thread in the Boards panel.
    await seats.first().getByRole('button').click();
    await expect(alex.page.getByTestId('letibot-boards-panel')).toBeVisible();
    await expect(alex.page.getByTestId('letibot-seat-composer')).toBeVisible();
    await expect(alex.page.getByTestId('letibot-seat-messages')).toHaveAttribute(
      'data-seat',
      SEAT_CC,
    );
    await close(alex);
  });

  test('a stored session wakes from the project page', async ({ browser }) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);
    const since = Date.now() / 1000 - 1;
    await panel
      .locator('[data-testid="letibot-session-row"][data-session-id="s-stroppy-docs"] button')
      .first()
      .click();
    await expect
      .poll(async () => {
        const log: Log[] = await (await mock.get('/_log')).json();
        return log.some(
          (row) =>
            row.t >= since &&
            row.method === 'POST' &&
            row.path === '/head/v1/sessions/s-stroppy-docs/wake',
        );
      })
      .toBe(true);
    await close(alex);
  });

  test('new session here: the preferred box first, only the project boxes, started by project name', async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);
    await panel.getByTestId('letibot-project-new').click();
    const form = panel.getByTestId('letibot-project-new-session');
    const box = form.getByTestId('letibot-project-new-box');
    await expect(box).toHaveValue('box2');
    await expect(box.locator('option')).toHaveText(['box2', 'box1']);
    await expect(form.getByTestId('letibot-project-new-folder')).toHaveText('/srv/stroppy-rust');
    await expect(form.getByTestId('letibot-project-new-model')).toHaveValue('darwin');
    await expect(form.getByTestId('letibot-project-new-mode')).toHaveValue('automode');
    await expect(form.getByTestId('letibot-project-new-engine')).toHaveText('Engine: letibot');
    await shoot(alex.page, 'projects', 'new', testInfo);

    await box.selectOption('box1');
    await expect(form.getByTestId('letibot-project-new-folder')).toHaveText(
      '/home/alex/Projects/stroppy-rust',
    );
    await form.getByTestId('letibot-project-new-prompt').fill('rerun the sweep at 64 warehouses');
    await form.getByTestId('letibot-project-new-start').click();

    await expect
      .poll(async () => (await (await mock.get('/_mock/head/state')).json()).starts)
      .toEqual([
        {
          project: 'stroppy',
          host: 'box1',
          model: 'darwin',
          mode: 'automode',
          prompt: 'rerun the sweep at 64 warehouses',
        },
      ]);
    // The new session's chat opens: its project is the crumb, the picker names title@box.
    await expect(alex.page.getByTestId('model-selector-button')).toContainText('stroppy-1@box1', {
      timeout: 20_000,
    });
    const crumb = alex.page.getByTestId('header-project-crumb');
    await expect(crumb).toHaveText('stroppy');
    await expect(alex.page.getByRole('navigation', { name: 'Breadcrumb' })).toBeVisible();
    await shoot(alex.page, 'projects', 'started', testInfo);
    await close(alex);
  });

  test('a refused start keeps the form and says why', async ({ browser }) => {
    await seed(mock, {
      start_refusal: {
        status: 400,
        error: { code: 'no_folder_on_host', message: 'stroppy has no folder on box2' },
      },
    });
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);
    await panel.getByTestId('letibot-project-new').click();
    await panel.getByTestId('letibot-project-new-start').click();
    await expect(panel.getByTestId('letibot-project-new-error')).toHaveText(
      'The project has no folder on this box.',
    );
    await expect(panel.getByTestId('letibot-project-new-session')).toBeVisible();
    await close(alex);
  });

  test('another folder: checked on the box, started by its resolved path', async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);
    await panel.getByTestId('letibot-project-new').click();
    const form = panel.getByTestId('letibot-project-new-session');
    await form.getByTestId('letibot-project-new-box').selectOption('box1');
    await form.getByTestId('letibot-project-new-where-other').check({ force: true });
    const other = form.getByTestId('letibot-project-new-other');
    await other.fill('~/scratch/new.tool');
    await other.blur();
    const check = form.getByTestId('letibot-project-new-check');
    await expect(check).toHaveAttribute('data-state', 'ok');
    await expect(check).toHaveText('Found /home/alex/scratch/new.tool · git');
    await expect(form.getByTestId('letibot-project-save-open')).toBeVisible();
    await shoot(alex.page, 'projects', 'other-ok', testInfo);

    await form.getByTestId('letibot-project-new-start').click();
    await expect
      .poll(async () => (await (await mock.get('/_mock/head/state')).json()).starts)
      .toEqual([
        {
          folder: '/home/alex/scratch/new.tool',
          host: 'box1',
          model: 'darwin',
          mode: 'automode',
        },
      ]);
    await expect(alex.page.getByTestId('model-selector-button')).toContainText('new-1@box1', {
      timeout: 20_000,
    });
    await close(alex);
  });

  test('another folder that is not there says why and never starts', async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);
    await panel.getByTestId('letibot-project-new').click();
    const form = panel.getByTestId('letibot-project-new-session');
    await form.getByTestId('letibot-project-new-box').selectOption('box1');
    await form.getByTestId('letibot-project-new-where-other').check({ force: true });
    await form.getByTestId('letibot-project-new-other').fill('/srv/gone');
    await form.getByTestId('letibot-project-new-start').click();
    const check = form.getByTestId('letibot-project-new-check');
    await expect(check).toHaveAttribute('data-state', 'missing');
    await expect(check).toHaveText('`/srv/gone` is not a folder on `box1`');
    await expect(form.getByTestId('letibot-project-new-start')).toBeDisabled();
    await expect(form.getByTestId('letibot-project-save-open')).toHaveCount(0);
    await shoot(alex.page, 'projects', 'other-missing', testInfo);

    await form.getByTestId('letibot-project-new-other').fill('scratch');
    await form.getByTestId('letibot-project-new-other').blur();
    await expect(check).toHaveAttribute('data-state', 'failed');
    await expect(check).toHaveText('Give an absolute path, or one under ~.');
    expect((await (await mock.get('/_mock/head/state')).json()).starts).toEqual([]);
    await close(alex);
  });

  test('save as project: named from the folder, written, listed and opened', async ({
    browser,
  }, testInfo) => {
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const panel = await openStroppy(alex.page);
    await panel.getByTestId('letibot-project-new').click();
    const form = panel.getByTestId('letibot-project-new-session');
    await form.getByTestId('letibot-project-new-box').selectOption('box1');
    await form.getByTestId('letibot-project-new-where-other').check({ force: true });
    const other = form.getByTestId('letibot-project-new-other');
    await other.fill('~/scratch/new.tool');
    await other.blur();
    await form.getByTestId('letibot-project-save-open').click();
    const name = form.getByTestId('letibot-project-save-name');
    await expect(name).toHaveValue('new-tool');
    await name.fill('stroppy');
    await form.getByTestId('letibot-project-save-confirm').click();
    await expect(form.getByTestId('letibot-project-save-error')).toHaveText(
      'A project of this name exists.',
    );
    await shoot(alex.page, 'projects', 'save', testInfo);

    await name.fill('new-tool');
    await form.getByTestId('letibot-project-save-confirm').click();
    const page = panel.getByTestId('letibot-project-page');
    await expect(page).toHaveAttribute('data-project', 'new-tool');
    await expect(panel.getByTestId('letibot-project-folders')).toContainText(
      '/home/alex/scratch/new.tool',
    );
    const saves = (await (await mock.get('/_mock/head/state')).json()).project_saves;
    expect(saves).toEqual([{ name: 'new-tool', folders: { box1: '/home/alex/scratch/new.tool' } }]);

    await panel.getByTestId('letibot-project-back').click();
    await expect(projectRow(panel, 'new-tool')).toBeVisible();
    await shoot(alex.page, 'projects', 'saved', testInfo);

    // The saved project starts by name.
    await projectRow(panel, 'new-tool').getByRole('button').first().click();
    await panel.getByTestId('letibot-project-new').click();
    await panel.getByTestId('letibot-project-new-start').click();
    await expect
      .poll(async () => (await (await mock.get('/_mock/head/state')).json()).starts)
      .toEqual([{ project: 'new-tool', host: 'box1' }]);
    await close(alex);
  });
});

/* Reflow: the list, the page and the form at every viewport, light and dark. */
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

const ROWS: { id: string; arrange: (page: Page) => Promise<void> }[] = [
  {
    id: 'projects-list',
    arrange: async (page) => {
      await openProjects(page);
      await expect(page.getByTestId('letibot-project-row')).toHaveCount(4);
    },
  },
  {
    id: 'projects-page',
    arrange: async (page) => {
      await openStroppy(page);
      await expect(page.getByTestId('letibot-seat-todo-row')).toHaveCount(3);
    },
  },
  {
    id: 'projects-new',
    arrange: async (page) => {
      const panel = await openStroppy(page);
      await panel.getByTestId('letibot-project-new').click();
      await expect(panel.getByTestId('letibot-project-new-session')).toBeVisible();
    },
  },
  {
    id: 'projects-other-save',
    arrange: async (page) => {
      const form = await otherFolder(page, LONG_FOLDER);
      await expect(form.getByTestId('letibot-project-new-check')).toHaveAttribute(
        'data-state',
        'ok',
      );
      await form.getByTestId('letibot-project-save-open').click();
      await expect(form.getByTestId('letibot-project-save-name')).toBeVisible();
    },
  },
  {
    id: 'projects-other-missing',
    arrange: async (page) => {
      const form = await otherFolder(page, `${LONG_FOLDER}-that-is-not-there`);
      await expect(form.getByTestId('letibot-project-new-check')).toHaveAttribute(
        'data-state',
        'missing',
      );
    },
  },
];

/** The form with another folder on box1 typed and checked. */
async function otherFolder(page: Page, folder: string) {
  const panel = await openStroppy(page);
  await panel.getByTestId('letibot-project-new').click();
  const form = panel.getByTestId('letibot-project-new-session');
  await form.getByTestId('letibot-project-new-box').selectOption('box1');
  await form.getByTestId('letibot-project-new-where-other').check({ force: true });
  const other = form.getByTestId('letibot-project-new-other');
  await other.fill(folder);
  await other.blur();
  return form;
}

/**
 * A project page names its project at every size, the phone drawer's header carries no brand mark
 * beside the panel switcher, and on a desktop the panel opens wide enough to read as a page.
 */
async function expectProjectsChrome(page: Page, rowId: string, width: number) {
  const panel = projectsPanel(page);
  if (rowId !== 'projects-list') {
    await expect(panel.getByRole('heading', { name: 'stroppy', exact: true })).toBeVisible();
  }
  if (width <= 768) {
    await expect(page.getByTestId('nav-brand-mark').filter({ visible: true })).toHaveCount(0);
    return;
  }
  /* The aside is at least min(560px, 40% of the viewport); the rail takes its 52px of that and the
     panel's border a few more. Polled: the aside animates its width when the panel opens. */
  const floor = Math.min(560, width * 0.4) - 52 - 12;
  await expect
    .poll(async () => (await panel.boundingBox())?.width ?? 0, {
      message: `projects panel width at ${width}`,
    })
    .toBeGreaterThanOrEqual(floor);
}

for (const [width, height] of VIEWPORTS) {
  test.describe(`reflow ${width}x${height}`, () => {
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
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
            await row.arrange(alex.page);
            await expectProjectsChrome(alex.page, row.id, width);
            await shoot(alex.page, row.id, row.id, testInfo);
            await checkReflow(alex.page, {
              feature: row.id,
              surface: projectsPanel(alex.page),
            });
            expect(alex.errors).toEqual([]);
          } finally {
            await close(alex);
            await mock.dispose();
          }
        });
      }
    }
  });
}
