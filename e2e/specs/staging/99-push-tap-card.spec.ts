import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { MOCK_URL, close, conversationId, expectAlive, open, send, waitForAnswer } from './helpers';
import type { Session } from './helpers';

/**
 * A tapped card notification opens its chat on that card: on a cold start (`?card=` in the url
 * the worker or the Android shell opens) and on a warm one (the worker's `letichat-open` message,
 * the shell's `__letichatOpen`). The first dock drawn is the announced card with the count of the
 * same list, no other chat is drawn on the way, and a warm tap does not reload the page.
 */
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SESSION = 'pushtap@staging';
const OTHER = 'pushother@staging';
const TARGET_OPENER = 'push tap target chat';
const OTHER_OPENER = 'push tap other chat';

const board = (req_id: string, body: string, row: string) => ({
  req_id,
  kind: 'question',
  title: 'Board question from sam@box1',
  body,
  choices: ['yes', 'not yet'],
  owner: 'board',
  seat: 'sam@box1',
  board_row: row,
  free_reply: true,
});
const OLD = board('seat-ask:box1/cc-a:1', 'Which box takes the GPU?', 'GPU placement');
const NEW = board('seat-ask:box1/cc-a:2', 'Notify check after the deploy?', 'Notify check');

/**
 * Records every distinct view the page draws, from document start: which chat's opener is on
 * screen, the dock's card and its count, and whether the page has reloaded since it was marked.
 */
function recorder() {
  const w = window as unknown as {
    __frames: string[];
    __loads: number;
  };
  w.__frames = [];
  w.__loads = Number(sessionStorage.getItem('pushtap-loads') ?? '0') + 1;
  sessionStorage.setItem('pushtap-loads', String(w.__loads));
  const note = () => {
    /* The chat pane only: the sidebar lists both chats by their first prompt. */
    const text = document.querySelector('main')?.textContent ?? '';
    let chat = '';
    if (text.includes('push tap target chat')) {
      chat = 'target';
    } else if (text.includes('push tap other chat')) {
      chat = 'other';
    }
    const dock = document.querySelector('[data-testid="card-dock"]');
    const card = dock?.getAttribute('data-req-id') ?? '';
    const count = dock
      ? (document.querySelector('[data-testid="card-count"]')?.textContent ?? '')
      : '';
    const pill = document.querySelector('[data-testid="card-pill"]') ? 'pill' : '';
    const frame = `${location.pathname}${location.search}|${chat}|${card}|${count}|${pill}`;
    if (w.__frames[w.__frames.length - 1] !== frame) {
      w.__frames.push(frame);
    }
  };
  new MutationObserver(note).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
}

type Frame = { url: string; chat: string; card: string; count: string; pill: string };

async function frames(page: Page): Promise<Frame[]> {
  const raw: string[] = await page.evaluate(
    () => (window as unknown as { __frames: string[] }).__frames,
  );
  return raw.map((line) => {
    const [url, chat, card, count, pill] = line.split('|');
    return { url, chat, card, count, pill };
  });
}

async function loads(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __loads: number }).__loads);
}

async function resetFrames(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __frames: string[] }).__frames = [];
  });
}

/**
 * Nothing drawn before the announced card: once the chat being left is gone it never comes back,
 * and the first dock after it is the announced card with the count of the same list.
 */
function expectStraightToCard(seen: Frame[]) {
  const why = JSON.stringify(seen, null, 1);
  const left = seen.findIndex((frame) => frame.chat !== 'other');
  expect(left, why).toBeGreaterThanOrEqual(0);
  const after = seen.slice(left);
  expect(
    after.filter((frame) => frame.chat === 'other'),
    `the chat being left is not drawn again: ${why}`,
  ).toEqual([]);
  const docked = after.filter((frame) => frame.card !== '' || frame.pill !== '');
  expect(docked.length, why).toBeGreaterThan(0);
  expect(docked[0], why).toMatchObject({ card: NEW.req_id, count: '2 of 2', pill: '' });
}

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, path.basename(file)));
  }
}

async function chatWith(s: Session, model: string, opener: string): Promise<string> {
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(model)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, opener);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id);
  return id;
}

async function seedCards(mock: APIRequestContext, cards: unknown[]) {
  expect((await mock.post('/_mock/head/cards', { data: { [SESSION]: cards } })).ok()).toBeTruthy();
}

