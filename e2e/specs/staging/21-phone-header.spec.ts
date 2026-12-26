import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { close, conversationId, expectAlive, open, openChat, send, waitForAnswer } from './helpers';

const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** A session of its own per role: the open-card summary counts per session model. */
const SESSION = 'artifacts@staging';
const WAITING_SESSION = 'notes@staging';
const SHOTS = process.env.E2E_SHOTS_DIR ?? '';

type Viewport = { name: string; width: number; height: number };
/** A phone, and the desktop the suite runs at: the drawer breakpoint between them is 768px. */
const PHONE: Viewport = { name: 'phone', width: 390, height: 844 };
const DESKTOP: Viewport = { name: 'desktop', width: 1440, height: 900 };
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

type Box = { x: number; y: number; width: number; height: number };

const intersects = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The chat header: the one 3.25rem bar that holds the model selector. */
const headerOf = (page: Page): Locator =>
  page
    .getByTestId('model-selector-button')
    .locator('xpath=ancestor::*[contains(@class,"h-[3.25rem]")][1]');

/** Every header control, at whichever widths show it. */
const HEADER_CONTROLS = [
  'model-selector-button',
  'header-conversation-title',
  'header-open-sidebar-button',
  'header-new-chat-button',
  'header-overflow-menu',
  'header-background-tasks-button',
];

async function boxOf(locator: Locator): Promise<Box | null> {
  return (await locator.isVisible()) ? locator.boundingBox() : null;
}

async function shot(page: Page, testInfo: TestInfo, name: string, box: Box | null) {
  const clip = box
    ? { x: Math.max(0, box.x), y: Math.max(0, box.y), width: box.width, height: box.height }
    : undefined;
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), clip });
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.copyFileSync(testInfo.outputPath(`${name}.png`), path.join(SHOTS, `${name}.png`));
  }
}

/** A card in head-api's `/cards` shape, as the mock's control route takes it. */
const card = (req_id: string, title: string, body: string, choices: string[]) => ({
  req_id,
  title,
  body,
  choices,
  free_reply: true,
});

const threeCards = (model: string) => ({
  [model]: [
    card('req-1', 'The session asks a question', 'Which database?', ['postgres', 'sqlite']),
    card('req-2', 'Second question from the session', 'Which port?', ['5432', '6432']),
    card('req-3', 'Third question from the session', 'Which host?', ['localhost']),
  ],
});

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** A letibot chat on `model`, renamed so the badge and island show a readable title. */
async function letibotChat(
  session: Awaited<ReturnType<typeof open>>,
  model: string,
  title: string,
  opener: string,
): Promise<string> {
  await session.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(model)}`);
  await expect(session.page.getByTestId('text-input')).toBeVisible();
  await send(session.page, opener);
  await session.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(session.page);
  await waitForAnswer(session, id, 'One question before I go on');
  const renamed = await session.api.post('/api/convos/update', {
    data: { arg: { conversationId: id, title } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()}`).toBeTruthy();
  return id;
}

/** The theme is a localStorage key read before the first paint, so it is set for the next load. */
async function inTheme(session: Awaited<ReturnType<typeof open>>, theme: Theme) {
  await session.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
  await session.page.reload();
  await expect(session.page.getByTestId('text-input')).toBeVisible();
  await expect(session.page.locator('html')).toHaveClass(
    theme === 'dark' ? /\bdark\b/ : /\blight\b/,
  );
}

/**
 * With cards waiting in another letibot chat: the header names this chat's model, and the island
 * covers no header control. At every width the island sits under the header bar; from md its pill
 * is centred, as wide as its text.
 */
