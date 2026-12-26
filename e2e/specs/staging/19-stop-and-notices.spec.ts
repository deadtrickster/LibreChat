import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  pinnedNotice,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

const SESSION = 'notices@staging';
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** The shots are taken at a desk and on a phone, in both themes. */
const VIEWS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
] as const;
const THEMES = ['light', 'dark'] as const;
/** Long enough to catch the Stop button busy, short of the moment the client gives up on it. */
const INTERRUPT_DELAY_MS = 2_500;

type MockState = {
  interrupts: { model: string; interrupting: boolean; turn_id: string | null }[];
  running: string[];
};

const mockState = async (mock: APIRequestContext): Promise<MockState> =>
  (await mock.get('/_mock/head/state')).json();

/** A tab switch: the banner reads the session status again when the page is looked at. */
async function refocus(page: Page) {
  await page.evaluate(() => {
    const set = (value: string) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    };
    set('hidden');
    set('visible');
  });
}

async function letibotKey(session: Session) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** The theme is read from localStorage as the page loads, so it is set before the next one. */
async function inTheme(session: Session, theme: (typeof THEMES)[number]) {
  await session.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
  await session.page.reload();
  await expect(session.page.getByTestId('text-input')).toBeVisible();
}

/** A letibot chat on the notices session, with its first message sent and answered. */
async function noticeChat(session: Session, opener: string): Promise<string> {
  await session.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(session.page.getByTestId('text-input')).toBeVisible();
  return sendTurn(session, opener);
}

/** Send one message in the open chat; the first one gives the chat its id. */
async function sendTurn(session: Session, text: string): Promise<string> {
  await send(session.page, text);
  if (!/\/c\/(?!new)[^/?#]+/.test(session.page.url())) {
    await session.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  }
  return conversationId(session.page);
}

/** How many saved replies of the chat hold `text`. */
async function repliesWith(session: Session, id: string, text: string): Promise<number> {
  const res = await session.api.get(`/api/messages/${id}`);
  const list = res.ok() ? await res.json() : [];
  return Array.isArray(list)
    ? list.filter(
        (m: {
          isCreatedByUser?: boolean;
          text?: string;
          content?: unknown;
          unfinished?: boolean;
        }) =>
          !m.isCreatedByUser &&
          !m.unfinished &&
          JSON.stringify([m.text ?? '', m.content ?? '']).includes(text),
      ).length
    : 0;
}

/** The shot where the run keeps its output, and in E2E_SHOTS_DIR too when a staging run set it. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = `${name}.png`;
  await page.screenshot({ path: testInfo.outputPath(file) });
  if (process.env.E2E_SHOTS_DIR) {
    const dir = process.env.E2E_SHOTS_DIR;
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, file) });
  }
}

/** Both views and both themes of what stands on screen now; the theme needs a reload. */
async function shotEverywhere(
  session: Session,
  testInfo: TestInfo,
  name: string,
  standing: Locator,
) {
  for (const theme of THEMES) {
    await inTheme(session, theme);
    for (const view of VIEWS) {
      await session.page.setViewportSize({ width: view.width, height: view.height });
      await expect(standing).toBeVisible();
      await shot(session.page, testInfo, `${name}-${view.name}-${theme}`);
    }
  }
  await session.page.setViewportSize({ width: 1400, height: 900 });
}

test('Stop on a slow letibot turn asks head-api to interrupt it, and the reply ends with Stopped', async ({
  browser,
}, testInfo) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/interrupt-delay', { data: { ms: INTERRUPT_DELAY_MS } });

  for (const theme of THEMES) {
    const alex = await open(browser, 'alex');
    await alex.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
    await letibotKey(alex);
    let id = '';
    let stopped = 0;
    for (const view of VIEWS) {
      await alex.page.setViewportSize({ width: view.width, height: view.height });
      id = id || (await noticeChat(alex, 'e2e-slow: read every page of the notes'));
      if (stopped > 0) {
        id = await sendTurn(alex, 'e2e-slow: once more, every page');
      }

      const stop = alex.page.getByTestId('stop-generation-button');
      await expect(stop).toBeVisible();
      // The turn runs at head-api while its stream trickles in.
      await expect.poll(async () => (await mockState(mock)).running).toContain(SESSION);
      const interruptsBefore = (await mockState(mock)).interrupts.length;

      await stop.click();
      await expect(stop).toHaveAttribute('aria-label', 'Stopping');
      await expect(stop).toHaveAttribute('aria-busy', 'true');
      await shot(alex.page, testInfo, `stopping-${view.name}-${theme}`);

      // The session was asked to stop, and only then did the stream end, by head-api's own hand.
      await expect
        .poll(async () => (await mockState(mock)).interrupts.slice(interruptsBefore))
        .toEqual([expect.objectContaining({ model: SESSION, interrupting: true })]);
      stopped += 1;
      await expect
        // The marker is the stopped notice part the read hands over, never the raw line.
        .poll(() => repliesWith(alex, id, '"kind":"stopped"'), { timeout: 30_000 })
        .toBe(stopped);
      await expect(messageBodies(alex.page).filter({ hasText: 'Stopped' })).toHaveCount(stopped);
      await expect(alex.page.getByTestId('stop-generation-button')).toHaveCount(0);
      await expect.poll(async () => (await mockState(mock)).running).not.toContain(SESSION);
    }
    await expectAlive(alex);
    await close(alex);
  }
  await mock.dispose();
});

