import { expect, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, PASSWORD, USERS } from './helpers';
import type { Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The reflow gate for the personal assistant: the pinned chat's dock (chips, the kid notice), a
 * reminder that rang with its Snooze and Done buttons, a queued work card, the reminder list, and
 * the family settings for a guardian and for a kid, the quick voice sheet and the guardian's view
 * of a kid's topics. Every viewport, both themes. Needs a stack started with
 * STAGING_ASSISTANT_SCHEDULER=on, so the seeded reminder rings.
 */
const TZ = 'Europe/Berlin';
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
/* The voice sheet as the app's bottom sheet holds it: phone, phone landscape, Fold inner, tablet. */
const SHEET_VIEWPORTS: [number, number][] = [
  [360, 540],
  [720, 380],
  [720, 760],
  [720, 840],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

const LONG =
  'Take the blue folder with the school forms and the signed permission slip to the office';

const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const chatLayers = (page: Page) => [header(page), composer(page)];

async function openSettings(page: Page) {
  /* On a phone the account menu lives in the closed drawer. */
  const drawer = page.getByTestId('header-open-sidebar-button');
  if (await drawer.isVisible()) {
    await drawer.click();
  }
  await page.getByTestId('nav-user').click();
  await page.getByTestId('nav-settings').click();
  await page.getByRole('tab', { name: /Account/ }).click();
}

type Row = {
  id: string;
  who: Who;
  /** Opens the Assistant chat first; false for a settings surface. */
  chat: boolean;
  /** A page of its own, opened instead of the chat. */
  path?: string;
  /** Also measured at the sizes the app's bottom sheet gives the page. */
  sheet?: boolean;
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  layers?: (page: Page) => Locator[];
  /** False for a surface with no control in it: the Tab key has no reason to stop. */
  focus?: boolean;
  allowScroll?: (page: Page) => Locator[];
};

/* The chip row scrolls sideways on a narrow screen instead of stacking over the transcript. */
const chipRow = (page: Page) => [page.getByTestId('assistant-chips')];

const ROWS: Row[] = [
  {
    id: 'assistant-dock',
    who: 'alex',
    chat: true,
    surface: (p) => p.getByTestId('assistant-dock'),
    allowScroll: chipRow,
    layers: chatLayers,
  },
  {
    id: 'assistant-ring',
    who: 'alex',
    chat: true,
    surface: (p) => p.getByTestId('assistant-reminder-card').filter({ hasText: LONG }).last(),
    layers: chatLayers,
  },
  {
    id: 'assistant-work',
    who: 'alex',
    chat: true,
    surface: (p) => p.getByTestId('assistant-work-card').last(),
    focus: false,
    layers: chatLayers,
  },
  {
    id: 'assistant-reminders',
    who: 'alex',
    chat: true,
    arrange: async (p) => {
      await p.getByTestId('assistant-reminders-open').click();
      await expect(p.getByTestId('assistant-reminders-dialog')).toBeVisible();
    },
    surface: (p) => p.getByTestId('assistant-reminders-dialog'),
  },
  {
    id: 'assistant-kid-dock',
    who: 'kid',
    chat: true,
    surface: (p) => p.getByTestId('assistant-dock'),
    allowScroll: chipRow,
    layers: chatLayers,
  },
  {
    id: 'assistant-family',
    who: 'alex',
    chat: false,
    arrange: openSettings,
    surface: (p) => p.getByTestId('assistant-family'),
  },
  {
    id: 'assistant-family-kid',
    who: 'kid',
    chat: false,
    arrange: openSettings,
    surface: (p) => p.getByTestId('assistant-family-kid'),
    focus: false,
  },
  {
    id: 'voice-sheet',
    who: 'alex',
    chat: false,
    path: '/voice',
    sheet: true,
    arrange: async (p) => {
      await sayInSheet(p, 'what is the capital of France');
      await sayInSheet(p, 'timer 3 min');
    },
    surface: (p) => p.getByTestId('voice-sheet'),
    allowScroll: (p) => [p.getByTestId('voice-turns')],
  },
  {
    id: 'voice-timer-locked',
    who: 'alex',
    chat: false,
    path: '/voice?intent=timer&locked=1',
    sheet: true,
    arrange: async (p) => {
      await sayInSheet(p, 'what do you remember about me');
      await expect(p.getByTestId('voice-unlock')).toBeVisible();
    },
    surface: (p) => p.getByTestId('voice-sheet'),
    allowScroll: (p) => [p.getByTestId('voice-turns')],
  },
  {
    id: 'voice-kid',
    who: 'kid',
    chat: false,
    path: '/voice',
    sheet: true,
    arrange: (p) => sayInSheet(p, 'timer 4 min'),
    surface: (p) => p.getByTestId('voice-sheet'),
    allowScroll: (p) => [p.getByTestId('voice-turns')],
  },
  {
    id: 'assistant-kid-topics',
    who: 'alex',
    chat: false,
    arrange: async (p) => {
      await openSettings(p);
      await p.locator('[data-testid^="assistant-kid-chat-open-"]').first().click();
      await expect(p.getByTestId('assistant-kid-chat-context').first()).toBeVisible();
    },
    surface: (p) => p.getByTestId('assistant-kid-chat'),
  },
];

/* Types into the voice sheet and waits for the answer, so the shot holds a whole turn. */
async function sayInSheet(page: Page, words: string) {
  const before = await page.getByTestId('voice-turn').count();
  await page.getByTestId('voice-text').fill(words);
  await page.getByTestId('voice-text').press('Enter');
  await expect(page.getByTestId('voice-turn')).toHaveCount(before + 1, { timeout: 15_000 });
  await expect(page.getByTestId('voice-answer').last()).not.toHaveText(/Thinking/, {
    timeout: 15_000,
  });
}

async function talk(api: APIRequestContext, text: string) {
  const res = await api.post('/api/assistant/talk', { data: { text, tz: TZ } });
  expect(res.ok(), `talk ${res.status()}`).toBeTruthy();
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const { api: alex, userId: alexId } = await apiAs('alex');
  const { api: kid, userId: kidId } = await apiAs('kid');
  const guard = await alex.put(`/api/assistant/family/${kidId}/guardianship`, {
    data: { guardians: [alexId], ageBand: 'child8' },
  });
  expect(guard.ok()).toBeTruthy();
  await alex.put(`/api/assistant/family/${kidId}/settings`, { data: { level: 'standard' } });
  await alex.put(`/api/assistant/family/${kidId}/assistant`, { data: { name: 'Robo' } });
  const listed = await (await alex.get('/api/assistant/reminders')).json();
  if (!listed.reminders.some((r: { text: string }) => r.text === LONG)) {
    await talk(alex, 'timer 30 min');
    await talk(alex, 'e2e-handoff compare three backup tools and write a short report');
    await talk(alex, 'what is the capital of France');
    const tomorrow = new Date(Date.now() + 26 * 3600_000).toISOString().slice(0, 16);
    await alex.post('/api/assistant/reminders', {
      data: { text: 'Dentist', at: tomorrow, tz: 'UTC' },
    });
    await alex.post('/api/assistant/reminders', {
      data: {
        text: 'Piano practice',
        rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
        dtstart: tomorrow,
        tz: TZ,
        forUserId: kidId,
      },
    });
    await alex.post('/api/assistant/reminders', { data: { text: LONG, inSeconds: 1 } });
    await kid.post('/api/assistant/reminders', { data: { text: 'Read a chapter', inMinutes: 45 } });
    await talk(kid, 'timer 10 min');
    await talk(kid, 'new topic');
    await talk(kid, 'what is a volcano');
  }
  await expect
    .poll(
      async () =>
        (await (await alex.get('/api/assistant/reminders')).json()).reminders.find(
          (r: { text: string }) => r.text === LONG,
        )?.state,
      { timeout: 30_000 },
    )
    .toBe('delivered');
  await Promise.all([alex.dispose(), kid.dispose()]);
});

async function openAt(
  browser: Browser,
  who: Who,
  viewport: { width: number; height: number },
  theme: Theme,
) {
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

const SHEET_ONLY = SHEET_VIEWPORTS.map(([w, h]) => `${w}x${h}`);
for (const [width, height] of [...VIEWPORTS, ...SHEET_VIEWPORTS]) {
  const sheetSize = SHEET_ONLY.includes(`${width}x${height}`);
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const row of ROWS.filter((r) => !sheetSize || r.sheet)) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const s = await openAt(browser, row.who, { width, height }, theme);
          try {
            if (row.chat) {
              const me = await (
                await s.api.get(`/api/assistant/me?tz=${encodeURIComponent(TZ)}`)
              ).json();
              await s.page.goto(`/c/${me.profile.conversationId}`);
              await expect(s.page.getByTestId('assistant-dock')).toBeVisible({ timeout: 20_000 });
            }
            if (row.path) {
              await s.page.goto(row.path);
              await expect(s.page.getByTestId('voice-context')).toBeVisible({ timeout: 20_000 });
            }
            if (row.arrange) {
              await row.arrange(s.page);
            }
            const surface = row.surface(s.page);
            await expect(surface.first()).toBeVisible({ timeout: 20_000 });
            await surface
              .first()
              .scrollIntoViewIfNeeded()
              .catch(() => surface.first().scrollIntoViewIfNeeded());
            await shoot(s.page, row.id, row.id, testInfo);
            await checkReflow(s.page, {
              feature: row.id,
              surface,
              layers: row.layers?.(s.page),
              focus: row.focus,
              allowScroll: row.allowScroll?.(s.page),
            });
            expect(s.errors).toEqual([]);
          } finally {
            await close(s);
          }
        });
      }
    }
  });
}
