import fs from 'node:fs';
import path from 'node:path';
import zlib from 'zlib';
import { randomUUID } from 'crypto';
import { expect, request as pwRequest } from '@playwright/test';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { SEED_SEAT } from './head-seeds';

export const PASSWORD = process.env.E2E_PASSWORD ?? 'staging-pass-1';
export const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3380';
/** uaParser refuses API calls that do not look like a browser. */
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

export type Who = 'alex' | 'sam' | 'kid' | 'pip';
export const USERS: Record<Who, { email: string; name: string; username: string }> = {
  alex: { email: 'alex@e2e.test', name: 'Alex', username: 'alex' },
  sam: { email: 'sam@e2e.test', name: 'Sam', username: 'sam' },
  kid: { email: 'kid@e2e.test', name: 'Kid', username: 'kid' },
  /** A child's account: role KID, where one tap on a picture selects it (S8). */
  pip: { email: 'pip@e2e.test', name: 'Pip', username: 'pip' },
};

export type Session = {
  who: Who;
  context: BrowserContext;
  page: Page;
  api: APIRequestContext;
  userId: string;
  /** Uncaught page errors and console errors seen so far. */
  errors: string[];
};

/** A REST client logged in as `who`, with the bearer token LibreChat's routes expect. */
export async function apiAs(who: Who): Promise<{ api: APIRequestContext; userId: string }> {
  const anon = await pwRequest.newContext({ baseURL: BASE_URL, userAgent: USER_AGENT });
  const res = await anon.post('/api/auth/login', {
    data: { email: USERS[who].email, password: PASSWORD },
  });
  expect(res.ok(), `login ${who}: ${res.status()}`).toBeTruthy();
  const { token, user } = await res.json();
  await anon.dispose();
  const api = await pwRequest.newContext({
    baseURL: BASE_URL,
    userAgent: USER_AGENT,
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
  return { api, userId: user._id ?? user.id };
}

/** The mock on its own port: the specs seed it and read its log from the host. */
export const MOCK_URL = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';

/** The seeded old chats: `seed-old-letibot.sh`. */
export const OLD_LETIBOT = {
  parts: '6f1d3e1a-5c3b-4a51-9a3e-0000000000a4',
  notes: '6f1d3e1a-5c3b-4a51-9a3e-0000000000a5',
} as const;

/**
 * The seeded notes chat names a picture by the id the mock derives for the media golden's call;
 * the mock serves a media item only once a completion has named it, so one streamed golden does.
 */
export async function primeOldLetibotMedia() {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const res = await mock.post('/head/v1/chat/completions', {
      data: {
        model: 'e2e-session@staging',
        stream: true,
        messages: [{ role: 'user', content: 'e2e-media-image' }],
        letibot: { fences: ['letibot-media'] },
      },
    });
    expect(res.ok(), `media golden: ${res.status()}`).toBeTruthy();
    await res.body();
  } finally {
    await mock.dispose();
  }
}

/** Stores the staging letibot key for a user: the media and room routes read under it. */
export async function letibotKeyFor(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** `390x844,1280x720` as viewports; undefined when `list` is empty or absent. */
export function viewports(list: string | undefined): [number, number][] | undefined {
  if (!list?.trim()) {
    return undefined;
  }
  return list.split(',').map((cell) => {
    const [width, height] = cell.trim().toLowerCase().split('x').map(Number);
    if (!(width > 0 && height > 0)) {
      throw new Error(`not a viewport: ${cell}`);
    }
    return [width, height];
  });
}

/** The mock's provider in trouble (the Broke endpoint): healed, its models answer like the healthy one's. */
export async function setBrokeHealthy(healthy: boolean) {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const res = await mock.post('/_mock/broke', { data: { healthy } });
    expect(res.ok(), `/_mock/broke: ${res.status()}`).toBeTruthy();
  } finally {
    await mock.dispose();
  }
}

/**
 * Whatever an earlier spec or turn left behind. A turn that ends out_of_balance or invalid_key
 * greys its endpoint in the picker until a probe says the provider is back, so a spec that means to
 * pick Broke again heals the provider, has an administrator's models request be the probe that
 * lifts the mark, and breaks the provider again for its own turn.
 */
export async function makeBrokeSelectable() {
  await setBrokeHealthy(true);
  const { api } = await apiAs('alex');
  const res = await api.get('/api/models');
  expect(res.ok(), `admin /api/models: ${res.status()}`).toBeTruthy();
  await api.dispose();
  await setBrokeHealthy(false);
}

/** A browser context logged in through the login form. */
export async function open(
  browser: Browser,
  who: Who,
  options: {
    hasTouch?: boolean;
    permissions?: string[];
    /** A phone layout for the specs that measure it: the drawer breakpoint is 768px. */
    viewport?: { width: number; height: number };
    isMobile?: boolean;
  } = {},
): Promise<Session> {
  const context = await browser.newContext(options);
  // An init script runs in every frame of the context, and an MCP App View is an opaque-origin
  // frame with no storage at all; the refused write is that View doing its job.
  await context.addInitScript(() => {
    try {
      localStorage.setItem('navVisible', 'true');
    } catch {
      /* a sandboxed frame: it is shown nothing of the user's */
    }
  });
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

export async function close(...sessions: Session[]) {
  for (const s of sessions) {
    await s.api.dispose().catch(() => undefined);
    await s.context.close().catch(() => undefined);
  }
}

/** The app did not crash: no uncaught page error and the React root still has content. */
export async function expectAlive(s: Session) {
  expect(s.errors, `${s.who} page errors`).toEqual([]);
  const rootChildren = await s.page.locator('#root > *').count();
  expect(rootChildren, `${s.who} app root is blank`).toBeGreaterThan(0);
  await expect(s.page.getByText('Something went wrong', { exact: false })).toHaveCount(0);
}

/** Make Alex and the other user accepted contacts, through the API; idempotent. A child's side is
 *  answered by its guardian. */
export async function befriend(a: Session, b: Session, relation = 'family') {
  const contacts = await (await a.api.get('/api/social/contacts')).json();
  if (Array.isArray(contacts) && contacts.some((c: { userId: string }) => c.userId === b.userId)) {
    return;
  }
  const sent = await a.api.post('/api/social/contacts/requests', {
    data: { to: USERS[b.who].email, relation },
  });
  expect([200, 201, 409]).toContain(sent.status());
  const pending = await (await b.api.get('/api/social/contacts/requests')).json();
  const incoming = (pending.incoming ?? []).find(
    (r: { from: { userId: string } }) => r.from.userId === a.userId,
  );
  if (incoming) {
    const ok = await b.api.post(`/api/social/contacts/requests/${incoming.requestId}`, {
      data: { accept: true },
    });
    expect(ok.ok()).toBeTruthy();
    return;
  }
  /* A child's role does not answer requests: they reach its guardian, Alex, who answers for it. */
  const { api: guardian, userId: alexId } = await apiAs('alex');
  try {
    const set = await guardian.put(`/api/assistant/family/${b.userId}/guardianship`, {
      data: { guardians: [alexId], ageBand: 'child8' },
    });
    expect(set.ok(), `guardianship ${set.status()}`).toBeTruthy();
    const listed = await (await guardian.get('/api/social/contacts/requests')).json();
    const forKid = (listed.incoming ?? []).find(
      (r: { from: { userId: string }; forKid?: string }) =>
        r.forKid === b.userId && r.from.userId === a.userId,
    );
    if (forKid) {
      const ok = await guardian.post(`/api/social/contacts/requests/${forKid.requestId}`, {
        data: { accept: true, forKid: b.userId },
      });
      expect(ok.ok()).toBeTruthy();
    }
  } finally {
    await guardian.dispose();
  }
}

export function conversationId(page: Page): string {
  const m = page.url().match(/\/c\/([^/?#]+)/);
  if (!m || m[1] === 'new') {
    throw new Error(`no conversation in ${page.url()}`);
  }
  return m[1];
}

export async function newChat(page: Page) {
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
}

export async function send(page: Page, text: string) {
  const input = page.getByTestId('text-input');
  await input.click();
  await input.fill('');
  await input.fill(text);
  await page.getByTestId('send-button').click();
}

/** The chat a file names, as an earlier spec left it: '' when there is none. */
export function storedChatId(file: string): string {
  if (!fs.existsSync(file)) {
    return '';
  }
  try {
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as { id?: string }).id ?? '';
  } catch {
    return '';
  }
}

/**
 * The letibot chat the shot specs judge, built once per report dir and named in `file`: a long
 * mixed turn (thoughts, reads, edits with diffs, pictures), a recovered turn of harness notes that
 * `notes()` re-reads, and a live reply carrying notes in its text. Whichever spec runs first builds
 * it; the mock's head is reset before, so the caller seeds its surroundings after.
 */
export async function ensureSessionChat(
  browser: Browser,
  mock: APIRequestContext,
  file: string,
  notes: () => unknown[],
): Promise<string> {
  const stored = storedChatId(file);
  if (stored) {
    return stored;
  }
  await mock.post('/_mock/head/reset');
  const { api } = await apiAs('alex');
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  let chatId = '';
  try {
    await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEED_SEAT)}`);
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await send(s.page, 'e2e-mixed-turn change the port');
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    chatId = conversationId(s.page);
    await waitForAnswer(s, chatId, 'Done: three files changed.');
    await send(s.page, 'e2e-old-deadline what is pending');
    await waitForAnswer(s, chatId, 'no turn end before').catch(() => undefined);
    await mock.post('/_mock/head/history', { data: { [SEED_SEAT]: notes() } });
    await mock.post('/_mock/head/status', { data: { [SEED_SEAT]: { state: 'idle' } } });
    await s.page.goto(`/c/${chatId}`);
    await expect(
      s.page.locator('[data-note="true"], [data-testid="background-group"]').first(),
    ).toBeVisible({ timeout: 30_000 });
    await mock.post('/_mock/head/history', { data: { [SEED_SEAT]: [] } });
    /* The notes a live reply carries in its text, as a session relays them. */
    await send(s.page, 'e2e-live-notes what changed');
    await waitForAnswer(s, chatId, '114 passed');
    const titled = await api.post('/api/convos/update', {
      data: { arg: { conversationId: chatId, title: 'touch image tests' } },
    });
    expect(titled.ok(), `title the chat: ${titled.status()}`).toBeTruthy();
  } finally {
    await close(s);
    await api.dispose();
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id: chatId }));
  return chatId;
}

/** Poll the saved messages of a chat until an answer contains `text` (default: any answer). */
export async function waitForAnswer(s: Session, id: string, text = '', timeout = 60_000) {
  await expect
    .poll(
      async () => {
        const res = await s.api.get(`/api/messages/${id}`);
        const list = res.ok() ? await res.json() : [];
        return (
          Array.isArray(list) &&
          list.some(
            (m: {
              isCreatedByUser?: boolean;
              text?: string;
              content?: unknown;
              unfinished?: boolean;
            }) =>
              !m.isCreatedByUser &&
              !m.unfinished &&
              JSON.stringify([m.text ?? '', m.content ?? '']).includes(text),
          )
        );
      },
      { timeout, message: `answer containing "${text}" saved` },
    )
    .toBe(true);
}

/**
 * Start a chat with one message, wait for its answer in the database, then open the chat fresh.
 * The live rendering of a turn is checked by 00-first-turn; other specs start past it.
 */
export async function startChat(
  s: Session,
  text: string,
  options: { url?: string; until?: string } = {},
): Promise<string> {
  await s.page.goto(options.url ?? '/c/new');
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, text);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, options.until ?? '');
  await openChat(s, id);
  return id;
}

/**
 * Waits for the landing title to finish typing itself in, so a shot never catches it half drawn.
 * A page without the title returns at once; a title still moving after the timeout is shot as is.
 */
export async function landingSettled(page: Page, timeout = 5_000) {
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll<HTMLElement>('.split-parent .will-change-transform')].every(
          (el) => {
            const style = getComputedStyle(el);
            return (
              Number(style.opacity) >= 0.999 &&
              (style.transform === 'none' || style.transform === 'matrix(1, 0, 0, 1, 0, 0)')
            );
          },
        ),
      undefined,
      { timeout, polling: 100 },
    )
    .catch(() => undefined);
}

export function messageBodies(page: Page) {
  return page.locator('[data-testid="message-body"]');
}

/** The one notice component says where it stands, so a spec asks for the placement it means. */
export function pinnedNotice(page: Page) {
  return page.locator('[data-testid="notice"][data-placement="pinned"]');
}

/** The notices in the turn, oldest first — the history, as the reader meets it. */
export function inlineNotices(page: Page) {
  return messageBodies(page).locator('[data-testid="notice"][data-placement="inline"]');
}

/** Invite through the API (UI invites have their own spec). */
export async function invite(owner: Session, convoId: string, member: Session) {
  const res = await owner.api.post(`/api/social/conversations/${convoId}/members`, {
    data: { userId: member.userId },
  });
  expect(res.ok(), `invite: ${res.status()} ${await res.text()}`).toBeTruthy();
}

/** A PNG made in the test, for uploads: a colour field with a diagonal band. */
export function testPng(
  width = 64,
  height = 48,
  rgb: [number, number, number] = [220, 60, 90],
): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      const band = Math.abs(x - Math.floor((y * width) / height)) < 6;
      row[1 + x * 3] = band ? 255 : rgb[0];
      row[2 + x * 3] = band ? 255 : rgb[1];
      row[3 + x * 3] = band ? 255 : rgb[2];
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Wait until some message body contains `text`. */
export async function expectMessage(page: Page, text: string | RegExp, timeout = 30_000) {
  await expect(messageBodies(page).filter({ hasText: text }).first()).toBeVisible({ timeout });
}

/** Alex's chat with one answered turn, shared with `member` through the API. */
export async function sharedChat(owner: Session, member: Session, opener: string): Promise<string> {
  await befriend(owner, member);
  const id = await startChat(owner, opener);
  await expectMessage(owner.page, 'Mock reply:');
  await invite(owner, id, member);
  return id;
}

/**
 * Open every folded tool group on the page. A run of consecutive calls sits in one folded group,
 * and nothing inside it is mounted until the group's own header button is pressed. A chat is ready
 * for it once any tool surface is on the page: a group or an ungrouped row.
 */
export async function openToolGroups(page: Page) {
  await expect
    .poll(
      async () =>
        (await page.locator('[data-fold-root]').count()) +
        (await page.getByTestId('tool-call').count()),
      { timeout: 20_000, message: 'a tool group or row is on the page' },
    )
    .toBeGreaterThan(0);
  for (let index = 0; ; index += 1) {
    const groups = page.locator('[data-fold-root]');
    if (index >= (await groups.count())) {
      return;
    }
    const button = groups.nth(index).locator('button').first();
    if ((await button.getAttribute('aria-expanded')) === 'false') {
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
    }
  }
}

/** Open a chat; `live` waits until its live event stream is connected. */
export async function openChat(s: Session, id: string, live = false) {
  const events = live
    ? s.page.waitForResponse((r) => r.url().includes(`/api/convos/${id}/events`), {
        timeout: 20_000,
      })
    : null;
  await s.page.goto(`/c/${id}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await events;
}

/** Type like a person, so typing events and mention popovers fire. */
export async function typeText(page: Page, text: string) {
  const input = page.getByTestId('text-input');
  await input.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await input.pressSequentially(text, { delay: 15 });
}

/** Type a message, close any popover, send. */
export async function typeAndSend(page: Page, text: string) {
  await typeText(page, text);
  await page.keyboard.press('Escape');
  await page.getByTestId('send-button').click();
}

/** Count distinct colours in an element's screenshot, decoded in the page. */
export async function distinctColours(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const seen = new Set<number>();
    for (let i = 0; i < data.length; i += 4 * 7) {
      seen.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    }
    return seen.size;
  }, png.toString('base64'));
}

export async function agentId(s: Session, name: string): Promise<string> {
  const res = await s.api.get(`/api/agents?search=${encodeURIComponent(name)}&limit=10`);
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  const list = body.data ?? body;
  const found = list.find((a: { name: string }) => a.name === name);
  expect(found, `agent ${name} visible to ${s.who}`).toBeTruthy();
  return found.id;
}

/** A one-finger horizontal swipe through CDP touch events (page.touchscreen only taps). */
export async function swipe(page: Page, selector: string, dx: number) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) {
    throw new Error(`nothing to swipe at ${selector}`);
  }
  const cdp = await page.context().newCDPSession(page);
  const y = box.y + box.height / 2;
  const x0 = box.x + box.width / 2 - dx / 2;
  const point = (x: number) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(x0) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: point(x0 + (dx * i) / 8),
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/**
 * Wait for an answer containing `until` in the database, then on screen. An answer that is saved
 * but not shown live is a soft failure; the chat is reloaded so the spec can go on.
 */
