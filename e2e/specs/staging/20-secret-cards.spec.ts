import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import {
  BASE_URL,
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  openChat,
  send,
  waitForAnswer,
} from './helpers';

/**
 * A card that asks for a password or a value is answered in its own field: the value leaves the tab
 * once, on the secret route only, and stays in no message, no draft, no storage and no mock log.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own session model, so no other spec's open cards raise the island over this chat. */
const SESSION = 'secrets@staging';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';

/** A stand-in for a real secret: exactly one request may carry it and nothing may keep it. */
const SENTINEL = 'e2e-sentinel-value-4f9c';

const SUDO = {
  req_id: 'sudo-1',
  kind: 'sudo',
  title: 'Password requested by box1',
  body: 'sudo systemctl restart example.service (box1)',
  choices: [],
  free_reply: false,
  masked: true,
};
const SECRET = {
  req_id: 'secret-1',
  kind: 'secret',
  title: 'The session needs a token',
  body: 'GH_TOKEN for the release job',
  choices: [],
  free_reply: false,
  masked: true,
};
const TEXT = {
  req_id: 'text-1',
  kind: 'text',
  title: 'Name the branch to release',
  body: 'The release job checks it out again.',
  choices: [],
  free_reply: false,
  masked: false,
};
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

type SecretAnswer = { model: string; req_id: string; accepted: boolean; refused: boolean };

/** What head-api took, keeping only the value cards: the question answers are another spec's. */
async function secretAnswers(mock: APIRequestContext): Promise<SecretAnswer[]> {
  const state: { answers: Record<string, unknown>[] } = await (
    await mock.get('/_mock/head/state')
  ).json();
  return state.answers
    .filter((answer) => answer.accepted !== undefined)
    .map(({ model, req_id, accepted, refused }) => ({
      model: model as string,
      req_id: req_id as string,
      accepted: accepted as boolean,
      refused: refused as boolean,
    }));
}

/** Every answer head-api took, of any kind, without its bookkeeping timestamp. */
async function answerCount(mock: APIRequestContext): Promise<number> {
  const state: { answers: unknown[] } = await (await mock.get('/_mock/head/state')).json();
  return state.answers.length;
}

async function headCompletions(mock: APIRequestContext): Promise<number> {
  const log: { method: string; path: string }[] = await (await mock.get('/_log')).json();
  return log.filter((row) => row.method === 'POST' && row.path === '/head/v1/chat/completions')
    .length;
}

/** Everything the mock recorded of every request, as one string to search. */
async function mockLog(mock: APIRequestContext): Promise<string> {
  return JSON.stringify(await (await mock.get('/_log')).json());
}

/** Everything the browser keeps between visits: the two storages, keys and values. */
async function keptByBrowser(page: Page): Promise<string> {
  return page.evaluate(() => {
    const rows: string[] = [];
    for (const store of [window.localStorage, window.sessionStorage]) {
      for (let position = 0; position < store.length; position += 1) {
        const key = store.key(position) ?? '';
        rows.push(`${key}=${store.getItem(key) ?? ''}`);
      }
    }
    return rows.join('\n');
  });
}

