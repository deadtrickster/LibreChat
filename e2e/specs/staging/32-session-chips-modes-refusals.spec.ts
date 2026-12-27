import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import {
  MOCK_URL,
  conversationId,
  open,
  openChat,
  send,
  waitForAnswer,
  unfoldDock,
} from './helpers';

/**
 * The second half of the session chips: the permission points are read from head-api with the
 * sentence each one carries, a refused switch is said in head-api's own words rather than as a
 * generic failure, the bar reads what came back from cache, and a phone holds all of it behind the
 * one overflow menu it already had.
 *
 * Every fact here is head-api's: the mock replays its goldens (`modes-200.json`, `model-400.json`),
 * so a worded refusal reaching the screen is the daemon's sentence, not the fork's.
 */
/** Its own session, so no other spec's open cards raise the dock over this chat. */
const SESSION = 'chips2@staging';
const SESSION_PATH = `/head/v1/sessions/${encodeURIComponent(SESSION)}`;
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const CONSENT = 'perm-mode-allow-all';
/** head-api's own words for the point that asks nothing, from the golden it answers with. */
const ALLOW_ALL_ABOUT = 'nothing asks, the always-ask list included';

type LogRow = { method: string; path: string; t: number; body?: Record<string, unknown> };

/**
 * The newest entry the mock has logged. `/_log` is one log for the whole run and every test here
 * works on the same session, so a spec counts from its own mark and not from the beginning.
 */
async function logMark(mock: APIRequestContext): Promise<number> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.reduce((latest, row) => Math.max(latest, row.t), 0);
}

async function sessionCalls(
  mock: APIRequestContext,
  tail: string,
  since: number,
  method = 'POST',
): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) => row.method === method && row.t > since && row.path === `${SESSION_PATH}/${tail}`,
  );
}

async function runState(mock: APIRequestContext) {
  const state: { sessions: Record<string, { llm: string; mode: string | null }> } = await (
    await mock.get('/_mock/head/state')
  ).json();
  return state.sessions[SESSION];
}

async function answersOf(mock: APIRequestContext) {
  const state: { answers: unknown[] } = await (await mock.get('/_mock/head/state')).json();
  return state.answers;
}

/** A chat with the session open, its answer landed, and no card standing in the way. */
async function openedChat(browser: Parameters<typeof open>[0], text: string) {
  const who = await open(browser, 'alex');
  const { page } = who;
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await mock.post('/_mock/head/reset');
  const key = await who.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();

  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, text);
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(who, id, 'One question before I go on');
  /* The answer's own question card would cover the consent card this spec raises. */
  await mock.post('/_mock/head/cards', { data: { [SESSION]: [] } });
  await openChat(who, id);
  return { who, page, mock, id, mark: await logMark(mock) };
}

/** A toast as it stands on screen: the live region repeats the message for a screen reader, and a
 *  spec reads the one a person sees. */
const toastWith = (page: Page, text: string) => page.locator('.toast-root', { hasText: text });

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, path.basename(file)));
  }
}

/** Set the theme and read the chat again with it applied. */
async function themed(who: Awaited<ReturnType<typeof openedChat>>, id: string, theme: string) {
  await who.page
    .context()
    .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
  await openChat(who, id);
}