export async function answerOnScreen(s: Session, id: string, until: string) {
  await waitForAnswer(s, id, until);
  const shown = await messageBodies(s.page)
    .filter({ hasText: until })
    .first()
    .waitFor({ timeout: 8_000 })
    .then(() => true)
    .catch(() => false);
  expect.soft(shown, `${s.who}: saved answer "${until}" shown without a reload`).toBe(true);
  if (!shown) {
    await openChat(s, id);
    await expectMessage(s.page, until);
  }
}

/**
 * A prompt saved with nothing after it: what a turn lost between its save and its answer leaves
 * behind. Stored through the messages route, under the chat's newest message.
 */
export async function strandPrompt(s: Session, id: string, text: string): Promise<string> {
  const res = await s.api.get(`/api/messages/${id}`);
  const list: { messageId: string; createdAt?: string; endpoint?: string; model?: string }[] =
    res.ok() ? await res.json() : [];
  const newest = [...list].sort((a, b) =>
    String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')),
  )[list.length - 1];
  const messageId = randomUUID();
  const saved = await s.api.post(`/api/messages/${id}`, {
    data: {
      messageId,
      parentMessageId: newest?.messageId ?? '00000000-0000-0000-0000-000000000000',
      conversationId: id,
      isCreatedByUser: true,
      sender: 'User',
      text,
    },
  });
  expect(saved.ok(), `strand a prompt: ${saved.status()} ${await saved.text()}`).toBeTruthy();
  return messageId;
}

