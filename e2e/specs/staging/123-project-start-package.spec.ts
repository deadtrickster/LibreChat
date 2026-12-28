import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, open, MOCK_URL } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Start a package from a project page: name, repo folder, brief, model and mode. head-api cuts a
 * worktree on `pk/<id>/<name>`; the page shows the branch and the package's session opens. An
 * older head ignores `package`, and the body names no host, so it refuses with `unknown_host`:
 * the form says this letibot does not start packages yet, and no session is started.
 */
const now = Date.now();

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
  open_cards: 0,
  open_rows: 0,
  last_activity_ms: now - 60_000,
  registered: true,
  sessions: [],
  seats: [],
  rooms: [],
  board: [],
};

const FLEET = {
  ...STROPPY,
  name: 'fleet',
  folders: { box3: '~/Projects/fleet' },
  keys: ['dd44ee55ff66'],
  default_box: 'box3',
  prefer: ['box3'],
  boxes: [
    {
      box: 'box3',
      folder: '~/Projects/fleet',
      path: '/home/alex/Projects/fleet',
      key: 'dd44ee55ff66',
      rank: 0,
    },
  ],
  model: 'glm-coding',
  mode: 'allow-all',
  last_activity_ms: now - 3_600_000,
};

const BRIEF =
  'Login keeps the session cookie after a password change. Clear it on change, add a test that ' +
  'logs in, changes the password and expects the old cookie to be refused.';

async function seed(mock: APIRequestContext, extra: Record<string, unknown> = {}) {
  await mock.post('/_mock/head/reset');
  expect((await mock.post('/_mock/head/sessions', { data: { sessions: [] } })).ok()).toBeTruthy();
  const projects = await mock.post('/_mock/head/projects', {
    data: { projects: [STROPPY, FLEET], dirs: [], ...extra },
  });
  expect(projects.ok()).toBeTruthy();
}

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

const projectsPanel = (page: Page) => page.getByTestId('letibot-projects-panel');

async function openProject(page: Page, name = 'stroppy') {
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
  }
  await expect(panel).toBeVisible();
  // The panel keeps the open project for the tab: a drawer opened again shows the page itself.
  const shown = panel.getByTestId('letibot-project-page');
  const current = (await shown.count()) > 0 ? await shown.getAttribute('data-project') : null;
  if (current !== name) {
    await panel
      .locator(`[data-testid="letibot-project-row"][data-project="${name}"]`)
      .getByRole('button')
      .first()
      .click();
  }
  await expect(panel.getByTestId('letibot-project-page')).toHaveAttribute('data-project', name);
  return panel;
}

async function openForm(page: Page, name = 'stroppy') {
  const panel = await openProject(page, name);
  await panel.getByTestId('letibot-project-new-package-open').click();
  const form = panel.getByTestId('letibot-project-new-package');
  await expect(form).toBeVisible();
  return { panel, form };
}

async function fillForm(page: Page) {
  const { panel, form } = await openForm(page);
  await form.getByTestId('letibot-project-package-name').fill('fix-login');
  await form.getByTestId('letibot-project-package-brief').fill(BRIEF);
  return { panel, form };
}

const starts = async (mock: APIRequestContext) =>
  (await (await mock.get('/_mock/head/state')).json()).starts;

