import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, APIResponse, Browser, Locator, Page } from '@playwright/test';
import {
  apiAs,
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  PASSWORD,
  send,
  USERS,
  waitForAnswer,
} from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Media a letibot tool made: a picture, a model, a clip and a file under the tool row, each brought
 * by the fork's media route with the user's own head-api key. Two chats replay head-api's own
 * completion goldens, so what the page shows is read off the golden; two more are the mock's own
 * fences: three pictures of three shapes behind a long text (nothing is fetched until the row is on
 * screen), and a file to download beside three refusals. Every surface then goes through the reflow
 * gate at every viewport in both themes, each pairing its own test.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const FIXTURES = path.resolve(__dirname, '../../staging/mock/fixtures/head_api');
/** The head-api key the spec stores for Alex: the one value the browser must never come to hold. */
const USER_KEY = 'e2e-token';
/** The route the fork answers media on; the browser asks it, never head-api itself. */
const MEDIA_ROUTE = '/api/letibot/media/';

const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

type Item = {
  id: string;
  kind: 'image' | 'model' | 'video' | 'file';
  mime: string;
  name: string;
  bytes?: number;
  width?: number;
  height?: number;
};
type Media = { version: number; call_id: string; items: Item[] };
type Golden = { marker: string; content: string; media: Media[] };

/** The id head-api derives for an item: `m-` and the front of a SHA-256 over the session, the call
 *  and the slot. The mock builds it the same way, so the page can be asked for it by name. */
function mediaId(session: string, callId: string, slot: number): string {
  return (
    'm-' +
    crypto.createHash('sha256').update(`${session}:${callId}:${slot}`).digest('hex').slice(0, 24)
  );
}

/** One `data:` line of a golden as its event. The placeholders are filled first: a golden's
 *  `created` stands unquoted, so the line is not JSON until it has one. */
function goldenEvent(line: string): { delta: { content?: string } } {
  const json = line
    .slice(6)
    .replace('"created":<created>', '"created":0')
    .replace(/<[^>]+>/g, 'x');
  return JSON.parse(json).choices[0];
}

/** The golden's message with its media fences parsed and their items named as head-api names them. */
function golden(marker: string, name: string): Golden {
  const body = fs.readFileSync(path.join(FIXTURES, name), 'utf8');
  const content = body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map((line) => goldenEvent(line).delta.content ?? '')
    .join('');
  const media = [...content.matchAll(/```letibot-media\n([\s\S]*?)\n```/g)].map((match) => {
    const fence = JSON.parse(match[1]) as Media;
    return {
      ...fence,
      items: fence.items.map((item, slot) => ({
        ...item,
        id: mediaId(SESSION, fence.call_id, slot),
      })),
    };
  });
  return { marker, content, media };
}

const GOLDENS = {
  image: golden('e2e-media-image', 'completion-tool-media-image.sse'),
  files: golden('e2e-media-files', 'completion-tool-media-file.sse'),
};

/** What the mock builds for `e2e-media-pictures` and `e2e-media-errors`, in server.py's words. */
const PICTURES = {
  call: 'call_screen_shots',
  items: [
    { name: 'wide-shot.png', width: 480, height: 300 },
    { name: 'square-shot.png', width: 240, height: 240 },
    { name: 'tall-shot.png' },
  ],
};
const ERRORS = {
  call: 'call_make_report',
  file: { name: 'report.pdf', bytes: 18432 },
  refusals: [
    {
      name: 'outside-shot.png',
      code: 'outside_workspace',
      reason: "the file is outside the session's workspace",
    },
    { name: 'gone-clip.mp4', code: 'no_media', reason: 'it is no longer available' },
    { name: 'huge-take.mp4', code: 'too_large', reason: 'it is larger than 64 MiB' },
  ],
};

