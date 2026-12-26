import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import {
  PASSWORD,
  USERS,
  apiAs,
  conversationId,
  landingSettled,
  openChat,
  send,
  unfoldDock,
  waitForAnswer,
} from './helpers';
import type { Who } from './helpers';
import { checkReflow } from './reflow';

/**
 * letichat looks: the role default (staging maps role KID to Bananas, USER to the stock look),
 * a pick in Settings > General that follows the account to a new device, and look shots of the
 * main screens in every kid look, both modes, at every reflow viewport. Shots go to
 * E2E_SHOTS_DIR/themes/<look>/.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SEAT = 'artifacts@staging';
const LOOKS = ['bananas', 'dinos', 'race-cars'];
const MODES = ['light', 'dark'] as const;
type Mode = (typeof MODES)[number];
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1440, 900],
  [1920, 1080],
];
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? '/tmp', 'themes-chat.json');
const SHOTS = process.env.E2E_SHOTS_DIR ? path.join(process.env.E2E_SHOTS_DIR, 'themes') : '';

const CARD = {
  req_id: 'req-theme',
  title: 'The session asks a question',
  body: 'Which database should the e2e migration target?',
  choices: ['postgres', 'sqlite'],
};

async function seedCard(mock: APIRequestContext) {
  expect((await mock.post('/_mock/head/reset')).ok()).toBeTruthy();
  expect((await mock.post('/_mock/head/models', { data: { models: [SEAT] } })).ok()).toBeTruthy();
  expect((await mock.post('/_mock/head/cards', { data: { [SEAT]: [CARD] } })).ok()).toBeTruthy();
}

async function signIn(browser: Browser, who: Who, width: number, height: number, mode: Mode) {
  const context = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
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
    { nav: String(width >= 768), chosen: mode },
  );
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs(who);
  return { who, context, page, api, userId, errors: [] as string[] };
}

type Signed = Awaited<ReturnType<typeof signIn>>;

const dataTheme = (page: Page) =>
  page.evaluate(() => document.documentElement.getAttribute('data-theme') ?? '');

async function setLook(api: APIRequestContext, choice: string) {
  const res = await api.put('/api/letichat/themes', { data: { choice } });
  expect(res.ok(), `set look ${choice}: ${res.status()}`).toBeTruthy();
}

async function shot(page: Page, look: string, name: string) {
  if (!SHOTS) {
    return;
  }
  const dir = path.join(SHOTS, look);
  fs.mkdirSync(dir, { recursive: true });
  await landingSettled(page);
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

/** No sideways scroll anywhere: the look changes radii and fonts, never the page's width. */
async function noSidewaysScroll(page: Page, what: string) {
  const over = await page.evaluate(() => {
    const se = document.scrollingElement ?? document.documentElement;
    return se.scrollWidth - window.innerWidth;
  });
  expect(over, `${what} scrolls sideways`).toBeLessThanOrEqual(1);
}

/** The contrast of an element's ink on the first opaque fill behind it. */
async function inkContrast(page: Page, selector: string): Promise<number> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const parse = (value: string) => {
        const m = value.match(/rgba?\(([^)]+)\)/);
        if (!m) {
          return null;
        }
        const parts = m[1]
          .split(/[\s,/]+/)
          .filter(Boolean)
          .map(Number);
        return { rgb: parts.slice(0, 3), alpha: parts.length > 3 ? parts[3] : 1 };
      };
      const lum = ([r, g, b]: number[]) => {
        const c = [r, g, b].map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      };
      const ink = parse(getComputedStyle(el).color)!;
      let node: Element | null = el;
      let fill = null;
      while (node) {
        const bg = parse(getComputedStyle(node).backgroundColor);
        if (bg && bg.alpha >= 0.99) {
          fill = bg;
          break;
        }
        node = node.parentElement;
      }
      const [hi, lo] = [lum(ink.rgb), lum(fill ? fill.rgb : [255, 255, 255])].sort((a, b) => b - a);
      return (hi + 0.05) / (lo + 0.05);
    });
}