test('a stall is a line in the reply and a banner above the composer, which Dismiss hides', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await noticeChat(alex, 'e2e-stall: check the provider');
  await waitForAnswer(alex, id, 'Still waiting on the provider');

  // In the reply: one line in the warning colour, never the fence's JSON.
  const line = messageBodies(alex.page).getByTestId('notice').last();
  await expect(line).toHaveAttribute('data-level', 'warn');
  await expect(line).toHaveAttribute('data-kind', 'stall');
  await expect(line).toHaveText(/The provider has not answered for 90 s/);
  await expect(messageBodies(alex.page).filter({ hasText: '"version"' })).toHaveCount(0);

  // Above the composer: the same component in its pinned placement, with how long it has stood.
  const banner = pinnedNotice(alex.page);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-level', 'warn');
  await expect(banner).toHaveAttribute('aria-live', 'polite');
  await expect(banner).toContainText('The provider has not answered for 90 s');
  await expect(banner).toContainText(/since \d+m/);
  await expect(banner.getByTestId('notice-action-retry')).toHaveCount(0);
  await shotEverywhere(alex, testInfo, 'notice-banner-warn', banner);

  // Dismissed: gone, and still gone once the status was read again.
  await banner.getByTestId('notice-action-dismiss').click();
  await expect(banner).toHaveCount(0);
  const statusRead = alex.page.waitForResponse((r) => r.url().includes('/api/letibot/status'));
  await refocus(alex.page);
  await statusRead;
  // A refetched status is drawn a tick after its response: give a wrong banner time to show.
  await alex.page.waitForTimeout(1_000);
  await expect(banner).toHaveCount(0);

  // A resumed session is good news: it replaces the warning for ten seconds, then leaves.
  await sendTurn(alex, 'e2e-resumed: the limit lifted');
  await waitForAnswer(alex, id, 'Back under the limit');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-level', 'info');
  await expect(banner).toHaveCount(0, { timeout: 20_000 });

  await expectAlive(alex);
  await close(alex);
  await mock.dispose();
});

test('a failed turn is an error banner whose Retry sends the last message again', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await noticeChat(alex, 'e2e-turn-failed: try the provider');
  await waitForAnswer(alex, id, 'The turn failed before any text came back');

  const banner = pinnedNotice(alex.page);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-level', 'error');
  await expect(messageBodies(alex.page).getByTestId('notice').last()).toHaveAttribute(
    'data-level',
    'error',
  );
  await shotEverywhere(alex, testInfo, 'notice-banner-error', banner);

  const completions = async () => {
    const log: { method: string; path: string }[] = await (await mock.get('/_log')).json();
    return log.filter((row) => row.method === 'POST' && row.path === '/head/v1/chat/completions')
      .length;
  };
  const before = await completions();
  await banner.getByTestId('notice-action-retry').click();
  // The same prompt went to head-api once more, and its reply joined the branch.
  await expect.poll(completions).toBe(before + 1);
  await expect.poll(() => repliesWith(alex, id, 'The turn failed'), { timeout: 30_000 }).toBe(2);

  await expectAlive(alex);
  await close(alex);
  await mock.dispose();
});