const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const dock = (page: Page) => page.getByTestId('letibot-card-dock');
const island = (page: Page) => page.getByTestId('letibot-card-island');
const chatLayers = (page: Page) => [header(page), island(page), dock(page), composer(page)];
/** A file name may cut to an ellipsis inside its row; the row keeps the name's end in a tooltip. */
const cutNames = (page: Page) => [
  page.locator('[data-testid="letibot-media-file"] span.truncate'),
  page.locator('[data-testid="letibot-media-error"] span.truncate'),
];

/** Reset the mock's seeded state: no open card on any seat, the default tool fence and seat list. */
async function reset(mock: APIRequestContext) {
  const res = await mock.post('/_mock/head/reset');
  expect(res.ok(), `mock reset: ${res.status()}`).toBeTruthy();
}

type Seats = { image: string; files: string; pictures: string; errors: string };

type Feature = {
  /** The shot directory and the test's first word. */
  id: string;
  chat: keyof Seats;
  /** What the page does once the chat is open. */
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
};

/** The row's items all on screen: every picture and clip decoded, every refusal said. */
async function settle(page: Page, which: 'first' | 'last' = 'first') {
  const rows = page.getByTestId('letibot-tool-media');
  const row = which === 'first' ? rows.first() : rows.last();
  await row.scrollIntoViewIfNeeded();
  await expect(row.first()).toBeVisible();
  // The row's own items, not the chat's first: the row settled last is often the second one, and
  // the row above it stays out of view on purpose.
  await expect(row.getByTestId('letibot-media').first()).toHaveAttribute('data-in-view', 'true');
  await expect(row.locator('[data-status="loading"]')).toHaveCount(0, { timeout: 30_000 });
  const images = row.locator('[data-testid="letibot-media-image"] img');
  for (const img of await images.all()) {
    await expect(img).toHaveJSProperty('complete', true, { timeout: 30_000 });
  }
  const videos = row.locator('[data-testid="letibot-media-video"] video');
  for (const video of await videos.all()) {
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(1);
  }
}

/** The model in its 3D viewer. Its bytes are fetched only once the row is on screen, and the
 *  viewer card mounts only once they are there: the row is scrolled to first, then the card is
 *  waited for drawn, as 10-stl waits for an attachment's. */
async function settleStl(page: Page) {
  const model = page.getByTestId('letibot-media-model').first();
  await model.scrollIntoViewIfNeeded();
  await expect(model).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  const card = page.getByTestId('stl-card').first();
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByTestId('stl-viewer').locator('canvas')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
}

const FEATURES: Feature[] = [
  {
    id: 'media-image',
    chat: 'image',
    arrange: (page) => settle(page),
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
  },
  {
    id: 'media-pictures',
    chat: 'pictures',
    arrange: (page) => settle(page),
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
  },
  {
    id: 'media-stl',
    chat: 'files',
    arrange: settleStl,
    surface: (page) => page.getByTestId('stl-card').first(),
  },
  {
    id: 'media-video',
    chat: 'files',
    arrange: (page) => settle(page, 'last'),
    surface: (page) => page.getByTestId('letibot-tool-media').last(),
  },
  {
    id: 'media-files',
    chat: 'errors',
    arrange: (page) => settle(page),
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
  },
];

/** A browser context logged in through the form, in `theme`, with the sidebar as that width starts. */
async function openAt(
  browser: Browser,
  who: Who,
  viewport: { width: number; height: number },
  theme: Theme,
) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ nav, theme: chosen }) => {
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
    },
    { nav: String(viewport.width >= 768), theme },
  );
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

const letibotKey = async (api: APIRequestContext) => {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: USER_KEY }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
};

