import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  send,
  waitForAnswer,
  unfoldDock,
} from './helpers';

/**
 * A session's commands run from the composer's slash control and from the header's overflow menu,
 * and only from there: what is typed into the composer is a prompt, however it starts.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own session model, so no other spec's verbs or cards cross into this chat. */
const SESSION = 'verbs@staging';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

/** What head-api answers the two verbs this spec runs, from its own fixtures. */
const COMPACT_TEXT =
  "compacting this conversation: one summary turn over the history replaces it, and the summary streams on the session's own log";
const EFFORT_TEXT = 'effort: low';

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

type VerbRun = { model: string; line: string; verb: string; status: number };

async function verbsRun(mock: APIRequestContext): Promise<VerbRun[]> {
  const state: { verbs: VerbRun[] } = await (await mock.get('/_mock/head/state')).json();
  return state.verbs;
}

/** How many prompts head-api has been given, so a verb can be told apart from one. */
async function headCompletions(mock: APIRequestContext): Promise<number> {
  const log: { method: string; path: string }[] = await (await mock.get('/_log')).json();
  return log.filter((row) => row.method === 'POST' && row.path === '/head/v1/chat/completions')
    .length;
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: {
      name: 'letibot',
      value: JSON.stringify({ apiKey: 'e2e-token' }),
      expiresAt: null,
    },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** A screenshot in the test's own output dir, and beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, path.basename(file)));
  }
}

const verbItem = (page: Page, verb: string) =>
  page.locator(`[data-testid="letibot-verb-item"][data-verb="${verb}"]`);

/** A letibot chat, saved, with the opener's own card already answered out of the way. */
async function openSession(alex: Awaited<ReturnType<typeof open>>, text: string) {
  const { page } = alex;
  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, text);
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(alex, id, 'One question before I go on');
  const dock = page.getByTestId('card-dock');
  if (await dock.isVisible().catch(() => false)) {
    await unfoldDock(page);
    await page.getByTestId('card-choice-1').click();
  }
  return id;
}

test("the composer's slash control runs a verb, and a typed slash stays a prompt", async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  const id = await openSession(alex, 'verbs e2e');

  // (a) The list is head-api's: every verb it offers, with the arguments it takes.
  await page.getByTestId('letibot-verbs-trigger').click();
  const menu = page.getByTestId('letibot-verbs-popover');
  await expect(menu).toBeVisible();
  await expect(verbItem(page, 'compact')).toContainText('/compact');
  await expect(verbItem(page, 'effort')).toContainText('/effort [off|low|medium|high|max]');
  await expect(verbItem(page, 'models')).toContainText('the models this box holds');
  // An operator's own command is never offered to a chat, so it cannot be run from here.
  await expect(verbItem(page, 'login')).toHaveCount(0);

  // (b) A verb with no arguments runs on one click, and it is not a prompt.
  const completionsBefore = await headCompletions(mock);
  await verbItem(page, 'compact').click();
  await expect(page.getByTestId('letibot-verb-args')).toHaveCount(0);
  await page.getByTestId('letibot-verb-run-button').click();
  await expect(page.getByTestId('letibot-verb-result')).toHaveText(COMPACT_TEXT);
  await expect
    .poll(async () => verbsRun(mock), { message: 'head-api ran the line the menu picked' })
    .toEqual([{ model: SESSION, line: '/compact', verb: 'compact', status: 200 }]);
  expect(await headCompletions(mock)).toBe(completionsBefore);

  // (c) A verb with arguments sends the whole line.
  await page.getByTestId('letibot-verb-back').click();
  await verbItem(page, 'effort').click();
  await page.getByTestId('letibot-verb-args').fill('low');
  await page.getByTestId('letibot-verb-run-button').click();
  await expect(page.getByTestId('letibot-verb-result')).toHaveText(EFFORT_TEXT);
  await expect
    .poll(async () => verbsRun(mock), { message: 'the arguments travelled with the verb' })
    .toEqual([
      { model: SESSION, line: '/compact', verb: 'compact', status: 200 },
      { model: SESSION, line: '/effort low', verb: 'effort', status: 200 },
    ]);
  expect(await headCompletions(mock)).toBe(completionsBefore);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // (d) The same words typed into the composer are a prompt: a completion, and no verb run.
  const verbsBefore = await verbsRun(mock);
  await send(page, '/compact please');
  await expect
    .poll(() => headCompletions(mock), { message: 'the typed text reached head-api as a prompt' })
    .toBe(completionsBefore + 1);
  expect(await verbsRun(mock)).toEqual(verbsBefore);
  await expect(menu).toHaveCount(0);

  // (e) Both surfaces of the menu, at both viewports, in both themes: a popover on a desktop,
  // a sheet on a phone.
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await page.setViewportSize(viewport);
      /* Init scripts run in the order added, so the last one sets the theme this load reads. */
      await page
        .context()
        .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await openChat(alex, id, true);
      await page.getByTestId('letibot-verbs-trigger').click();
      await expect(menu).toBeVisible();
      await expect(verbItem(page, 'compact')).toBeVisible();
      await shot(page, testInfo, `verbs-menu-${viewport.width}x${viewport.height}-${theme}`);
      await verbItem(page, 'effort').click();
      await page.getByTestId('letibot-verb-args').fill('medium');
      await shot(page, testInfo, `verbs-run-${viewport.width}x${viewport.height}-${theme}`);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
    }
  }

  await expectAlive(alex);
  await close(alex);
});

test('the header overflow runs the same verb a phone can reach', async ({ browser }, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await page.setViewportSize({ width: 390, height: 844 });
  await openSession(alex, 'verbs from the header');

  const completionsBefore = await headCompletions(mock);
  await page.getByTestId('header-overflow-menu').click();
  await page.getByTestId('header-section-commands').click();
  await page.getByRole('menuitem', { name: '/compact' }).click();
  await expect(page.getByTestId('letibot-verb-run')).toBeVisible();
  await shot(page, testInfo, 'verbs-header-390x844-light');
  await page.getByTestId('letibot-verb-run-button').click();
  await expect(page.getByTestId('letibot-verb-result')).toHaveText(COMPACT_TEXT);
  await expect
    .poll(async () => verbsRun(mock), { message: 'the header ran the verb it listed' })
    .toEqual([{ model: SESSION, line: '/compact', verb: 'compact', status: 200 }]);
  expect(await headCompletions(mock)).toBe(completionsBefore);

  await expectAlive(alex);
  await close(alex);
});
