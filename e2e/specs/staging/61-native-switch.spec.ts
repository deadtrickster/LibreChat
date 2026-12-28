import { expect, test } from '@playwright/test';
import type { APIRequestContext, Browser, Page, TestInfo } from '@playwright/test';
import type { Session } from './helpers';
import {
  apiAs,
  atLoud,
  close,
  expectAlive,
  open,
  openChat,
  PASSWORD,
  sharedChat,
  startChat,
  typeText,
  USERS,
} from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * A model switch in a chat is one event row: never a prompt, never in the model's context, and
 * the composer stays idle after it. A prompt re-runs in place from its own Resend action, and one
 * tap on send is one prompt.
 */
const SWITCH_LINE = 'Kid switched the model: Mock Assistant → Mock Helper';

type Row = {
  messageId: string;
  parentMessageId?: string | null;
  isCreatedByUser?: boolean;
  text?: string;
  content?: unknown;
  metadata?: { collabSystem?: unknown; humanOnly?: boolean };
};

const selector = (page: Page) => page.getByRole('button', { name: 'Select a model' }).first();
const eventRows = (page: Page) =>
  page.locator('[data-system-turn="true"]').filter({ hasText: 'switched the model' });

async function rows(api: APIRequestContext, id: string): Promise<Row[]> {
  const res = await api.get(`/api/messages/${id}`);
  expect(res.ok(), `messages: ${res.status()}`).toBeTruthy();
  return (await res.json()) as Row[];
}

async function switchTo(s: Session, model: RegExp) {
  await selector(s.page).click();
  await s.page
    .getByRole('dialog', { name: 'Select a model' })
    .getByRole('option', { name: model })
    .click();
}

/** The prompt's own toolbar: hovered first, since a desktop toolbar shows on hover. */
async function resend(page: Page, text: string) {
  const row = page
    .locator('.message-render')
    .filter({ has: page.locator('.user-turn') })
    .filter({ hasText: text })
    .last();
  await row.hover();
  await row.getByTestId('resend-prompt-button').click();
}

async function expectIdleComposer(page: Page) {
  await expect(page.getByTestId('stop-generation-button')).toBeHidden();
  await typeText(page, 'still here');
  await expect(page.getByTestId('send-button')).toBeEnabled();
  await typeText(page, '');
}

/** A shared chat where Kid switched the model and posted to people, the state of the report. */
async function switchedChat(alex: Session, kid: Session, opener: string): Promise<string> {
  // Kid's switch is a `system` row on Alex's page, drawn at loud.
  await atLoud(alex);
  const id = await sharedChat(alex, kid, opener);
  await openChat(kid, id, true);
  await openChat(alex, id, true);
  await expect(selector(kid.page)).toContainText('Mock Assistant');
  await switchTo(kid, /Mock Helper/);
  await expect(eventRows(alex.page)).toHaveCount(1, { timeout: 20_000 });
  return id;
}

test('a switch is one event row, never a prompt, and leaves the composer idle', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const kid = await open(browser, 'kid');
  const id = await switchedChat(alex, kid, 'switch row e2e');

  await expect(eventRows(alex.page)).toContainText(SWITCH_LINE);
  await expect(eventRows(kid.page)).toHaveCount(1);
  // No bubble and no toolbar carries the line: the row is the only place it is drawn.
  await expect(alex.page.getByText('switched the model', { exact: false })).toHaveCount(1);
  await expect(eventRows(alex.page).getByRole('button')).toHaveCount(0);

  const saved = await rows(alex.api, id);
  const lines = saved.filter((m) => (m.text ?? '').includes('switched the model'));
  expect(lines).toHaveLength(1);
  expect(lines[0].metadata?.collabSystem).toBeTruthy();
  expect(saved.filter((m) => m.isCreatedByUser && m.metadata?.collabSystem == null)).toHaveLength(
    1,
  );

  await alex.page.reload();
  await expect(eventRows(alex.page)).toHaveCount(1);
  await expectIdleComposer(alex.page);
  await expectIdleComposer(kid.page);
  await expectAlive(alex);
  await expectAlive(kid);
  await close(alex, kid);
});