/** The saved messages of a chat, as one string: what the record holds. */
async function savedMessages(s: Awaited<ReturnType<typeof open>>, id: string): Promise<string> {
  const res = await s.api.get(`/api/messages/${id}`);
  expect(res.ok(), `read messages: ${res.status()}`).toBeTruthy();
  return JSON.stringify(await res.json());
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

/** A letibot chat past its first turn, with the mock's cards seeded for it. */
async function secretChat(
  session: Awaited<ReturnType<typeof open>>,
  mock: APIRequestContext,
  cards: Record<string, unknown>[],
): Promise<string> {
  await session.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(session.page.getByTestId('text-input')).toBeVisible();
  await send(session.page, 'secret cards e2e');
  await session.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(session.page);
  await waitForAnswer(session, id, 'One question before I go on');
  await mock.post('/_mock/head/cards', { data: { [SESSION]: cards } });
  await openChat(session, id, true);
  await expect(session.page.getByTestId('letibot-card-dock')).toBeVisible();
  return id;
}

/** Every request the tab sent with a body, so a leak is counted and not assumed. */
function trackRequests(page: Page) {
  const sent: { url: string; body: string }[] = [];
  page.on('request', (request) => {
    sent.push({ url: request.url(), body: request.postData() ?? '' });
  });
  return {
    /** The routes that carried `needle`, relative, as the app names them. */
    carrying: (needle: string) =>
      sent.filter((row) => row.body.includes(needle)).map((row) => row.url.replace(BASE_URL, '')),
  };
}

test('a sudo card waits behind a masked field and its value travels once, to one route', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const requests = trackRequests(page);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await secretChat(alex, mock, [SUDO, SECRET, TEXT]);
  const dock = page.getByTestId('letibot-card-dock');
  await expect(dock).toHaveAttribute('data-req-id', SUDO.req_id);

  // (a) A value card is its own kind of card: a masked field, no choices, no free reply.
  const field = page.getByTestId('letibot-secret-input');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('autocomplete', 'new-password');
  await expect(field).toHaveAttribute('spellcheck', 'false');
  await expect(field).toHaveAttribute('autocapitalize', 'off');
  await expect(page.getByTestId('letibot-card-icon')).toBeVisible();
  await expect(page.getByTestId('letibot-card-body')).toHaveClass(/font-mono/);
  await expect(page.getByTestId('letibot-choice-1')).toHaveCount(0);
  await expect(page.getByTestId('letibot-card-reply-input')).toHaveCount(0);
  await expect(page.getByTestId('letibot-secret-send')).toBeDisabled();

  await field.fill(SENTINEL);
  await expect(field).toHaveValue(SENTINEL);
  await shot(page, testInfo, 'secret-masked');
  await page.getByTestId('letibot-secret-send').click();

  await expect
    .poll(async () => await secretAnswers(mock), { message: 'head-api took the value' })
    .toEqual([{ model: SESSION, req_id: SUDO.req_id, accepted: true, refused: false }]);

  // (b) One request carried it, and it was the secret route and nothing else.
  expect(requests.carrying(SENTINEL)).toEqual(['/api/letibot/cards/secret']);
  // (c) The dock moved on, the field is gone with the card, and nothing kept the value.
  await expect(dock).toHaveAttribute('data-req-id', SECRET.req_id);
  expect(await keptByBrowser(page)).not.toContain(SENTINEL);
  expect(await savedMessages(alex, id)).not.toContain(SENTINEL);
  expect(await mockLog(mock)).not.toContain(SENTINEL);
  // The answer left no trace in the chat either: no message body carries it.
  await openChat(alex, id, true);
  await expect(messageBodies(page).filter({ hasText: SENTINEL })).toHaveCount(0);

  await expectAlive(alex);
  await close(alex);
});

test('the eye reveals a value only when asked, and a plain-text card hides nothing', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const requests = trackRequests(page);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await secretChat(alex, mock, [SUDO, SECRET, TEXT]);
  const dock = page.getByTestId('letibot-card-dock');
  const field = page.getByTestId('letibot-secret-input');
  const toggle = page.getByTestId('letibot-secret-toggle');

  /* A value with no meaning, so the screenshots of the revealed field are safe to read. */
  await field.fill('example-only');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(field).toHaveAttribute('type', 'text');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await shot(page, testInfo, 'secret-shown');
  await toggle.click();
  await expect(field).toHaveAttribute('type', 'password');
  await expect(requests.carrying('example-only')).toEqual([]);

  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      await page.setViewportSize(viewport);
      /* Init scripts run in the order added, so the last one sets the theme this load reads. */
      await page
        .context()
        .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await openChat(alex, id, true);
      await expect(dock).toHaveAttribute('data-req-id', SUDO.req_id);
      await expect(page.getByTestId('letibot-secret-input')).toHaveAttribute('type', 'password');
      await shot(page, testInfo, `sudo-card-${viewport.width}x${viewport.height}-${theme}`);
    }
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await openChat(alex, id, true);

  // A text card is the same field with nothing hidden and no eye to ask for.
  await page.getByTestId('letibot-card-next').click();
  await expect(dock).toHaveAttribute('data-req-id', SECRET.req_id);
  await expect(page.getByTestId('letibot-secret-toggle')).toBeVisible();
  await page.getByTestId('letibot-card-next').click();
  await expect(dock).toHaveAttribute('data-req-id', TEXT.req_id);
  await expect(page.getByTestId('letibot-secret-input')).toHaveAttribute('type', 'text');
  await expect(page.getByTestId('letibot-secret-toggle')).toHaveCount(0);
  await field.fill('release-3');
  await page.getByTestId('letibot-secret-send').click();
  await expect
    .poll(async () => await secretAnswers(mock), { message: 'the text answer reached head-api' })
    .toEqual([{ model: SESSION, req_id: TEXT.req_id, accepted: true, refused: false }]);
  expect(requests.carrying('release-3')).toEqual(['/api/letibot/cards/secret']);

  await expectAlive(alex);
  await close(alex);
});

