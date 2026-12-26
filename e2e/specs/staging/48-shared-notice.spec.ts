import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  inlineNotices,
  makeBrokeSelectable,
  messageBodies,
  newChat,
  open,
  pinnedNotice,
  send,
  startChat,
} from './helpers';
import type { Session } from './helpers';

/**
 * The notice one component draws, measured on the two kinds of chat. A letibot reply that failed
 * and a remote session's `turn_failed` notice are read by the same eyes, so they are compared as the
 * browser resolves them, the box's attributes and its computed ink, rather than as JSX. A native
 * provider failure is the package's error card instead: the column's width, with the error icon.
 */

const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'notices@staging';

/**
 * What makes a notice a notice: the box's own attributes and its ink. Spacing is left out because
 * that belongs to whoever hosts the line, not to the notice.
 */
type Box = {
  tag: string;
  class: string[];
  role: string | null;
  live: string | null;
  level: string | null;
  placement: string | null;
  icon: string;
  radius: string;
  border: string;
  background: string;
  ink: string;
  size: string;
};

const box = (notice: Locator): Promise<Box> =>
  notice.evaluate((node) => {
    const el = node as HTMLElement;
    const style = getComputedStyle(el);
    const icon = el.querySelector('[data-testid="notice-icon"]');
    return {
      tag: el.tagName,
      class: el.className.split(/\s+/).filter((one) => !/^(m|my|mx|mt|mb)-/.test(one)),
      role: el.getAttribute('role'),
      live: el.getAttribute('aria-live'),
      level: el.getAttribute('data-level'),
      placement: el.getAttribute('data-placement'),
      icon: icon ? getComputedStyle(icon).color : 'none',
      radius: style.borderTopLeftRadius,
      border: style.borderTopColor,
      background: style.backgroundColor,
      ink: style.color,
      size: style.fontSize,
    };
  });

/** A letibot chat needs head-api's token stored for the user. */
async function letibotKey(session: Session) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

const letibotUrl = `/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`;

/** The shot the run keeps, and in E2E_SHOTS_DIR too when a staging run set it. */
async function shoot(page: Page, testInfo: TestInfo, name: string) {
  const file = `${name}.png`;
  await page.screenshot({ path: testInfo.outputPath(file) });
  const dir = process.env.E2E_SHOTS_DIR;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, file) });
  }
}

/** A native chat on an endpoint that cannot answer: the turn ends with the client's own error. */
async function failedNativeChat(s: Session): Promise<string> {
  await newChat(s.page);
  // A provider a previous failure greyed out is let back in, or the pick would be refused.
  await makeBrokeSelectable();
  await s.page.getByRole('button', { name: 'Select a model' }).first().click();
  await s.page.getByRole('dialog', { name: 'Select a model' }).waitFor();
  await s.page
    .getByRole('option', { name: /^Dead(\s*selected)?$/ })
    .last()
    .click();
  const model = s.page.getByRole('option', { name: /^dead-chat(\s*selected)?$/ }).last();
  await expect(model).toBeVisible({ timeout: 10_000 });
  await model.click();
  await send(s.page, 'summarise the notes');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await expect(
    messageBodies(s.page)
      .filter({ hasText: /Cannot reach Dead right now/ })
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  return id;
}

/** head-api's old deadline error: a letibot turn whose stored ending is an error row. */
const DEADLINE = "no turn end before the stream's deadline";

test('a letibot reply failure and a remote failed turn are the same box', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');

  const alex = await open(browser, 'alex');
  await letibotKey(alex);
  await alex.page.goto(letibotUrl);
  await expect(alex.page.getByTestId('text-input')).toBeVisible();
  await send(alex.page, 'e2e-old-deadline measure the header');
  await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const reply = inlineNotices(alex.page).filter({ hasText: DEADLINE }).last();
  await expect(reply).toBeVisible({ timeout: 60_000 });
  await expect(reply).toHaveAttribute('data-level', 'error');
  await shoot(alex.page, testInfo, 'shared-notice-letibot-row');

  const sam = await open(browser, 'sam');
  await letibotKey(sam);
  await startChat(sam, 'e2e-turn-failed: try the provider', {
    url: letibotUrl,
    until: 'The turn failed before any text came back',
  });
  const remote = inlineNotices(sam.page).last();
  await expect(remote).toHaveAttribute('data-level', 'error');
  await expect(remote).toHaveAttribute('data-kind', 'turn_failed');
  await expect(remote).toContainText('The turn failed: the provider refused the request');
  await shoot(sam.page, testInfo, 'shared-notice-remote');

  // Two writers, one box: the same element, the same roles, the same ink.
  expect(await box(remote)).toEqual(await box(reply));

  // Neither page carries the fork's own notice ids.
  for (const s of [alex, sam]) {
    await expect(s.page.locator('[data-testid^="letibot-notice"]')).toHaveCount(0);
  }

  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
  await mock.dispose();
});

test('a native failure is the error card at the column width, with its icon', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  await failedNativeChat(alex);

  const body = messageBodies(alex.page)
    .filter({ hasText: /Cannot reach Dead right now/ })
    .last();
  const card = body.getByRole('alert').filter({ hasText: /Cannot reach Dead right now/ });
  await expect(card).toBeVisible();
  await expect(card.getByTestId('error-icon')).toBeVisible();
  await expect(body.locator('[data-testid="notice"]')).toHaveCount(0);
  await shoot(alex.page, testInfo, 'shared-notice-native');

  // The card takes the message column, not the width of its words.
  const widths = await card.evaluate((node) => {
    const column = node.closest('[data-message-text]') as HTMLElement;
    return { card: node.getBoundingClientRect().width, column: column.clientWidth };
  });
  expect(widths.card).toBeGreaterThanOrEqual(widths.column - 1);

  await expectAlive(alex);
  await close(alex);
});