test('a double tap on send is one prompt, and Resend asks the model without a copy', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const kid = await open(browser, 'kid');
  const id = await switchedChat(alex, kid, 'double tap e2e');
  const prompt = 'banana restaurant e2e';

  await typeText(kid.page, prompt);
  await kid.page.keyboard.press('Escape');
  await kid.page.getByTestId('send-button').dblclick();
  await kid.page.waitForTimeout(3_000);
  const posted = (await rows(kid.api, id)).filter((m) => m.text === prompt);
  expect(posted, 'one row for one tap').toHaveLength(1);
  // Not addressed to the bot in a two-person chat: a post people saw, no turn.
  expect(posted[0].metadata?.humanOnly).toBe(true);

  await resend(kid.page, prompt);
  await expect
    .poll(
      async () =>
        (await rows(kid.api, id)).some(
          (m) =>
            !m.isCreatedByUser &&
            m.parentMessageId === posted[0].messageId &&
            JSON.stringify([m.text ?? '', m.content ?? '']).includes('Mock reply'),
        ),
      { timeout: 60_000, message: 'an answer under the resent prompt' },
    )
    .toBe(true);
  expect((await rows(kid.api, id)).filter((m) => m.text === prompt)).toHaveLength(1);
  await expectAlive(kid);
  await close(alex, kid);
});

test('Resend re-runs a prompt of a one-person chat in place', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const prompt = 'resend native e2e';
  const id = await startChat(alex, prompt);
  const answers = async () => (await rows(alex.api, id)).filter((m) => !m.isCreatedByUser).length;
  expect(await answers()).toBe(1);

  await resend(alex.page, prompt);
  await expect.poll(answers, { timeout: 60_000 }).toBe(2);
  expect((await rows(alex.api, id)).filter((m) => m.text === prompt)).toHaveLength(1);
  await expectAlive(alex);
  await close(alex);
});

/* The reflow rows: a chat with two switch rows and a prompt with its toolbar, at every width. */
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [884, 1104],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;

let reflowChat: string | null = null;

async function openAt(
  browser: Browser,
  viewport: { width: number; height: number },
  theme: (typeof THEMES)[number],
) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ nav, chosen }) => {
      try {
        localStorage.setItem('navVisible', nav);
        localStorage.setItem('color-theme', chosen);
      } catch {
        /* a sandboxed frame */
      }
    },
    { nav: String(viewport.width >= 768), chosen: theme },
  );
  // Kid's switch is a `system` row on Alex's page, drawn at loud.
  await context.addInitScript(() => localStorage.setItem('verbosity', JSON.stringify('loud')));
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  const { api } = await apiAs('alex');
  return { context, page, api };
}

test.describe('switch rows reflow', () => {
  test.beforeAll(async ({ browser }) => {
    const alex = await open(browser, 'alex');
    const kid = await open(browser, 'kid');
    const id = await switchedChat(alex, kid, 'Сделай банановый ресторан, где дают разные блюда.');
    await typeText(kid.page, 'Сделай банановый ресторан, где дают разные банановые блюда.');
    await kid.page.keyboard.press('Escape');
    await kid.page.getByTestId('send-button').click();
    await expect(
      kid.page.locator('.message-render').filter({ hasText: 'банановые блюда' }),
    ).toHaveCount(1);
    await switchTo(alex, /Mock Assistant/);
    await expect(eventRows(alex.page)).toHaveCount(2, { timeout: 20_000 });
    reflowChat = id;
    await close(alex, kid);
  });

  for (const [width, height] of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`switch-rows ${width}x${height} ${theme}`, async ({ browser }, testInfo: TestInfo) => {
        const s = await openAt(browser, { width, height }, theme);
        try {
          await s.page.goto(`/c/${reflowChat}`);
          await expect(eventRows(s.page)).toHaveCount(2, { timeout: 30_000 });
          const prompt = s.page
            .locator('.message-render')
            .filter({ hasText: 'банановые блюда' })
            .last();
          await prompt.scrollIntoViewIfNeeded();
          await prompt.hover().catch(() => undefined);
          await shoot(s.page, 'switch-rows', 'switch-rows', testInfo);
          const header = s.page.locator('[data-chat-pane-portal="0"] > div').first();
          await checkReflow(s.page, {
            feature: 'switch-rows',
            surface: prompt,
            layers: [header, s.page.getByTestId('composer-surface').first()],
          });
          /* On a phone the model chip keeps its first word; the title gives way first. */
          if (width <= 390) {
            const chip = await s.page.getByTestId('header-model-selector').boundingBox();
            expect(chip?.width ?? 0, 'model chip readable').toBeGreaterThanOrEqual(100);
          }
          /* The message rail sits beside the column, never over a bubble. */
          const nav = s.page.getByRole('navigation', { name: /message/i });
          if (await nav.isVisible().catch(() => false)) {
            const navBox = await nav.boundingBox();
            const bubble = await prompt.locator('[data-testid="message-body"]').boundingBox();
            if (navBox && bubble) {
              const overlapsY =
                navBox.y < bubble.y + bubble.height && bubble.y < navBox.y + navBox.height;
              if (overlapsY) {
                expect(bubble.x + bubble.width, 'bubble clear of the rail').toBeLessThanOrEqual(
                  navBox.x + 1,
                );
              }
            }
          }
        } finally {
          await s.api.dispose();
          await s.context.close();
        }
      });
    }
  }
});