test('Cancel refuses a card, and no value ever leaves the tab', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const requests = trackRequests(page);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await secretChat(alex, mock, [SECRET]);
  await expect(page.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', SECRET.req_id);
  const field = page.getByTestId('letibot-secret-input');
  await field.fill(SENTINEL);
  await page.getByTestId('letibot-secret-cancel').click();

  await expect
    .poll(async () => await secretAnswers(mock), { message: 'head-api took the refusal' })
    .toEqual([{ model: SESSION, req_id: SECRET.req_id, accepted: false, refused: true }]);
  expect(requests.carrying(SENTINEL)).toEqual([]);
  // The card is gone, so the dock is gone, and the value was never anywhere to keep.
  await expect(page.getByTestId('letibot-card-dock')).toHaveCount(0);
  expect(await keptByBrowser(page)).not.toContain(SENTINEL);
  expect(await savedMessages(alex, id)).not.toContain(SENTINEL);
  expect(await mockLog(mock)).not.toContain(SENTINEL);

  await expectAlive(alex);
  await close(alex);
});

test('a request that stopped waiting says so, and the value typed for it is not kept', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const requests = trackRequests(page);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await secretChat(alex, mock, [SUDO, SECRET]);
  const field = page.getByTestId('letibot-secret-input');
  // The same request answered in the terminal first: the dock still shows it, head-api does not.
  const taken = await mock.post('/head/v1/cards/answer', {
    headers: { Authorization: 'Bearer e2e-token' },
    data: { model: SESSION, req_id: SUDO.req_id, text: 'answered in the terminal' },
  });
  expect(taken.ok(), `answer the card elsewhere: ${taken.status()}`).toBeTruthy();

  await field.fill(SENTINEL);
  await page.getByTestId('letibot-secret-send').click();
  await expect(page.getByTestId('letibot-card-error')).toHaveText(
    'This request is no longer waiting',
  );
  await expect(field).toHaveValue('');
  // It went out exactly once, and neither head-api's log nor the browser kept it.
  expect(requests.carrying(SENTINEL)).toEqual(['/api/letibot/cards/secret']);
  expect(await mockLog(mock)).not.toContain(SENTINEL);
  expect(await keptByBrowser(page)).not.toContain(SENTINEL);
  expect(await savedMessages(alex, id)).not.toContain(SENTINEL);
  // The next card is still waiting, and its field is empty.
  await page.getByTestId('letibot-card-next').click();
  await expect(page.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', SECRET.req_id);
  await expect(page.getByTestId('letibot-secret-input')).toHaveValue('');

  await expectAlive(alex);
  await close(alex);
});

test('a message typed while a password waits is a prompt, not an answer', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  const id = await secretChat(alex, mock, [SUDO]);
  const completionsBefore = await headCompletions(mock);
  const answersBefore = await answerCount(mock);
  expect(answersBefore).toBe(0);

  await send(page, 'hello while the password waits');
  await expect
    .poll(() => headCompletions(mock), { message: 'the typed text reached head-api as a prompt' })
    .toBe(completionsBefore + 1);
  expect(await answerCount(mock)).toBe(answersBefore);
  await expect(page.getByTestId('letibot-card-dock')).toBeVisible();
  await expect(page.getByTestId('letibot-secret-input')).toBeVisible();
  // The words went where a prompt goes: into the conversation, not into the card.
  expect(await savedMessages(alex, id)).toContain('hello while the password waits');

  await expectAlive(alex);
  await close(alex);
});
