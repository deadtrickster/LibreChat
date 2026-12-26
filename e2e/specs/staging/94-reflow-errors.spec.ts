import { expect, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, PASSWORD, USERS } from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';
import { failOn } from './flaky';

/**
 * The reflow gate for failed and slow replies: a kid's error card with its buttons, an
 * administrator's card with the provider's words, the context-overflow card, a stopped reply, and
 * the live stall line. Every viewport and the open foldable, both themes.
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

/** The chats each row opens, made once at desktop size. */
const chats: Record<string, string> = {};

async function openAt(
  browser: Browser,
  who: Who,
  viewport: { width: number; height: number },
  theme: Theme,
): Promise<Session> {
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
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs(who);
  return { who, context, page, api, userId, errors };
}

/** The reply's error card: the transcript's alert box, with its words and its buttons. */
const card = (page: Page) => page.locator('[data-testid="message-body"] [role="alert"]').last();

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  const desk = { width: 1440, height: 900 };
  const kid = await openAt(browser, 'kid', desk, 'light');
  try {
    chats.kid504 = await failOn(kid, 'flaky-504', 'Tell me a joke about dinosaurs');
    await expect(card(kid.page)).toContainText('having trouble', { timeout: 30_000 });
    chats.kidContext = await failOn(kid, 'flaky-context', 'A very long chat');
    await expect(card(kid.page)).toContainText('too long', { timeout: 30_000 });
  } finally {
    await close(kid);
  }
  const alex = await openAt(browser, 'alex', desk, 'light');
  try {
    chats.alexHtml = await failOn(alex, 'flaky-502-html', 'Plan a picnic for Saturday');
    await expect(card(alex.page)).toContainText('502 Bad Gateway', { timeout: 30_000 });
    chats.alexStopped = await failOn(alex, 'flaky-stall', 'Write a thank-you note');
    await expect(alex.page.locator('[data-testid="message-body"]').last()).toContainText(
      'Saturday picnic',
      { timeout: 30_000 },
    );
    await alex.page.getByTestId('stop-generation-button').click();
    await expect(alex.page.getByTestId('stopped-notice')).toBeVisible({ timeout: 30_000 });
  } finally {
    await close(alex);
  }
});

type Row = {
  id: string;
  who: Who;
  arrange: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
};

const opened = (key: string) => async (page: Page) => {
  await page.goto(`/c/${chats[key]}`);
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
};

const ROWS: Row[] = [
  { id: 'error-card-kid', who: 'kid', arrange: opened('kid504'), surface: card },
  { id: 'error-card-context', who: 'kid', arrange: opened('kidContext'), surface: card },
  { id: 'error-card-details', who: 'alex', arrange: opened('alexHtml'), surface: card },
  {
    id: 'stopped-reply',
    who: 'alex',
    arrange: opened('alexStopped'),
    surface: (p) => p.getByTestId('stopped-notice'),
  },
  {
    id: 'stream-hint-stalled',
    who: 'alex',
    arrange: async (page) => {
      await failOn(
        { page } as Session,
        'flaky-stall',
        'Write a long thank-you note to the neighbours',
      );
      await expect(page.locator('[data-testid="message-body"]').last()).toContainText(
        'Saturday picnic',
        { timeout: 30_000 },
      );
      await expect(page.getByTestId('stream-hint')).toHaveAttribute('data-state', 'stalled', {
        timeout: 45_000,
      });
    },
    surface: (p) => p.getByTestId('stream-hint'),
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          test.setTimeout(120_000);
          const s = await openAt(browser, row.who, { width, height }, theme);
          try {
            await row.arrange(s.page);
            const surface = row.surface(s.page);
            await expect(surface.first()).toBeVisible({ timeout: 20_000 });
            await surface.first().scrollIntoViewIfNeeded();
            await shoot(s.page, row.id, row.id, testInfo);
            await checkReflow(s.page, { feature: row.id, surface });
            expect(s.errors).toEqual([]);
          } finally {
            if (row.id === 'stream-hint-stalled') {
              await s.page
                .getByTestId('stream-hint')
                .getByRole('button', { name: 'Stop' })
                .click()
                .catch(() => undefined);
            }
            await close(s);
          }
        });
      }
    }
  });
}