test('the notice is drawn in both placements on one page, and its fence never shows', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');

  const sam = await open(browser, 'sam');
  await letibotKey(sam);
  await startChat(sam, 'only a notice e2e-notice-only', { url: letibotUrl, until: '' });

  // Where it arrived: one line in the turn. Where it still stands: the banner over the composer.
  const inline = inlineNotices(sam.page).last();
  const pinned = pinnedNotice(sam.page);
  await expect(inline).toHaveAttribute('data-kind', 'context');
  await expect(pinned).toHaveCount(1);
  await expect(pinned).toHaveAttribute('data-level', 'warn');
  await expect(pinned).toHaveAttribute('role', 'status');
  await expect(pinned).toHaveAttribute('aria-live', 'polite');
  await expect(sam.page.locator('[data-testid="notice"]')).toHaveCount(2);
  await shoot(sam.page, testInfo, 'shared-notice-placements');

  // The two placements differ in what they say about themselves and agree on the sentence.
  const inlineBox = await box(inline);
  const pinnedBox = await box(pinned);
  expect(inlineBox.placement).toBe('inline');
  expect(pinnedBox.placement).toBe('pinned');
  expect(pinnedBox.level).toBe(inlineBox.level);
  for (const one of await inlineNotices(sam.page).all()) {
    await expect(one).toContainText('The context window is nearly full.');
  }
  await expect(pinned).toContainText('The context window is nearly full.');

  // The fence is the wire format, not prose: nothing of it reaches the reader.
  for (const forbidden of ['letibot-notice', '"version"', '"since_ms"']) {
    await expect(messageBodies(sam.page).filter({ hasText: forbidden })).toHaveCount(0);
  }
  await expect(sam.page.locator('[data-testid^="letibot-notice"]')).toHaveCount(0);

  await expectAlive(sam);
  await close(sam);
  await mock.dispose();
});

/** Longer than any banner holds: the cut, not the sentence, is what fits. */
const LONG_SENTENCE =
  'The provider has not answered and the turn stays parked until it does, so nothing more is coming. '
    .repeat(3)
    .trim();

test('a pinned sentence longer than the banner is cut, and the cut leaves its controls free', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');

  const sam = await open(browser, 'sam');
  await letibotKey(sam);
  await startChat(sam, 'a notice too long e2e-resumed', {
    url: letibotUrl,
    until: 'Back under the limit',
  });

  // The standing notice, by hand: the mock's own markers all say short things, and it is the long
  // sentence that tests whether the banner keeps its controls.
  await mock.post('/_mock/head/notice', {
    data: {
      [SESSION]: {
        version: 1,
        level: 'error',
        kind: 'turn_failed',
        text: LONG_SENTENCE,
        since_ms: Date.now() - 60_000,
        model: SESSION,
      },
    },
  });
  await sam.page.setViewportSize({ width: 390, height: 844 });
  await sam.page.reload();

  const banner = pinnedNotice(sam.page);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-level', 'error');
  const sentence = banner.getByTestId('notice-body').locator('span').first();
  const retry = banner.getByTestId('notice-action-retry');
  const dismiss = banner.getByTestId('notice-action-dismiss');
  await expect(retry).toBeVisible();
  await expect(dismiss).toBeVisible();
  await shoot(sam.page, testInfo, 'shared-notice-pinned-cut-390');

  // The sentence wraps to two lines and is cut by its own box after them rather than running
  // past it, and it keeps a real width.
  const measured = await sentence.evaluate((node) => {
    const el = node as HTMLElement;
    const line = parseFloat(getComputedStyle(el).lineHeight);
    return { shown: el.clientHeight, whole: el.scrollHeight, width: el.clientWidth, line };
  });
  expect(
    measured.whole,
    `the sentence is longer than the box: ${JSON.stringify(measured)}`,
  ).toBeGreaterThan(measured.shown);
  expect(Math.round(measured.shown / measured.line)).toBe(2);
  expect(measured.width).toBeGreaterThan(40);

  // And the cut leaves room. Nothing sits under the sentence — beside it or on the line the banner
  // wraps it to — every control stays inside the banner, and each is a tap target a thumb can hit.
  const sentenceBox = await sentence.boundingBox();
  const bannerBox = await banner.boundingBox();
  if (!sentenceBox || !bannerBox) {
    throw new Error('the banner or its sentence has no box to measure');
  }
  for (const [name, control] of [
    ['Retry', retry],
    ['Dismiss', dismiss],
  ] as const) {
    const controlBox = await control.boundingBox();
    if (!controlBox) {
      throw new Error(`${name} has no box to measure`);
    }
    const overlaps =
      controlBox.x < sentenceBox.x + sentenceBox.width &&
      controlBox.x + controlBox.width > sentenceBox.x &&
      controlBox.y < sentenceBox.y + sentenceBox.height &&
      controlBox.y + controlBox.height > sentenceBox.y;
    expect(
      overlaps,
      `${name} sits under the sentence: ${JSON.stringify({ sentenceBox, controlBox })}`,
    ).toBe(false);
    expect(controlBox.width).toBeGreaterThanOrEqual(40);
    expect(controlBox.height).toBeGreaterThanOrEqual(40);
    expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(bannerBox.x + bannerBox.width + 1);
    expect(controlBox.y + controlBox.height).toBeLessThanOrEqual(
      bannerBox.y + bannerBox.height + 1,
    );
  }

  await expectAlive(sam);
  await close(sam);
  await mock.dispose();
});