test.describe('a tapped card notification', () => {
  test.describe.configure({ mode: 'serial' });
  let mock: APIRequestContext;
  let target = '';
  let other = '';

  test.beforeAll(async ({ browser }) => {
    mock = await pwRequest.newContext({ baseURL: MOCK_URL });
    expect((await mock.post('/_mock/head/reset')).ok()).toBeTruthy();
    /* Two sessions of this spec's own beside the mock's, so their chats get real replies. */
    const listed = await mock.get('/head/v1/models', {
      headers: { Authorization: 'Bearer e2e-token' },
    });
    expect(listed.ok(), `models: ${listed.status()}`).toBeTruthy();
    const models = ((await listed.json()).data as { id: string }[]).map((row) => row.id);
    const seeded = await mock.post('/_mock/head/models', {
      data: { models: [...models, SESSION, OTHER] },
    });
    expect(seeded.ok()).toBeTruthy();
    const alex = await open(browser, 'alex');
    await letibotKey(alex);
    target = await chatWith(alex, SESSION, TARGET_OPENER);
    /* The chat viewed last, which a restored app would draw first. */
    other = await chatWith(alex, OTHER, OTHER_OPENER);
    await close(alex);
  });

  test.afterAll(async () => {
    await mock.post('/_mock/head/reset');
    await mock.dispose();
  });

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    for (const theme of ['light', 'dark'] as const) {
      const size = `${viewport.width}x${viewport.height}-${theme}`;

      test(`cold start opens straight on the card, listed late or not (${size})`, async ({
        browser,
      }, testInfo) => {
        await seedCards(mock, [OLD]);
        const alex = await open(browser, 'alex', { viewport });
        const { page } = alex;
        await page.context().addInitScript((value) => {
          localStorage.setItem('color-theme', value);
        }, theme);
        await page.context().addInitScript(recorder);
        /* Last viewed: the other chat, as on the phone. */
        await page.goto(`/c/${other}`);
        /* The prompt, not the sidebar row its words now name: on a phone that row sits in a closed drawer. */
        await expect(page.getByText(OTHER_OPENER).filter({ visible: true }).first()).toBeVisible();

        /* The push lands before head-api lists its card: it is listed a moment later. */
        const listed = setTimeout(() => void seedCards(mock, [OLD, NEW]), 1500);
        await page.goto(`/c/${target}?card=${encodeURIComponent(NEW.req_id)}`);
        await expect(page.getByTestId('card-dock')).toHaveAttribute('data-req-id', NEW.req_id, {
          timeout: 15_000,
        });
        clearTimeout(listed);
        await expect(page.getByTestId('card-count')).toHaveText('2 of 2');
        await expect(page).toHaveURL(new RegExp(`/c/${target}$`));
        expectStraightToCard(await frames(page));
        expect((await frames(page)).some((frame) => frame.chat === 'other')).toBe(false);
        await shot(page, testInfo, `push-tap-cold-${size}`);
        await expectAlive(alex);
        await close(alex);
      });

      test(`warm tap from the worker opens the card in place (${size})`, async ({
        browser,
      }, testInfo) => {
        await seedCards(mock, [OLD, NEW]);
        const alex = await open(browser, 'alex', { viewport });
        const { page } = alex;
        await page.context().addInitScript((value) => {
          localStorage.setItem('color-theme', value);
        }, theme);
        await page.context().addInitScript(recorder);
        await page.goto(`/c/${target}`);
        const dock = page.getByTestId('card-dock');
        await expect(dock).toHaveAttribute('data-req-id', OLD.req_id);
        const before = await loads(page);
        await resetFrames(page);

        /* What the worker's notificationclick tells a tab already on the chat. */
        await page.evaluate(
          (url) => {
            navigator.serviceWorker.dispatchEvent(
              new MessageEvent('message', { data: { type: 'letichat-open', url } }),
            );
          },
          `/c/${target}?card=${encodeURIComponent(NEW.req_id)}`,
        );
        await expect(dock).toHaveAttribute('data-req-id', NEW.req_id);
        await expect(page.getByTestId('card-count')).toHaveText('2 of 2');
        expect(await loads(page)).toBe(before);
        /* Only the view from before the tap, then the announced card: no blank dock between. */
        const seen = await frames(page);
        const firstNew = seen.findIndex((frame) => frame.card === NEW.req_id);
        expect(firstNew, JSON.stringify(seen, null, 1)).toBeGreaterThanOrEqual(0);
        expect(
          seen.slice(0, firstNew).every((frame) => frame.card === OLD.req_id),
          JSON.stringify(seen, null, 1),
        ).toBe(true);
        expect(
          seen.slice(firstNew).every((frame) => frame.card === NEW.req_id),
          JSON.stringify(seen, null, 1),
        ).toBe(true);
        await shot(page, testInfo, `push-tap-warm-worker-${size}`);
        await expectAlive(alex);
        await close(alex);
      });

      test(`warm tap from the Android shell routes from another chat without a reload (${size})`, async ({
        browser,
      }, testInfo) => {
        await seedCards(mock, [OLD, NEW]);
        const alex = await open(browser, 'alex', { viewport });
        const { page } = alex;
        await page.context().addInitScript((value) => {
          localStorage.setItem('color-theme', value);
        }, theme);
        await page.context().addInitScript(recorder);
        await page.goto(`/c/${other}`);
        await expect(page.getByText(OTHER_OPENER).filter({ visible: true }).first()).toBeVisible();
        const before = await loads(page);
        await resetFrames(page);

        const taken = await page.evaluate(
          (url) =>
            (window as unknown as { __letichatOpen?: (u: string) => boolean }).__letichatOpen?.(
              url,
            ) ?? false,
          `${new URL(page.url()).origin}/c/${target}?card=${encodeURIComponent(NEW.req_id)}`,
        );
        expect(taken).toBe(true);
        await expect(page.getByTestId('card-dock')).toHaveAttribute('data-req-id', NEW.req_id);
        await expect(page.getByTestId('card-count')).toHaveText('2 of 2');
        await expect(page).toHaveURL(new RegExp(`/c/${target}$`));
        expect(await loads(page)).toBe(before);
        expectStraightToCard(await frames(page));
        /* The header follows the routed chat, as it does for the island's own link. */
        await expect(page.getByTestId('chat-header')).toContainText(SESSION.split('@')[0]);
        await expect(page.getByTestId('chat-header')).not.toContainText(OTHER.split('@')[0]);
        await shot(page, testInfo, `push-tap-warm-shell-${size}`);
        await expectAlive(alex);
        await close(alex);
      });
    }
  }
});