/** The share of light in a computed colour, so contrast is a number and not an impression. */
function luminance(colour: string): number {
  const parts = colour.match(/[\d.]+/g) ?? [];
  const [r, g, b] = parts.slice(0, 3).map(Number);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

test('the permission points come from head-api with what each one lets through', async ({
  browser,
}, testInfo) => {
  const chat = await openedChat(browser, 'what may this session do');
  const { page, mock, id, mark } = chat;

  await page.getByTestId('letibot-mode-chip').click();
  const rows = ['default', 'writes-allowed', 'allow-all'];
  for (const mode of rows) {
    await expect(page.getByTestId(`letibot-mode-${mode}`)).toBeVisible();
  }
  /* The `about` line is the daemon's sentence, shown under the name: it is what a person agrees to. */
  await expect(page.getByTestId('letibot-mode-allow-all')).toContainText(ALLOW_ALL_ABOUT);
  await expect(page.getByTestId('letibot-mode-writes-allowed')).toContainText(
    'writes into the project go through',
  );
  await expect(page.getByTestId('letibot-mode-default')).toHaveAttribute('aria-checked', 'true');
  await shot(page, testInfo, 'mode-menu-1440x900-light');
  await page.keyboard.press('Escape');

  /* A point that needs no consent moves the session, and the chip reads it back from head-api. */
  await page.getByTestId('letibot-mode-chip').click();
  await page.getByTestId('letibot-mode-writes-allowed').click();
  await expect
    .poll(() => sessionCalls(mock, 'mode', mark), { message: 'the mode change reached head-api' })
    .toHaveLength(1);
  /* head-api addresses the session in the path, so the body carries the point and nothing else. */
  expect((await sessionCalls(mock, 'mode', mark))[0].body).toEqual({
    mode: 'writes-allowed',
  });
  await expect(page.getByTestId('letibot-mode-chip')).toHaveText('Writes allowed');
  await expect.poll(() => runState(mock)).toMatchObject({ mode: 'writes-allowed' });

  /* The point that needs consent is not set by the click: its card is the act, and nothing here
   * answers it. The chip stays where the session actually stands. */
  await page.getByTestId('letibot-mode-chip').click();
  await page.getByTestId('letibot-mode-allow-all').click();
  await expect
    .poll(() => sessionCalls(mock, 'mode', mark), { message: 'the second change reached head-api' })
    .toHaveLength(2);
  const dock = page.getByTestId('card-dock');
  await unfoldDock(page);
  await expect(dock).toHaveAttribute('data-req-id', CONSENT);
  await expect(page.getByTestId('letibot-mode-chip')).toHaveText('Writes allowed');
  expect(await answersOf(mock)).toEqual([]);
  await expect.poll(() => runState(mock)).toMatchObject({ mode: 'writes-allowed' });
  await shot(page, testInfo, 'mode-consent-and-card-1440x900-light');

  await themed(chat, id, 'dark');
  await shot(page, testInfo, 'mode-consent-and-card-1440x900-dark');
});

test("a refused switch is said in head-api's sentence, not as a generic failure", async ({
  browser,
}, testInfo) => {
  const chat = await openedChat(browser, 'can I run something else');
  const { page, mock, mark } = chat;

  /* head-api's `unknown_model`: the golden it answers with, replayed whole. */
  await mock.post('/_mock/head/model_refusal', { data: { [SESSION]: { code: 'unknown_model' } } });
  const chip = page.getByTestId('letibot-model-chip');
  await expect(chip).toHaveText('DeepSeek V4.1 Flash');
  await chip.click();
  await page.getByTestId('letibot-llm-glm-5.4').click();
  await expect
    .poll(() => sessionCalls(mock, 'model', mark), { message: 'the switch reached head-api' })
    .toHaveLength(1);
  await expect(toastWith(page, 'is not a provider this box knows')).toBeVisible();
  /* Nothing moved: the refusal is the whole answer. */
  await expect(chip).toHaveText('DeepSeek V4.1 Flash');
  await expect.poll(() => runState(mock)).toMatchObject({ llm: 'deepseek-v4.1-flash' });
  await shot(page, testInfo, 'refusal-unknown-model-1440x900-light');

  /* The 409: the counts are head-api's, and the fork adds the one thing a person can do about it. */
  await mock.post('/_mock/head/model_refusal', {
    data: { [SESSION]: { code: 'window_too_small', resident: 526000, window: 128000 } },
  });
  await chip.click();
  await page.getByTestId('letibot-llm-glm-5.4').click();
  await expect
    .poll(() => sessionCalls(mock, 'model', mark), {
      message: 'the second switch reached head-api',
    })
    .toHaveLength(2);
  await expect(
    toastWith(page, 'takes a 128000 token window and this session holds 526000'),
  ).toBeVisible();
  await expect(toastWith(page, 'fold it first, then switch')).toBeVisible();
  await expect(chip).toHaveText('DeepSeek V4.1 Flash');
  await shot(page, testInfo, 'refusal-window-too-small-1440x900-light');
});

test('the bar reads the cache figure, colours the share, and says nothing it did not measure', async ({
  browser,
}, testInfo) => {
  const chat = await openedChat(browser, 'how full is this');
  const { page, mock, id } = chat;
  /* The facts share the header row with the session chips; a wide window has room for all. */
  await page.setViewportSize({ width: 1920, height: 1080 });

  /* The default reading: 41234 of 262144, 92% of the prompt served from cache. */
  await expect(page.getByTestId('letibot-status-context')).toHaveText('41k / 262k ctx');
  await expect(page.getByTestId('letibot-status-cached')).toHaveText('92% cached');
  await shot(page, testInfo, 'status-cached-1920x1080-light');

  await mock.post('/_mock/head/status', { data: { [SESSION]: { resident: 210_000 } } });
  await openChat(chat, id);
  await expect(page.getByTestId('letibot-status-context')).toHaveText('210k / 262k ctx');
  await expect(
    page.getByTestId('letibot-status-progress').locator('.bg-status-warning'),
  ).toHaveCount(1);
  await shot(page, testInfo, 'status-amber-1920x1080-light');

  /* Zero is head-api for "never measured", so the bar says nothing rather than `0 / 0` or `0%`. */
  await mock.post('/_mock/head/status', {
    data: { [SESSION]: { resident: 0, window: 0, cached_pct: 0 } },
  });
  await openChat(chat, id);
  await expect(page.getByTestId('letibot-status-context')).toHaveCount(0);
  await expect(page.getByTestId('letibot-status-cached')).toHaveCount(0);
  await expect(page.getByTestId('letibot-status-progress')).toHaveCount(0);
  await expect(page.getByTestId('letibot-state-dot')).toBeVisible();
  await shot(page, testInfo, 'status-unmeasured-1920x1080-light');

  /* The facts sit in the header row, beside the chips that name the model: each piece carries
   * its own ink, so none reads as dark ink on a dark bar. */
  await mock.post('/_mock/head/status', {
    data: { [SESSION]: { resident: 41234, window: 262144, cached_pct: 92 } },
  });
  await themed(chat, id, 'dark');
  const bar = page.getByTestId('letibot-status-bar');
  const llm = page.getByTestId('letibot-status-context');
  await expect(llm).toHaveText('41k / 262k ctx');
  const barLuma = luminance(await shownBackground(bar));
  const textLuma = luminance(await llm.evaluate((node) => getComputedStyle(node).color));
  expect(barLuma).toBeLessThan(0.35);
  expect(textLuma - barLuma).toBeGreaterThan(0.4);
  await shot(page, testInfo, 'status-dark-contrast-1920x1080-dark');

  await themed(chat, id, 'light');
  const lightBar = luminance(await shownBackground(bar));
  const lightText = luminance(await llm.evaluate((node) => getComputedStyle(node).color));
  expect(lightBar).toBeGreaterThan(0.55);
  expect(lightBar - lightText).toBeGreaterThan(0.4);
  await shot(page, testInfo, 'status-light-contrast-1920x1080-light');
});

/** The colour behind an element: its own fill, else the nearest ancestor's. The status line is a
 *  caption on the composer's surface now, with no fill of its own. */
function shownBackground(locator: Locator): Promise<string> {
  return locator.evaluate((node) => {
    for (let el: Element | null = node; el; el = el.parentElement) {
      const colour = getComputedStyle(el).backgroundColor;
      if (colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') {
        return colour;
      }
    }
    return getComputedStyle(document.body).backgroundColor;
  });
}

test('a phone holds all of it behind the one overflow menu it already had', async ({
  browser,
}, testInfo) => {
  const chat = await openedChat(browser, 'on the phone');
  const { page, mock, id, mark } = chat;
  await page.setViewportSize({ width: 390, height: 844 });

  /* One button of dots in the corner: the chips and their own menu of dots are gone. */
  await expect(page.getByTestId('header-overflow-menu')).toHaveCount(1);
  await expect(page.getByTestId('letibot-model-chip')).toHaveCount(0);
  await expect(page.getByTestId('letibot-mode-chip')).toHaveCount(0);
  await expect(page.getByTestId('letibot-session-menu')).toHaveCount(0);
  await shot(page, testInfo, 'phone-one-overflow-390x844-light');

  await page.getByTestId('header-overflow-menu').click();
  /* Mode is one row naming the point; its choices open in place, each description in full. */
  await expect(page.getByTestId('header-section-mode')).toBeVisible();
  await expect(page.getByTestId('letibot-mode-allow-all')).toHaveCount(0);
  await page.getByTestId('header-section-mode').click();
  await expect(page.getByTestId('letibot-mode-allow-all')).toContainText(ALLOW_ALL_ABOUT);
  const about = page.getByTestId('letibot-mode-allow-all-about');
  expect(
    await about.evaluate((node) => node.scrollHeight <= node.clientHeight + 1),
    'the mode description is shown whole',
  ).toBe(true);
  await shot(page, testInfo, 'phone-session-rows-390x844-light');
  /* Back to the top list: one row there names the model and opens the picker as a sheet. */
  await page.getByTestId('header-section-back').click();
  await page.getByTestId('letibot-model-open').click();
  await expect(page.getByTestId('letibot-llm-glm-5.4')).toBeVisible();
  await shot(page, testInfo, 'phone-model-sheet-390x844-light');
  await page.keyboard.press('Escape');
  await page.getByTestId('header-overflow-menu').click();
  await page.getByTestId('header-section-mode').click();

  /* The rows work from there: the point is set, and head-api is asked for the session. */
  await page.getByTestId('letibot-mode-writes-allowed').click();
  await expect
    .poll(() => sessionCalls(mock, 'mode', mark), { message: 'the mode change reached head-api' })
    .toHaveLength(1);
  await expect.poll(() => runState(mock)).toMatchObject({ mode: 'writes-allowed' });

  await themed(chat, id, 'dark');
  await shot(page, testInfo, 'phone-one-overflow-390x844-dark');
  await page.getByTestId('header-overflow-menu').click();
  await page.getByTestId('letibot-model-open').click();
  await expect(page.getByTestId('letibot-llm-deepseek-v4.1-flash')).toBeVisible();
  await shot(page, testInfo, 'phone-session-rows-390x844-dark');
});
