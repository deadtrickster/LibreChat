import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, MOCK_URL, PASSWORD, send, startChat, USERS } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The leftover fixes of the 12-24 sweep: the ask card, low-content titles, dictation's default,
 * thoughts in markdown, page drags, OpenSCAD highlighting and the sessions panel. Kid's account,
 * so its chats and keys stay out of the other specs' sidebars.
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
const QUESTION = 'Which database should the e2e migration target?';

let askChat = '';
let thinkChat = '';
let scadChat = '';

async function loggedIn(
  browser: Browser,
  width: number,
  height: number,
  theme: Theme,
  lang = 'en-US',
) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(
    ({ chosen, language }) => {
      localStorage.setItem('color-theme', chosen);
      localStorage.setItem('lang', JSON.stringify(language));
    },
    { chosen: theme, language: lang },
  );
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/Email|почт/i).fill(USERS.kid.email);
  await page.getByLabel(/Password|Пароль/i).fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

const dock = (page: Page) => page.getByTestId('card-dock');

async function openAsk(page: Page) {
  await page.goto(`/c/${askChat}`);
  await expect(dock(page)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(500);
}

async function openThought(page: Page) {
  await page.goto(`/c/${thinkChat}`);
  const toggle = page.getByRole('button', { name: /thoughts/i }).first();
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  await toggle.click();
  await expect(page.getByTestId('thought-markdown').first()).toBeVisible();
  await page.waitForTimeout(500);
}

async function openScad(page: Page) {
  await page.goto(`/c/${scadChat}`);
  await expect(page.locator('code.language-scad').first()).toBeVisible({ timeout: 30_000 });
  await page.locator('code.language-scad').first().scrollIntoViewIfNeeded();
}

const SESSIONS = Array.from({ length: 10 }, (_, n) => ({
  id: `s-left-${n}`,
  title: n === 0 ? '' : `Leftover task ${n}`,
  model_id: n === 0 ? 'untitled@staging' : `leftover-${n}@staging`,
  llm: 'glm',
  workspace: n === 0 ? '/home/kid/projects/garden' : `/home/kid/projects/folder${n}`,
  host: ['box2', 'box1', 'local'][n % 3],
  state: n % 2 === 0 ? 'idle' : 'stopped',
  live: n % 4 === 0,
  last_activity_ms: 1734567890000 - n * 60_000,
  open_cards: n === 4 ? 2 : 0,
}));

async function openSessions(page: Page) {
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  const rail = page.getByTestId('nav-panel-letibot-sessions').filter({ visible: true });
  if (
    await rail
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await rail.first().click();
  } else {
    await page.getByTestId('header-open-sidebar-button').filter({ visible: true }).first().click();
    await page.getByTestId('panel-switcher-button').filter({ visible: true }).first().click();
    await page.locator('[role^="menuitem"]', { hasText: /sessions/i }).click();
  }
  await expect(page.getByTestId('letibot-session-row').first()).toBeVisible({ timeout: 15_000 });
}

type Row = {
  id: string;
  arrange: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  lang?: string;
  focus?: boolean;
};

const ROWS: Row[] = [
  { id: 'ask-card', arrange: openAsk, surface: dock },
  { id: 'ask-card-ru', arrange: openAsk, surface: dock, lang: 'ru' },
  {
    id: 'thought-markdown',
    arrange: openThought,
    surface: (p) => p.getByTestId('thought-markdown').first(),
  },
  {
    id: 'scad-code',
    arrange: openScad,
    surface: (p) => p.locator('pre:has(code.language-scad)').first(),
    focus: false,
  },
  {
    id: 'sessions-panel',
    arrange: openSessions,
    surface: (p) => p.getByTestId('letibot-sessions-panel'),
  },
];

async function letibotKey(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedSessions() {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  const seeded = await mock.post('/_mock/head/sessions', { data: { sessions: SESSIONS } });
  expect(seeded.ok(), `seed sessions: ${seeded.status()}`).toBeTruthy();
  await mock.dispose();
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
  const { api, userId } = await apiAs('kid');
  const s: Session = { who: 'kid', context: ctx, page, api, userId, errors: [] };
  await letibotKey(api);
  await seedSessions();
  /* The ask pauses the run: its answer is the card, so the chat is opened, not waited on. */
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'e2e-ask leftovers card');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  askChat = page.url().match(/\/c\/([^/?#]+)/)?.[1] ?? '';
  await expect(dock(page)).toBeVisible({ timeout: 60_000 });
  thinkChat = await startChat(s, 'e2e-think-md please', { until: 'Reasoned answer' });
  scadChat = await startChat(s, 'e2e-scad two shapes', { until: 'ring' });
  await close(s);
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const { ctx, page } = await loggedIn(browser, width, height, theme, row.lang);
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
          } finally {
            await ctx.close();
          }
        });
      }
    }
  });
}