/** A letibot chat on the default seat, renamed so its header shows a readable title. */
async function letibotChat(
  s: Session,
  title: string,
  opener: string,
  until: string,
): Promise<string> {
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, opener);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, until);
  const renamed = await s.api.post('/api/convos/update', {
    data: { arg: { conversationId: id, title } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()}`).toBeTruthy();
  return id;
}

/** The chats survive worker restarts through this file: a failing test starts the next worker. */
const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'tool-media-seats.json');
let seats: Seats | null = null;

test.beforeAll(async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as Seats) ?? null)
    : null;
  const existing: APIResponse[] = saved
    ? await Promise.all(
        [saved.image, saved.files, saved.pictures, saved.errors].map((id) =>
          api.get(`/api/convos/${id}`),
        ),
      )
    : [];
  if (saved && existing.length === 4 && existing.every((res) => res.ok())) {
    seats = saved;
    return;
  }
  await letibotKey(api);
  const made = {} as Seats;
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');

  await reset(mock);
  made.image = await letibotChat(s, 'media image e2e', GOLDENS.image.marker, 'done-marker');
  made.files = await letibotChat(s, 'media files e2e', GOLDENS.files.marker, 'Files changed');
  made.pictures = await letibotChat(
    s,
    'media pictures e2e',
    'e2e-media-pictures',
    'Paragraph 30 of the notes',
  );
  made.errors = await letibotChat(s, 'media errors e2e', 'e2e-media-errors', 'report.pdf written');

  await reset(mock);
  seats = made;
  fs.writeFileSync(SEATS_FILE, JSON.stringify(seats));
  await close(s);
});

/** Every answer the fork's media route gave the page: its url, status, type and bytes. */
type Served = { url: string; status: number; type: string; length: number; cache: string };

function watchMedia(page: Page): { served: Served[]; seen: string[] } {
  const served: Served[] = [];
  const seen: string[] = [];
  page.on('request', (req) => seen.push(req.url()));
  page.on('response', async (res) => {
    const url = res.url();
    seen.push(url, JSON.stringify(res.headers()));
    if (!url.includes(MEDIA_ROUTE)) {
      return;
    }
    const body = await res.body().catch(() => Buffer.alloc(0));
    served.push({
      url: new URL(url).pathname,
      status: res.status(),
      type: res.headers()['content-type'] ?? '',
      length: body.length,
      cache: res.headers()['cache-control'] ?? '',
    });
  });
  return { served, seen };
}

/** The mock's log: every media read it took since `since` (epoch seconds), with the bearer it came
 *  under. The log is shared by every test on the stack, so each reads only its own span. */
async function mockReads(mock: APIRequestContext, since: number) {
  const res = await mock.get('/_log');
  expect(res.ok()).toBeTruthy();
  const log = (await res.json()) as { t: number; path: string; bearer?: string }[];
  return log.filter(
    (entry) => entry.t >= since && /\/head\/v1\/sessions\/[^/]+\/media\//.test(entry.path),
  );
}

const mediaRouteUrl = (id: string) =>
  new URL(`${MEDIA_ROUTE}${id}?endpoint=letibot&model=${encodeURIComponent(SESSION)}`, 'http://x')
    .pathname;

test('the image golden: a thumbnail under the tool row, brought by the fork under the user own key', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex');
  const watch = watchMedia(s.page);
  const since = Date.now() / 1000;
  try {
    await openChat(s, seats!.image);
    const tool = s.page.getByTestId('letibot-tool');
    await expect(tool).toHaveCount(1);
    await expect(tool).toHaveAttribute('data-outcome', 'ok');
    const row = s.page.getByTestId('letibot-tool-media');
    const [fence] = GOLDENS.image.media;
    const [item] = fence.items;
    await expect(row.getByTestId('letibot-media')).toHaveAttribute('data-call-id', fence.call_id);

    // The thumbnail keeps the picture's shape before the bytes land, then shows them.
    const thumb = row.getByTestId('letibot-media-image');
    await expect(thumb).toHaveAttribute('data-media-id', item.id);
    await expect(thumb).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    const img = thumb.locator('img');
    await expect(img).toHaveAttribute('width', String(item.width));
    await expect(img).toHaveAttribute('height', String(item.height));
    await expect
      .poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBe(item.width);
    expect(await img.getAttribute('src')).toMatch(/^blob:/);

    // The browser asked the fork, the fork asked head-api with the stored key, and the answer is
    // the picture: its own type, as many bytes as the fence measured, and uncached.
    expect(watch.served.map((entry) => [entry.url, entry.status, entry.type])).toEqual([
      [mediaRouteUrl(item.id), 200, 'image/png'],
    ]);
    expect(watch.served[0].length).toBe(item.bytes);
    expect(watch.served[0].cache).toBe('no-store');
    const reads = await mockReads(mock, since);
    expect(reads.map((entry) => [entry.path, entry.bearer])).toEqual([
      [`/head/v1/sessions/${encodeURIComponent(SESSION)}/media/${item.id}`, USER_KEY],
    ]);

    // The key reached the browser nowhere: no url, no answer header.
    expect(watch.seen.join('\n')).not.toContain(USER_KEY);
    const stored = await s.page.evaluate(() =>
      JSON.stringify([
        Object.entries(localStorage),
        Object.entries(sessionStorage),
        document.cookie,
      ]),
    );
    expect(stored).not.toContain(USER_KEY);

    // The thumbnail opens the gallery over the picture; Escape closes it.
    await thumb.click();
    const dialog = s.page.getByTestId('dialog-image-surface');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('img').first()).toHaveJSProperty('naturalWidth', item.width);
    await s.page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // The contract's JSON and its readable fallback are drawn once, never as text.
    const bodies = s.page.locator('[data-testid="message-body"]');
    await expect(bodies.filter({ hasText: '```letibot-media' })).toHaveCount(0);
    await expect(bodies.filter({ hasText: '> media:' })).toHaveCount(0);
    await expect(s.page.getByTestId('letibot-status').last()).toHaveAttribute(
      'data-status',
      'done',
    );
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('nothing is fetched until the row is on screen, and the row keeps its shape when it loads', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  const watch = watchMedia(s.page);
  const since = Date.now() / 1000;
  try {
    await openChat(s, seats!.pictures);
    const row = s.page.getByTestId('letibot-tool-media').first();
    await expect(row).toBeVisible();
    await expect(row.getByTestId('letibot-media')).toHaveAttribute('data-in-view', 'false');
    await s.page.waitForTimeout(800);

    // Off screen: asked for nothing, and every box is already the picture's own shape.
    expect(watch.served).toEqual([]);
    expect(await mockReads(mock, since)).toEqual([]);
    const thumbs = row.getByTestId('letibot-media-image');
    await expect(thumbs).toHaveCount(3);
    for (const thumb of await thumbs.all()) {
      await expect(thumb).toHaveAttribute('data-status', 'idle');
      await expect(thumb).toHaveAttribute('aria-disabled', 'true');
    }
    const boxesBefore = await thumbs.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      }),
    );
    // 160px tall each: the wide one 480:300, the square one square, and the one with no shape a
    // square. The 1px border is inside the box, so the wide one measures 255, not 256.
    expect(boxesBefore).toEqual([
      [255, 160],
      [160, 160],
      [160, 160],
    ]);
    const rowBefore = (await row.boundingBox())!.height;

    // On screen: each picture is asked for by its own id, and lands inside the box it reserved.
    await row.scrollIntoViewIfNeeded();
    await expect(row.getByTestId('letibot-media')).toHaveAttribute('data-in-view', 'true');
    for (const thumb of await thumbs.all()) {
      await expect(thumb).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    }
    const ids = PICTURES.items.map((_, slot) => mediaId(SESSION, PICTURES.call, slot));
    expect(watch.served.map((entry) => entry.url.slice(MEDIA_ROUTE.length)).sort()).toEqual(
      [...ids].sort(),
    );
    const sizes = await thumbs.evaluateAll((els) =>
      els.map((el) => {
        const img = el.querySelector('img') as HTMLImageElement;
        return [img.naturalWidth, img.naturalHeight];
      }),
    );
    expect(sizes).toEqual([
      [PICTURES.items[0].width, PICTURES.items[0].height],
      [PICTURES.items[1].width, PICTURES.items[1].height],
      [270, 480],
    ]);
    const boxesAfter = await thumbs.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      }),
    );
    expect(boxesAfter).toEqual(boxesBefore);
    expect(Math.abs((await row.boundingBox())!.height - rowBefore)).toBeLessThanOrEqual(1);
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('the file golden: the STL in the 3D viewer, the clip in the browser player, the files it changed', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  const watch = watchMedia(s.page);
  const since = Date.now() / 1000;
  try {
    await openChat(s, seats!.files);
    const tools = s.page.getByTestId('letibot-tool');
    await expect(tools).toHaveCount(2);
    const rows = s.page.getByTestId('letibot-tool-media');
    await expect(rows).toHaveCount(2);
    expect(
      await rows.evaluateAll((els) =>
        els.map((el) =>
          el.querySelector('[data-testid="letibot-media"]')?.getAttribute('data-call-id'),
        ),
      ),
    ).toEqual(GOLDENS.files.media.map((fence) => fence.call_id));

    // The model: the viewer card reads the item's bytes and draws them.
    const [stl] = GOLDENS.files.media[0].items;
    const model = rows.nth(0).getByTestId('letibot-media-model');
    await expect(model).toHaveAttribute('data-media-id', stl.id);
    await settleStl(s.page);
    await expect(s.page.getByTestId('stl-card')).toContainText('cube.stl');
    await expect(s.page.getByTestId('stl-triangles')).toContainText('1');

    // The clip: a native player with its controls, fed from the fork's route.
    const [clip] = GOLDENS.files.media[1].items;
    const videoBox = rows.nth(1).getByTestId('letibot-media-video');
    await videoBox.scrollIntoViewIfNeeded();
    await expect(videoBox).toHaveAttribute('data-media-id', clip.id);
    await expect(videoBox).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
    const player = videoBox.locator('video');
    await expect(player).toHaveAttribute('controls', '');
    await expect(player).toHaveAttribute('src', /^blob:/);
    await expect
      .poll(() => player.evaluate((el) => (el as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(1);
    expect(
      await player.evaluate((el) => [
        (el as HTMLVideoElement).videoWidth,
        (el as HTMLVideoElement).videoHeight,
      ]),
    ).toEqual([160, 90]);

    // Both reads went the fork's way, under the item's own type; the fence said 29 bytes but the
    // file the route answers is the clip itself. The clip's row is on screen when the chat opens
    // and the STL's is not, so which answer lands first is the reader's, not the page's.
    const byId = new Map(watch.served.map((entry) => [entry.url.slice(MEDIA_ROUTE.length), entry]));
    expect([...byId.keys()].sort()).toEqual([clip.id, stl.id].sort());
    expect([byId.get(stl.id)?.status, byId.get(stl.id)?.type]).toEqual([200, 'model/stl']);
    expect([byId.get(clip.id)?.status, byId.get(clip.id)?.type]).toEqual([200, 'video/mp4']);
    expect(byId.get(stl.id)?.length).toBe(stl.bytes);
    const reads = await mockReads(mock, since);
    // The mock's log keeps the bearer without its scheme word.
    expect(reads.map((entry) => entry.bearer)).toEqual([USER_KEY, USER_KEY]);
    expect(watch.seen.join('\n')).not.toContain(USER_KEY);

    // The turn's changes are still the diff cards and the files summary they always were.
    await expect(s.page.getByTestId('letibot-diff')).toHaveCount(2);
    const summary = s.page.getByTestId('letibot-file-row');
    await summary.last().scrollIntoViewIfNeeded();
    await expect(summary).toHaveText([/cube\.stl/, /clip\.mp4/]);
    await expect(s.page.getByTestId('letibot-files')).toContainText('Files changed this turn');
    const bodies = s.page.locator('[data-testid="message-body"]');
    await expect(bodies.filter({ hasText: '```letibot-media' })).toHaveCount(0);
    await expect(s.page.getByTestId('letibot-status').last()).toHaveAttribute(
      'data-status',
      'done',
    );
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

test('a file is a named row with its size in words that downloads on ask; a refused item is one quiet line', async ({
  browser,
}) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  const watch = watchMedia(s.page);
  const since = Date.now() / 1000;
  try {
    await openChat(s, seats!.errors);
    const row = s.page.getByTestId('letibot-tool-media').first();
    await row.scrollIntoViewIfNeeded();
    const fileId = mediaId(SESSION, ERRORS.call, 0);
    const file = s.page.getByTestId('letibot-media-file');
    await expect(file).toHaveAttribute('data-media-id', fileId);
    await expect(file).toHaveAttribute('data-kind', 'file');
    await expect(file.getByText('report.pdf')).toBeVisible();
    await expect(file.getByTestId('letibot-media-size')).toHaveText('18 KiB');
    await expect(file.locator('img, video')).toHaveCount(0);

    // The three refusals: each one quiet line naming the item and the reason, by its code, and
    // nothing broken in its place. The statuses are head-api's own, relayed.
    const lines = s.page.getByTestId('letibot-media-error');
    await expect(lines).toHaveCount(3);
    for (const [index, refusal] of ERRORS.refusals.entries()) {
      const line = lines.nth(index);
      await expect(line).toHaveAttribute('data-code', refusal.code);
      await line.scrollIntoViewIfNeeded();
      await expect(line).toContainText(`${refusal.name} · not shown: ${refusal.reason}`);
      // The head's own sentence is in the tooltip, not on the line.
      await expect(line).not.toContainText('head-api');
    }
    await expect(row.locator('img, video')).toHaveCount(0);
    expect(watch.served.map((entry) => entry.status).sort()).toEqual([403, 404, 413]);
    // The route's refusals are uncached too.
    expect(watch.served.every((entry) => entry.cache === 'no-store')).toBe(true);

    // Nothing was read for the file until the download was asked for; then the PDF arrives under
    // its own name, whole.
    const fileIdReads = (await mockReads(mock, since)).filter((entry) =>
      entry.path.endsWith(fileId),
    );
    expect(fileIdReads).toEqual([]);
    const [download] = await Promise.all([
      s.page.waitForEvent('download'),
      file.getByRole('button', { name: 'Download report.pdf' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('report.pdf');
    const saved = fs.readFileSync((await download.path())!, 'utf8');
    expect(saved.startsWith('%PDF-')).toBe(true);
    expect(saved.length).toBe(597);
    await expect(file.getByTestId('letibot-media-error')).toHaveCount(0);
    expect(watch.seen.join('\n')).not.toContain(USER_KEY);
    await expectAlive(s);
  } finally {
    await mock.dispose();
    await close(s);
  }
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const feature of FEATURES) {
      for (const theme of THEMES) {
        test(`${feature.id} ${theme}`, async ({ browser }, testInfo) => {
          const mock = await pwRequest.newContext({ baseURL: MOCK });
          await reset(mock);
          const s = await openAt(browser, 'alex', { width, height }, theme);
          try {
            await openChat(s, seats![feature.chat]);
            if (feature.arrange) {
              await feature.arrange(s.page);
            }
            const surface = feature.surface(s.page);
            await surface
              .first()
              .scrollIntoViewIfNeeded()
              .catch(() => surface.first().scrollIntoViewIfNeeded());
            await shoot(s.page, feature.id, feature.id, testInfo);
            await checkReflow(s.page, {
              feature: feature.id,
              surface,
              layers: chatLayers(s.page),
              allowEllipsis: cutNames(s.page),
            });
          } finally {
            await close(s);
            await mock.dispose();
          }
        });
      }
    }
  });
}
