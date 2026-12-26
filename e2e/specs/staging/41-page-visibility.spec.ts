import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { close, conversationId, open, openChat, send, waitForAnswer } from './helpers';

/**
 * A session runs at the front of the queue only while a person is looking at it, and the chat is what
 * says so: on open, when the page is hidden and shown again, and when the window loses and regains
 * focus. A chat that is not a letibot session says nothing at all. The header also carries the word
 * that overrides that rule — Auto, Interactive, Background — and the word is read back from the
 * session rather than remembered by the page that set it.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own session, so no other spec's reports or verbs land in this spec's counts. */
const SESSION = 'visibility@staging';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

type Report = { model: string; visible: boolean; t: number };
type VerbRun = { model: string; line: string; verb: string; status: number };

/** Every visibility report the mock took, for any session, oldest first. */
async function reports(mock: APIRequestContext): Promise<Report[]> {
  const state: { visibility?: Report[] } = await (await mock.get('/_mock/head/state')).json();
  return state.visibility ?? [];
}

/** The words this session was told, oldest first. */
async function words(mock: APIRequestContext): Promise<boolean[]> {
  return (await reports(mock))
    .filter((report) => report.model === SESSION)
    .map((report) => report.visible);
}

/** The `/priority` lines this session ran. The mock's own record, not its request ring: a status
 *  poll every 15 s pushes a verb line out of a 200-row log long before a spec reads it back. */
async function priorityLines(mock: APIRequestContext): Promise<string[]> {
  const state: { verbs?: VerbRun[] } = await (await mock.get('/_mock/head/state')).json();
  return (state.verbs ?? [])
    .filter((run) => run.model === SESSION && run.verb === 'priority')
    .map((run) => run.line);
}

/** What the session's status route answers as its `priority` row. */
async function priorityRow(
  mock: APIRequestContext,
): Promise<{ set: string; effective: string | null }> {
  const head = await mock.get(`/head/v1/sessions/${encodeURIComponent(SESSION)}/status`, {
    headers: { authorization: 'Bearer e2e-token' },
  });
  const body: { priority?: { set: string; effective: string | null } } = await head.json();
  return body.priority ?? { set: 'none', effective: null };
}

/**
 * Say what the page is doing to itself. A headless tab is always in sight and Playwright has no way
 * to hide one, so the spec restates `visibilityState` and fires the event the browser would have.
 */
async function setPageVisible(page: Page, visible: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (value ? 'visible' : 'hidden'),
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible);
}

async function fireWindow(page: Page, name: 'blur' | 'focus') {
  await page.evaluate((event) => window.dispatchEvent(new Event(event)), name);
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** Open the session's chat and wait for its turn, so the header is the one chat this tab shows. */
async function openSessionChat(alex: Awaited<ReturnType<typeof open>>) {
  const { page } = alex;
  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'visibility e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(alex, id);
  return id;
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

test('a letibot chat says who is looking at it, and a chat that is not one says nothing', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  const id = await openSessionChat(alex);

  // (a) The chat opened in sight: the first word its session ever heard was `true`.
  await expect
    .poll(() => words(mock), { message: 'the open chat reported itself visible' })
    .toEqual([true]);

  // (b) The report that matters is the one that says the person left: that is the word that puts the
  //     session's calls at the back of the queue.
  await setPageVisible(page, false);
  await expect.poll(() => words(mock)).toEqual([true, false]);
  await setPageVisible(page, true);
  await expect.poll(() => words(mock)).toEqual([true, false, true]);

  // (c) The window going behind another is the same pair of words.
  await fireWindow(page, 'blur');
  await expect.poll(() => words(mock)).toEqual([true, false, true, false]);
  await fireWindow(page, 'focus');
  await expect.poll(() => words(mock)).toEqual([true, false, true, false, true]);
  await shot(page, testInfo, 'chat-visible-1440x900-light');

  // (d) The same word is not said twice in a row: a second focus is no new information.
  await fireWindow(page, 'focus');
  await expect.poll(() => words(mock), { timeout: 3000 }).toHaveLength(5);

  // (e) A chat on another endpoint has no session to speak for, so it reports nothing at all — and
  //     leaving this one is not itself a report: the head's grace is what drops a silent session.
  const before = (await reports(mock)).length;
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  await setPageVisible(page, false);
  await setPageVisible(page, true);
  await fireWindow(page, 'blur');
  await fireWindow(page, 'focus');
  await expect.poll(() => reports(mock), { timeout: 3000 }).toHaveLength(before);

  await shot(page, testInfo, 'chat-not-letibot-1440x900-light');
  await expect(id).toBeTruthy();
  await close(alex);
  await mock.dispose();
});

test('the session header sets the priority word and reads it back from the session', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  /* All four session chips show on a wide pane; a narrower one moves priority into the More menu. */
  await page.setViewportSize({ width: 1920, height: 1080 });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  const id = await openSessionChat(alex);

  const chip = page.getByTestId('letibot-priority-chip');
  await expect(chip).toBeVisible();
  /* (a) Under the daemon's own rule the chip carries its label and no word: nobody set one. */
  await expect(chip).toHaveText('Priority');
  await expect(chip).toHaveAttribute('aria-label', 'Priority');

  // (b) Background is the word a person sets; the head answers `batch` for what the calls run as.
  await chip.click();
  await expect(page.getByRole('menuitemradio', { name: 'Auto' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await shot(page, testInfo, 'priority-menu-1440x900-light');
  await page.getByRole('menuitemradio', { name: 'Background' }).click();
  await expect
    .poll(() => priorityLines(mock), { message: 'the word reached the session' })
    .toEqual(['/priority background']);
  await expect.poll(() => priorityRow(mock)).toEqual({ set: 'background', effective: 'batch' });
  await expect(chip).toHaveText('Background');
  await expect(chip).toHaveAttribute('aria-label', 'Priority: Background');

  // (c) The word is the session's, not the page's: a fresh load reads it off the status route.
  await openChat(alex, id, true);
  await expect(chip).toHaveText('Background');

  // (d) Auto hands the session back to the daemon, and the chip stops claiming a word.
  await chip.click();
  await page.getByRole('menuitemradio', { name: 'Auto' }).click();
  await expect
    .poll(() => priorityLines(mock), { message: 'auto reached the session' })
    .toEqual(['/priority background', '/priority auto']);
  await expect.poll(() => priorityRow(mock)).toEqual({ set: 'auto', effective: null });
  await expect(chip).toHaveText('Priority');

  /* (e) A word set elsewhere shows here with nobody clicking it: the status read is the only source.
        `interactive` is the one word the setting and the wire share. */
  await mock.post('/_mock/head/status', { data: { [SESSION]: { priority: 'interactive' } } });
  await openChat(alex, id, true);
  await expect(chip).toHaveText('Interactive');
  await shot(page, testInfo, 'priority-chip-interactive-1440x900-light');

  /* (f) The phone keeps ONE overflow: no chip, and the three words ride the header overflow with the
        models and the modes. */
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(alex, id, true);
  await expect(chip).toHaveCount(0);
  await page.getByTestId('header-overflow-menu').click();
  await expect(page.getByTestId('header-section-priority')).toContainText('Interactive');
  await page.getByTestId('header-section-priority').click();
  const row = page.getByRole('menuitemradio', { name: 'Background' });
  await expect(row).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Interactive' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await shot(page, testInfo, 'priority-menu-390x844-light');
  await row.click();
  await expect
    .poll(() => priorityLines(mock), { message: 'the phone menu ran the same verb' })
    .toEqual(['/priority background', '/priority auto', '/priority background']);

  await close(alex);
  await mock.dispose();
});