test.describe('leftover fixes', () => {
  test('B1: one question is its question, an answer box and Reply', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openAsk(page);
      const card = dock(page);
      await expect(card.getByTestId('card-title')).toHaveText(QUESTION);
      await expect(card.getByText('Database', { exact: true })).toHaveCount(0);
      await expect(card.getByTestId('card-body')).toHaveCount(0);
      await expect(card.getByTestId('card-count')).toHaveCount(0);
      await expect(card.getByTestId('card-prev')).toHaveCount(0);
      await expect(card.getByTestId('card-question-next')).toHaveCount(0);
      await expect(card.getByTestId('card-question-position')).toHaveCount(0);
      await expect(card.getByTestId('card-reply-input')).toHaveAttribute(
        'placeholder',
        'Type your answer…',
      );
      await expect(card.getByTestId('card-reply-send')).toHaveText('Reply');
    } finally {
      await ctx.close();
    }
  });

  test('B1: the card speaks Russian in ru', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light', 'ru');
    try {
      await openAsk(page);
      const card = dock(page);
      await expect(card.getByTestId('card-reply-input')).toHaveAttribute(
        'placeholder',
        'Введите ответ…',
      );
      await expect(card.getByTestId('card-reply-send')).toHaveText('Ответить');
      await expect(card.getByTestId('card-collapse')).toHaveAttribute(
        'aria-label',
        'Свернуть карточки',
      );
      const words = (await card.innerText()).replace(QUESTION, '');
      expect(words, 'no English left on the card').not.toMatch(/Reply|Skip|card|Type your/);
    } finally {
      await ctx.close();
    }
  });

  test('B2: a message with too little in it is named by its own words', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    const { api } = await apiAs('kid');
    try {
      await page.goto('/c/new');
      await send(page, 'asdf qwer');
      await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
      const id = page.url().match(/\/c\/([^/?#]+)/)?.[1] ?? '';
      await expect
        .poll(
          async () => {
            const res = await api.get(`/api/convos/${id}`);
            return res.ok() ? ((await res.json()).title as string) : '';
          },
          { timeout: 60_000, message: 'the chat is titled' },
        )
        .toBe('Asdf qwer');
    } finally {
      await ctx.close();
    }
  });

  test('B3: send on release is off by default on a touch screen', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      const value = await page.evaluate(() => localStorage.getItem('sendOnRelease'));
      expect(value === null || value === 'null', `stored ${value}`).toBeTruthy();
      await page.goto('/c/new#settings/speech');
      const toggle = page.getByTestId('SendOnRelease');
      if (await toggle.isVisible().catch(() => false)) {
        await expect(toggle).toHaveAttribute('aria-checked', 'false');
      }
    } finally {
      await ctx.close();
    }
  });

  test('B4: an expanded thought is markdown, its row a plain sentence', async ({
    browser,
  }, testInfo) => {
    const { ctx, page } = await loggedIn(browser, 1920, 1080, 'light');
    try {
      await openThought(page);
      const thought = page.getByTestId('thought-markdown').first();
      await expect(thought.locator('h2', { hasText: 'Plan' })).toBeVisible();
      await expect(thought.locator('strong', { hasText: 'a short answer' })).toBeVisible();
      await expect(thought.locator('li').first()).toBeVisible();
      await expect(thought.locator('a[href="https://example.test/doc"]')).toBeVisible();
      expect(await thought.innerText()).not.toMatch(/\*\*|^##/m);
      await shoot(page, 'thought-live', 'expanded-1920', testInfo);
    } finally {
      await ctx.close();
    }
  });

  test('B4: the live line drops markdown and spans the column', async ({ browser }, testInfo) => {
    const { ctx, page } = await loggedIn(browser, 1920, 1080, 'light');
    try {
      await page.goto('/c/new');
      await send(page, 'e2e-think-md-slow now');
      /* A run that is only thinking so far folds into one live line under the reply's name. */
      const card = page.getByTestId('activity-phase-card').first();
      await expect(card).toBeVisible({ timeout: 30_000 });
      const line = card.getByRole('button').first();
      const seen: string[] = [];
      for (let n = 0; n < 6; n++) {
        await page.waitForTimeout(1_500);
        seen.push((await line.innerText().catch(() => '')).trim());
      }
      await shoot(page, 'thought-live', 'streaming-1920', testInfo);
      expect(seen.filter(Boolean).length, `live lines: ${seen.join(' | ')}`).toBeGreaterThan(0);
      for (const text of seen) {
        expect(text, 'no markdown in the live line').not.toMatch(/\*\*|`|\]\(|^#|^- /m);
      }
      const column = await page.getByTestId('text-input').boundingBox();
      const box = await card.boundingBox();
      expect(column && box, 'line and column measured').toBeTruthy();
      expect(box!.width, 'the live line spans the column').toBeGreaterThan(column!.width * 0.8);
    } finally {
      await ctx.close();
    }
  });

  test('B5: an image dragged in the page is ignored over the chat, attached on the composer', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await page.goto(`/c/${scadChat}`);
      await expect(page.getByTestId('text-input')).toBeVisible();
      const drag = async (target: Locator) => {
        const box = (await target.boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.evaluate(
          ({ px, py }) => {
            const dt = new DataTransfer();
            /* What a browser hands over for an image dragged out of the page: a file slot with
               no bytes, and the image's markup and address. */
            dt.items.add(new File([], 'image.png', { type: 'image/png' }));
            dt.setData('text/html', '<img src="/assets/letichat-16.png">');
            dt.setData('text/uri-list', `${location.origin}/assets/letichat-16.png`);
            const el = document.elementFromPoint(px, py) ?? document.body;
            for (const type of ['dragenter', 'dragover', 'drop']) {
              el.dispatchEvent(
                new DragEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  clientX: px,
                  clientY: py,
                  dataTransfer: dt,
                }),
              );
            }
          },
          { px: x, py: y },
        );
      };
      await drag(page.getByTestId('message-body').first());
      await page.waitForTimeout(1_500);
      await expect(page.getByText(/Empty files are not allowed/)).toHaveCount(0);
      await expect(page.locator('[data-testid="composer-tray"] img')).toHaveCount(0);

      await drag(page.getByTestId('composer-surface'));
      await expect(page.getByText(/Empty files are not allowed/)).toHaveCount(0);
      await expect(page.locator('[data-testid="composer-tray"] img')).toHaveCount(1, {
        timeout: 15_000,
      });
    } finally {
      await ctx.close();
    }
  });

  test('B6: scad and openscad fences are highlighted', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openScad(page);
      for (const lang of ['scad', 'openscad']) {
        const code = page.locator(`code.language-${lang}`).first();
        await expect(code).toHaveClass(/hljs/);
        expect(await code.locator('[class^="hljs-"]').count(), lang).toBeGreaterThan(2);
      }
    } finally {
      await ctx.close();
    }
  });

  test('US-40 US-41 US-42 US-63: sessions read their folder, state and box, and filter', async ({
    browser,
  }) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      await openSessions(page);
      const panel = page.getByTestId('letibot-sessions-panel');
      const headings = await panel.getByRole('heading', { level: 3 }).allInnerTexts();
      expect(headings).toEqual([...headings].sort((a, b) => a.localeCompare(b)));
      expect(headings.join(' ')).not.toMatch(/this machine/i);
      const untitled = panel.locator('[data-session-id="s-left-0"]');
      await expect(untitled).toContainText('garden');
      await expect(untitled).not.toContainText('untitled@staging');
      const asleep = panel.locator('[data-session-id="s-left-2"]');
      await expect(asleep.getByTestId('letibot-session-detail')).toContainText('Asleep');
      await expect(asleep.getByTestId('letibot-session-wake')).toBeVisible();
      const live = panel.locator('[data-session-id="s-left-4"]');
      await expect(live.getByTestId('letibot-session-wake')).toHaveCount(0);
      await expect(live.getByTestId('letibot-session-cards')).toHaveAttribute(
        'aria-label',
        '2 cards waiting',
      );
      await panel.getByTestId('letibot-sessions-filter').fill('folder7');
      await expect(panel.getByTestId('letibot-session-row')).toHaveCount(1);
    } finally {
      await ctx.close();
    }
  });
});