/**
 * Lengthen a chat with `turns` stored prompt/answer pairs under its newest message, each answer
 * a few paragraphs long, so the chat scrolls well past one screen. Answers keep the chat's
 * endpoint and model. Returns the answers' message ids, oldest first.
 */
export async function lengthenChat(s: Session, id: string, turns: number): Promise<string[]> {
  const res = await s.api.get(`/api/messages/${id}`);
  const list: {
    messageId: string;
    createdAt?: string;
    endpoint?: string;
    model?: string;
    sender?: string;
    isCreatedByUser?: boolean;
  }[] = res.ok() ? await res.json() : [];
  const sorted = [...list].sort((a, b) =>
    String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')),
  );
  const answer = [...sorted].reverse().find((m) => !m.isCreatedByUser);
  let parent = sorted[sorted.length - 1]?.messageId ?? '00000000-0000-0000-0000-000000000000';
  const answers: string[] = [];
  const paragraph = (n: number) =>
    `Turn ${n}: the notes were read again and the parts that changed were written down. `.repeat(6);
  for (let n = 1; n <= turns; n++) {
    for (const user of [true, false]) {
      const messageId = randomUUID();
      const saved = await s.api.post(`/api/messages/${id}`, {
        data: {
          messageId,
          parentMessageId: parent,
          conversationId: id,
          isCreatedByUser: user,
          sender: user ? 'User' : (answer?.sender ?? 'letibot'),
          ...(user ? {} : { endpoint: answer?.endpoint, model: answer?.model }),
          text: user ? `Question ${n}` : [paragraph(n), paragraph(n), paragraph(n)].join('\n\n'),
        },
      });
      expect(saved.ok(), `lengthen chat: ${saved.status()}`).toBeTruthy();
      parent = messageId;
      if (!user) {
        answers.push(messageId);
      }
    }
  }
  return answers;
}

/**
 * The card dock opened to its full card: a card arrives folded to one line unless it answers the
 * person's own send, and one tap on that line opens it.
 */
export async function unfoldDock(page: Page, timeout = 30_000) {
  const dock = page.getByTestId('card-dock');
  await expect(dock).toBeVisible({ timeout });
  if ((await dock.getAttribute('data-collapsed')) === 'true') {
    await page.getByTestId('card-expand').click();
    await expect(dock).not.toHaveAttribute('data-collapsed', 'true');
  }
}

/** Open a sidebar panel the account menu holds (personas, prompts, skills, builders). */
export async function openMenuPanel(page: Page, id: string) {
  await page.getByTestId('nav-user').filter({ visible: true }).first().click();
  await page.getByTestId(`nav-menu-panel-${id}`).click();
}