async function cardChat(browser: Browser): Promise<string> {
  if (fs.existsSync(CHAT_FILE)) {
    return (JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')) as { id: string }).id;
  }
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await seedCard(mock);
  const s = await signIn(browser, 'alex', 1280, 900, 'light');
  try {
    const key = await s.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
    await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEAT)}`);
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await send(s.page, 'card line e2e');
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(s.page);
    await waitForAnswer(s, id, 'One question before I go on');
    await s.api.post('/api/convos/update', {
      data: { arg: { conversationId: id, title: 'A look at the card' } },
    });
    fs.writeFileSync(CHAT_FILE, JSON.stringify({ id }));
    return id;
  } finally {
    await s.context.close();
    await s.api.dispose();
    await mock.dispose();
  }
}

async function close(s: Signed) {
  await setLook(s.api, 'auto').catch(() => undefined);
  await s.context.close();
  await s.api.dispose();
}

test.describe('role defaults and the picker', () => {
  test.describe.configure({ mode: 'serial' });

  test('an adult keeps the stock look, a KID account starts on Bananas', async ({ browser }) => {
    const alex = await signIn(browser, 'alex', 1440, 900, 'light');
    const pip = await signIn(browser, 'pip', 1440, 900, 'light');
    try {
      const mine = await (await alex.api.get('/api/letichat/themes')).json();
      expect(mine).toMatchObject({ choice: 'auto', roleDefault: null });
      expect(await dataTheme(alex.page)).not.toMatch(/^letichat-/);
      await expect(alex.page.getByTestId('letichat-backdrop')).toHaveCount(0);

      const kids = await (await pip.api.get('/api/letichat/themes')).json();
      expect(kids).toMatchObject({ choice: 'auto', roleDefault: 'bananas' });
      await expect.poll(() => dataTheme(pip.page)).toBe('letichat-bananas');
      await expect(pip.page.getByTestId('letichat-backdrop')).toHaveAttribute(
        'data-look',
        'bananas',
      );
      const composer = await pip.page
        .getByTestId('composer-surface')
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(composer).toBe('rgb(255, 250, 234)');
      expect(await inkContrast(pip.page, '[data-testid="text-input"]')).toBeGreaterThanOrEqual(4.5);
    } finally {
      await close(alex);
      await close(pip);
    }
  });

  test('a pick in Settings follows the account to another device', async ({ browser }) => {
    const first = await signIn(browser, 'alex', 1440, 900, 'light');
    try {
      await first.page.goto('/c/new?settings=general');
      const picker = first.page.getByTestId('letichat-look-picker');
      await picker.scrollIntoViewIfNeeded();
      await expect(first.page.getByTestId('letichat-look-auto')).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await first.page.getByTestId('letichat-look-dinos').click();
      await expect(first.page.getByTestId('letichat-look-dinos')).toHaveAttribute(
        'aria-checked',
        'true',
      );
      await expect.poll(() => dataTheme(first.page)).toBe('letichat-dinos');
      await checkReflow(first.page, { feature: 'themes-picker', surface: picker });

      const second = await signIn(browser, 'alex', 390, 844, 'dark');
      try {
        await expect.poll(() => dataTheme(second.page)).toBe('letichat-dinos');
        await expect(second.page.locator('html')).toHaveClass(/dark/);
      } finally {
        await second.context.close();
        await second.api.dispose();
      }

      await first.page.getByTestId('letichat-look-auto').click();
      await expect.poll(() => dataTheme(first.page)).not.toMatch(/^letichat-/);
      const stored = await (await first.api.get('/api/letichat/themes')).json();
      expect(stored.choice).toBe('auto');
    } finally {
      await close(first);
    }
  });

  test('a kid can leave the kid look for the stock one', async ({ browser }) => {
    const pip = await signIn(browser, 'pip', 390, 844, 'light');
    try {
      await expect.poll(() => dataTheme(pip.page)).toBe('letichat-bananas');
      await pip.page.goto('/c/new?settings=general');
      await pip.page.getByTestId('letichat-look-picker').scrollIntoViewIfNeeded();
      await expect(pip.page.getByTestId('letichat-look-auto')).toContainText('Bananas');
      await pip.page.getByTestId('letichat-look-default').click();
      await expect.poll(() => dataTheme(pip.page)).not.toMatch(/^letichat-/);
    } finally {
      await close(pip);
    }
  });

  test('the server refuses a look it does not have', async () => {
    const { api } = await apiAs('alex');
    try {
      const res = await api.put('/api/letichat/themes', { data: { choice: 'unicorns' } });
      expect(res.status()).toBe(400);
    } finally {
      await api.dispose();
    }
  });
});

test.describe('look shots', () => {
  let chat = '';
  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180_000);
    chat = await cardChat(browser);
  });

  for (const look of LOOKS) {
    for (const [width, height] of VIEWPORTS) {
      for (const mode of MODES) {
        const tag = `${width}x${height}-${mode}`;
        test(`${look} ${tag}`, async ({ browser }) => {
          test.setTimeout(150_000);
          const mock = await pwRequest.newContext({ baseURL: MOCK });
          await seedCard(mock);
          /* Picked before sign-in, so the first page after login is already the look. A reload
             right after login can race the app's own token refresh. */
          const before = await apiAs('alex');
          await setLook(before.api, look);
          await before.api.dispose();
          const s = await signIn(browser, 'alex', width, height, mode);
          try {
            await expect.poll(() => dataTheme(s.page)).toBe(`letichat-${look}`);
            const phone = width < 768;

            await s.page.goto('/c/new');
            await expect(s.page.getByTestId('text-input')).toBeVisible();
            const backdrop = s.page.getByTestId('letichat-backdrop');
            await (height > 480 ? expect(backdrop).toBeVisible() : expect(backdrop).toBeHidden());
            await noSidewaysScroll(s.page, 'welcome');
            await shot(s.page, look, `welcome-${tag}`);
            expect(await inkContrast(s.page, '[data-testid="text-input"]')).toBeGreaterThanOrEqual(
              4.5,
            );

            await openChat(s, chat, true);
            await unfoldDock(s.page);
            await noSidewaysScroll(s.page, 'chat');
            await shot(s.page, look, `chat-card-${tag}`);
            for (const selector of [
              '[data-testid="card-dock"] >> text=Which database',
              '[data-testid="chat-header"] >> text=A look at the card',
            ]) {
              expect(await inkContrast(s.page, selector), selector).toBeGreaterThanOrEqual(4.5);
            }

            if (phone) {
              await s.page.getByTestId('header-open-sidebar-button').click();
              await expect(s.page.locator('#chat-history-nav')).toBeVisible();
            }
            await noSidewaysScroll(s.page, 'sidebar');
            await shot(s.page, look, `sidebar-${tag}`);

            await s.page.goto('/c/new?settings=general');
            const picker = s.page.getByTestId('letichat-look-picker');
            await picker.scrollIntoViewIfNeeded();
            await expect(s.page.getByTestId(`letichat-look-${look}`)).toHaveAttribute(
              'aria-checked',
              'true',
            );
            await shot(s.page, look, `settings-${tag}`);
            await checkReflow(s.page, { feature: `themes-picker-${look}`, surface: picker });
          } finally {
            await close(s);
            await mock.dispose();
          }
        });
      }
    }
  }
});