async function expectHeaderAndIsland(
  session: Awaited<ReturnType<typeof open>>,
  currentId: string,
  viewport: Viewport,
  theme: Theme,
  testInfo: TestInfo,
) {
  const { page } = session;
  const size = `${viewport.name}-${theme}-${viewport.width}x${viewport.height}`;
  await openChat(session, currentId);
  const island = page.getByTestId('card-island');
  await expect(island).toContainText('3 cards in notes');

  // The header's label is the conversation's model as the server stores it, whole.
  const row = await (await session.api.get(`/api/convos/${currentId}`)).json();
  expect(row.model).toBe(SESSION);
  const label = page.getByTestId('model-selector-button');
  /* A phone header names the session by its title; the box is in the tooltip and the menu. */
  const named = viewport.width < 768 ? row.model.split('@')[0] : row.model;
  await expect(label).toContainText(named);
  await expect(label).not.toContainText('Select a model');
  const text = label.locator('span.truncate');
  /* Whole where it fits; cut with an ellipsis where the header's other controls leave no room. */
  const fit = await text.evaluate((el) => ({
    overflow: el.scrollWidth > el.clientWidth,
    ellipsis: getComputedStyle(el).textOverflow === 'ellipsis',
  }));
  expect(fit.overflow ? fit.ellipsis : true, 'the label is whole or cut with an ellipsis').toBe(
    true,
  );

  const header = await headerOf(page).boundingBox();
  const bar = await island.boundingBox();
  const pill = await island.locator('xpath=./*[1]').boundingBox();
  expect(header && bar && pill, 'header, island and pill are laid out').toBeTruthy();
  for (const testId of HEADER_CONTROLS) {
    const control = await boxOf(page.getByTestId(testId));
    if (control) {
      expect(intersects(bar!, control), `${testId} under the island`).toBe(false);
    }
  }
  // Under the header bar at every width; on a phone the width less its margins, one line.
  expect(bar!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  if (viewport.name === 'phone') {
    expect(bar!.width).toBeGreaterThanOrEqual(viewport.width - 2);
    expect(pill!.width).toBeLessThanOrEqual(viewport.width - 2);
    // One line: a 40px target and the pill's padding; a second line would be taller still.
    expect(pill!.height).toBeLessThan(64);
  } else {
    // From md the pill is centred on the chat pane, beside an open sidebar, as wide as its text.
    const pane = (await page.getByTestId('app-pane').boundingBox())!;
    expect(Math.abs(pill!.x + pill!.width / 2 - (pane.x + pane.width / 2))).toBeLessThan(2);
  }

  const top = Math.min(header!.y, bar!.y, pill!.y);
  const frame = { x: 0, y: top, width: viewport.width, height: header!.height + pill!.height + 8 };
  await shot(page, testInfo, `phone-header-model-${size}`, frame);
  await shot(page, testInfo, `phone-header-island-${size}`, null);
}

for (const viewport of [PHONE, DESKTOP]) {
  test(`at ${viewport.width}x${viewport.height} the header names the model and the island covers nothing`, async ({
    browser,
  }, testInfo) => {
    const session = await open(browser, 'alex', {
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: viewport.name === 'phone',
      hasTouch: viewport.name === 'phone',
    });
    const mock = await pwRequest.newContext({ baseURL: MOCK });
    await mock.post('/_mock/head/reset');
    await letibotKey(session);

    const waitingId = await letibotChat(session, WAITING_SESSION, 'notes', 'phone header notes');
    const currentId = await letibotChat(session, SESSION, 'artifacts', 'phone header artifacts');
    expect(waitingId).not.toBe(currentId);
    // Each opener's reply raised a card on its own seat, and head-api lists a seat's cards against
    // every chat on it: the current seat is emptied, or earlier specs' chats on it raise the island.
    await mock.post('/_mock/head/cards', {
      data: { ...threeCards(WAITING_SESSION), [SESSION]: [] },
    });

    for (const theme of THEMES) {
      await inTheme(session, theme);
      await expectHeaderAndIsland(session, currentId, viewport, theme, testInfo);
    }
    await expectAlive(session);
    await mock.dispose();
    await close(session);
  });
}