test.describe('start a package from a project page', () => {
  let mock: APIRequestContext;
  test.beforeEach(async () => {
    mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  });
  test.afterEach(async () => {
    await mock.dispose();
  });

  test('the form: name, repo folder from the project, brief, model and mode', async ({
    browser,
  }, testInfo) => {
    await seed(mock, { packages: true });
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const { panel, form } = await openForm(alex.page);
    await expect(panel.getByTestId('letibot-project-new')).toHaveCount(0);
    const repo = form.getByTestId('letibot-project-package-repo');
    await expect(repo).toHaveValue('box2');
    await expect(repo.locator('option')).toHaveText([
      'box2 · /srv/stroppy-rust',
      'box1 · /home/alex/Projects/stroppy-rust',
    ]);
    await expect(form.getByTestId('letibot-project-package-model')).toHaveValue('darwin');
    await expect(form.getByTestId('letibot-project-package-mode')).toHaveValue('automode');
    const startButton = form.getByTestId('letibot-project-package-start');
    await expect(startButton).toHaveText('Start package');
    await expect(startButton).toBeDisabled();

    await form.getByTestId('letibot-project-package-name').fill('fix login!');
    await form.getByTestId('letibot-project-package-brief').fill(BRIEF);
    await startButton.click();
    await expect(form.getByTestId('letibot-project-package-error')).toHaveText(
      'Letters, digits, -, _ and . only, up to 64.',
    );
    expect(await starts(mock)).toEqual([]);
    await shoot(alex.page, 'project-package', 'name-refused', testInfo);

    await form.getByTestId('letibot-project-package-cancel').click();
    await expect(form).toHaveCount(0);
    await expect(panel.getByTestId('letibot-project-new')).toBeVisible();

    // A project row's allow-all is not taken for a package: the mode is left for the user to name.
    await panel.getByTestId('letibot-project-back').click();
    const fleet = await openForm(alex.page, 'fleet');
    await expect(fleet.form.getByTestId('letibot-project-package-mode')).toHaveValue('');
    await expect(fleet.form.getByTestId('letibot-project-package-model')).toHaveValue('glm-coding');
    expect(alex.errors).toEqual([]);
    await close(alex);
  });

  test('a started package shows its branch and opens its session', async ({
    browser,
  }, testInfo) => {
    await seed(mock, { packages: true });
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const { panel, form } = await fillForm(alex.page);
    await form.getByTestId('letibot-project-package-repo').selectOption('box1');
    await form.getByTestId('letibot-project-package-start').click();

    await expect
      .poll(() => starts(mock))
      .toEqual([
        {
          package: 'fix-login',
          folder: '/home/alex/Projects/stroppy-rust',
          brief: BRIEF,
          model: 'darwin',
          mode: 'automode',
        },
      ]);
    const started = panel.getByTestId('letibot-project-package-started');
    await expect(started).toBeVisible();
    await expect(started).toContainText('Package fix-login started on its branch');
    await expect(started.getByTestId('letibot-project-package-branch')).toHaveText(
      /^pk\/[A-Za-z0-9-]+\/fix-login$/,
    );
    await expect(form).toHaveCount(0);
    await expect(alex.page.getByTestId('model-selector-button')).toContainText('fix-login@box1', {
      timeout: 20_000,
    });
    await shoot(alex.page, 'project-package', 'started', testInfo);

    await started.getByTestId('letibot-project-package-dismiss').click();
    await expect(started).toHaveCount(0);
    expect(alex.errors).toEqual([]);
    await close(alex);
  });

  test('an older head-api: the form says packages are not started yet, and no session starts', async ({
    browser,
  }, testInfo) => {
    await seed(mock);
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const { panel, form } = await fillForm(alex.page);
    await form.getByTestId('letibot-project-package-start').click();
    const error = form.getByTestId('letibot-project-package-error');
    await expect(error).toHaveText('This letibot does not start packages yet.');
    await expect(error).toHaveAttribute('data-code', 'package_unsupported');
    await expect(form).toBeVisible();
    await expect(panel.getByTestId('letibot-project-package-started')).toHaveCount(0);
    // The body named no host, so the older head refused it rather than start a plain session.
    expect(await starts(mock)).toEqual([
      {
        package: 'fix-login',
        folder: '/srv/stroppy-rust',
        brief: BRIEF,
        model: 'darwin',
        mode: 'automode',
      },
    ]);
    const held = await mock.get('/head/v1/sessions', {
      headers: { authorization: 'Bearer e2e-token' },
    });
    expect(held.ok()).toBeTruthy();
    expect(JSON.stringify(await held.json())).not.toContain('fix-login');
    await shoot(alex.page, 'project-package', 'old-head', testInfo);

    // A head that has no start route at all says the same.
    await seed(mock, {
      start_refusal: { status: 404, error: { code: 'not_found', message: 'no route' } },
    });
    await form.getByTestId('letibot-project-package-start').click();
    await expect(error).toHaveText('This letibot does not start packages yet.');
    await close(alex);
  });

  test("a newer head's refusal keeps the form and says the head's own sentence", async ({
    browser,
  }) => {
    await seed(mock, {
      packages: true,
      start_refusal: {
        status: 400,
        error: {
          code: 'not_a_repository',
          message: '`/srv/stroppy-rust` is not in a git repository on this box',
        },
      },
    });
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    await alex.page.goto('/c/new');
    const { form } = await fillForm(alex.page);
    await form.getByTestId('letibot-project-package-start').click();
    await expect(form.getByTestId('letibot-project-package-error')).toHaveText(
      '`/srv/stroppy-rust` is not in a git repository on this box',
    );
    await close(alex);
  });
});

/* Reflow: the page with its two buttons, the filled form, a started package and the older head's
   message, at every viewport the density rows used, light and dark. */
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
];
const THEMES = ['light', 'dark'] as const;

const ROWS: { id: string; packages: boolean; arrange: (page: Page) => Promise<void> }[] = [
  {
    id: 'package-page',
    packages: true,
    arrange: async (page) => {
      await openProject(page);
    },
  },
  {
    id: 'package-form',
    packages: true,
    arrange: async (page) => {
      await fillForm(page);
    },
  },
  {
    id: 'package-old-head',
    packages: false,
    arrange: async (page) => {
      const { form } = await fillForm(page);
      await form.getByTestId('letibot-project-package-start').click();
      await expect(form.getByTestId('letibot-project-package-error')).toBeVisible();
    },
  },
  {
    id: 'package-started',
    packages: true,
    arrange: async (page) => {
      const { panel, form } = await fillForm(page);
      await form.getByTestId('letibot-project-package-start').click();
      // A phone's header names the session by its title alone, without the box.
      await expect(page.getByTestId('model-selector-button')).toContainText('fix-login', {
        timeout: 20_000,
      });
      // A phone's drawer closes on the opened session; the branch waits on the page behind it.
      if ((page.viewportSize()?.width ?? 0) <= 768) {
        await expect(panel).toBeHidden();
        await openProject(page);
      }
      await expect(panel.getByTestId('letibot-project-package-started')).toBeVisible();
    },
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`package reflow ${width}x${height}`, () => {
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
          await seed(mock, row.packages ? { packages: true } : {});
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
