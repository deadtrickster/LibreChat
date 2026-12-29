import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  close,
  conversationId,
  messageBodies,
  open,
  send,
  testPng,
  viewports,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * Operator reports from the phone app. Pictures attached in a dm and pictures shared from the
 * gallery reach their composer: the page side of the Android shell's attach (its pickers and its
 * paste into the composer it opens). A seat row in the rooms list opens its dm from anywhere on
 * it. A room line in a reply sits as close to the text under it as to the text over it, on a
 * phone as on a desktop. A long file name in a
 * diff card's header gives way before the counts and the "outside" chip.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const SEAT = 'letibot@box1';
const SHOTS =
  process.env.E2E_SHOTS_DIR ?? path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'app-attach');
const CHATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'app-attach-chats.json');
const DEADLINE = "no turn end before the stream's deadline";
/** A note line sits as close under the text it follows as over the text after it, and no further
 *  than a paragraph's 8px from either. */
const NOTE_GAP_MAX = 8;
const NOTE_GAP_SKEW = 2;
const WORKSPACE = '/home/alex/projects/app';
const TAP_TARGET = 40;

const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [320, 640],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1280, 800],
  [1920, 1080],
];

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedRooms(s: Session, mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  await letibotKey(s);
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [{ room: 'host', members: 3, lines: [{ text: 'the gate is green', unread: false }] }],
      seats: [
        { name: SEAT, id: 'box1/cc-1', kind: 'external', doing: 'coordinating the fleet' },
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
      ],
    },
  });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

async function roomsPanel(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  if ((page.viewportSize()?.width ?? 1440) <= 768) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    await page.locator('[role^="menuitem"]', { hasText: 'Rooms' }).click();
  } else {
    const button = page.getByTestId('nav-panel-letibot-rooms');
    await expect(button).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await button.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

/** What the Android shell's shim.js does with a shared picture: paste it into the composer on
 *  screen once there is one, a room's before the chat's. */
function shimPaste({ b64, name }: { b64: string; name: string }) {
  const composer = () => {
    const room = document.querySelector<HTMLElement>('[data-testid="letibot-room-input"]');
    if (room && room.offsetParent !== null) {
      return room;
    }
    return document.getElementById('prompt-textarea');
  };
  const started = Date.now();
  const tryNow = () => {
    const box = composer();
    if (!box) {
      if (Date.now() - started < 30_000) {
        setTimeout(tryNow, 300);
      }
      return;
    }
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], name, { type: 'image/png' }));
    box.focus();
    box.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }),
    );
  };
  tryNow();
}

let editChat = '';
let wakeChat = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  if (fs.existsSync(CHATS_FILE)) {
    ({ editChat, wakeChat } = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')) as {
      editChat: string;
      wakeChat: string;
    });
    return;
  }
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex);
    const page = alex.page;

    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, 'e2e-long-edit write it down');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    editChat = conversationId(page);
    await waitForAnswer(alex, editChat, 'nothing of ours is left unmerged');

    /* A reply, a room line delivered to the session, and the reply's next words. */
    const prompt = 'e2e-old-deadline land the viewer branch';
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, prompt);
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    await expect(page.getByText(DEADLINE, { exact: false })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('letibot-reply-recovery')).toHaveAttribute(
      'data-phase',
      'missing',
      { timeout: 30_000 },
    );
    wakeChat = conversationId(page);
    const now = Date.now();
    const at = (seq: number) => now - 60_000 + seq * 1000;
    const history = [
      { seq: 0, kind: 'user', speaker: 'operator', text: prompt },
      { seq: 1, kind: 'assistant', text: 'Asked letibot@staging whether anything is unmerged.' },
      {
        seq: 2,
        kind: 'user',
        speaker: 'agent',
        text: '#9246 [dm] from letibot@staging (external) to you\n> Landed: main is green.',
      },
      { seq: 3, kind: 'assistant', text: 'No action left; main is at the new tip.' },
    ].map((row) => ({ ...row, ts: at(row.seq) }));
    expect((await mock.post('/_mock/head/history', { data: { [SESSION]: history } })).ok()).toBe(
      true,
    );
    const idle = await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } });
    expect(idle.ok()).toBe(true);
    await page.reload();
    await expect(page.getByText('No action left', { exact: false })).toBeVisible({
      timeout: 30_000,
    });
    fs.mkdirSync(path.dirname(CHATS_FILE), { recursive: true });
    fs.writeFileSync(CHATS_FILE, JSON.stringify({ editChat, wakeChat }));
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

for (const [width, height] of [
  [390, 844],
  [844, 390],
  [1280, 800],
] as const) {
  const touch = width < 1024;

  test(`a tap anywhere on a seat row opens its dm ${width}x${height}`, async ({ browser }) => {
    const alex = await open(browser, 'alex', { viewport: { width, height }, hasTouch: touch });
    const mock = await pwRequest.newContext({ baseURL: MOCK });
    try {
      await seedRooms(alex, mock);
      const page = alex.page;
      const panel = await roomsPanel(page);
      const row = panel.locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT}"]`);
      await expect(row).toBeVisible();
      await shot(page, `seat-row-${width}x${height}`);
      /* On the seat's name, well left of the message button. */
      const box = await row.boundingBox();
      expect(box).not.toBeNull();
      const x = (box?.x ?? 0) + 24;
      const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
      if (touch) {
        await page.touchscreen.tap(x, y);
      } else {
        await page.mouse.click(x, y);
      }
      await expect(panel.getByTestId('letibot-room-composer')).toBeVisible();
      await expect(panel.getByTestId('letibot-room-input')).toHaveAttribute(
        'placeholder',
        /letibot/,
      );
      await shot(page, `seat-row-${width}x${height}-dm`);
    } finally {
      await mock.dispose();
      await close(alex);
    }
  });
}

for (const [width, height] of [
  [390, 844],
  [844, 390],
] as const) {
  test(`a picture picked or shared in a dm is sent with the line ${width}x${height}`, async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex', { viewport: { width, height }, hasTouch: true });
    const mock = await pwRequest.newContext({ baseURL: MOCK });
    try {
      await seedRooms(alex, mock);
      const page = alex.page;
      const panel = await roomsPanel(page);
      await panel
        .locator(`[data-testid="letibot-seat-row"][data-seat="${SEAT}"]`)
        .getByTestId('letibot-seat-message')
        .click();
      const composer = panel.getByTestId('letibot-room-composer');
      await expect(composer).toBeVisible();

      /* The picker: what the app's file chooser hands the page. */
      await composer.getByTestId('letibot-room-file').setInputFiles({
        name: 'gallery.png',
        mimeType: 'image/png',
        buffer: testPng(800, 600, [40, 120, 200]),
      });
      /* A share while the dm is open: the shell pastes into the room composer in place. */
      const shared = testPng(640, 480, [200, 80, 40]).toString('base64');
      await page.evaluate(shimPaste, { b64: shared, name: 'shared.png' });
      const ready = composer.locator(
        '[data-testid="letibot-room-pending-picture"][data-state="ready"]',
      );
      await expect(ready).toHaveCount(2, { timeout: 30_000 });
      await shot(page, `dm-attach-${width}x${height}-pending`);

      const posted = page.waitForRequest(
        (r) =>
          r.url().includes('/api/letibot/rooms/') &&
          r.method() === 'POST' &&
          !r.url().includes('/blobs'),
      );
      await composer.getByTestId('letibot-room-input').fill('these two');
      await composer.getByTestId('letibot-room-send').click();
      const body = (await posted).postDataJSON() as { attachments?: { name: string }[] };
      expect(body.attachments?.map((a) => a.name).sort()).toEqual(['gallery.png', 'shared.png']);
      const line = panel.getByTestId('letibot-room-message').last();
      await expect(line.getByTestId('letibot-room-picture')).toHaveCount(2, { timeout: 30_000 });
      await shot(page, `dm-attach-${width}x${height}-sent`);
    } finally {
      await mock.dispose();
      await close(alex);
    }
  });
}

test('a picture shared into the app lands in a new chat composer and stays', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  try {
    const page = alex.page;
    const png = testPng(640, 480, [60, 160, 90]).toString('base64');
    /* The shell loads `c/new?prompt=...` and pastes once the page says it is ready. */
    await page.addInitScript(
      ({ b64, run }) => {
        if (location.pathname === '/c/new' && location.search.includes('e2e-share')) {
          document.addEventListener('DOMContentLoaded', () => {
            new Function('arg', `(${run})(arg)`)({ b64, name: 'shared-photo.png' });
          });
        }
      },
      { b64: png, run: shimPaste.toString() },
    );
    const uploaded = page.waitForResponse(
      (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
    );
    await page.goto(`/c/new?prompt=${encodeURIComponent('e2e-share look at this')}`);
    expect((await uploaded).ok(), 'shared picture upload').toBeTruthy();
    const preview = page.locator('form [aria-label$="in full size"]');
    await expect(preview).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('text-input')).toHaveValue(/e2e-share look at this/);
    await page.waitForTimeout(3000);
    await expect(preview, 'the picture outlives the page settling').toBeVisible();
    await shot(page, 'share-new-chat-390x844');
  } finally {
    await close(alex);
  }
});

for (const [width, height] of VIEWPORTS) {
  const tag = `${width}x${height}`;

  test(`a room line sits evenly between the text around it ${tag}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const touch = width < 1024;
    const s = await open(browser, 'alex', { viewport: { width, height }, hasTouch: touch });
    try {
      const page = s.page;
      await page.goto(`/c/${wakeChat}`);
      const note = page.locator('[data-testid="notice"][data-kind="room"]').last();
      await expect(note).toBeVisible({ timeout: 30_000 });
      await expect(page.getByText('No action left', { exact: false })).toBeVisible();
      await page.waitForTimeout(800);
      await note.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await shot(page, `room-line-${tag}`);
      const m = await note.evaluate((el) => {
        const line = el.querySelector('[data-testid="notice-text"]') as HTMLElement;
        const r = line.getBoundingClientRect();
        const ps = Array.from(document.querySelectorAll('.agent-turn .markdown p')).map((p) =>
          p.getBoundingClientRect(),
        );
        const above = ps.filter((p) => p.bottom <= r.top + 1).map((p) => p.bottom);
        const below = ps.filter((p) => p.top >= r.bottom - 1).map((p) => p.top);
        const summary = el.querySelector('summary') as HTMLElement;
        const hits = (dy: number) => {
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2 + dy);
          return hit != null && summary.contains(hit);
        };
        return {
          above: Math.round(r.top - Math.max(...above)),
          below: Math.round(Math.min(...below) - r.bottom),
          tapUp: hits(-(r.height / 2) - 8),
          tapDown: hits(r.height / 2 + 8),
        };
      });
      test.info().annotations.push({ type: 'gaps', description: JSON.stringify(m) });
      expect.soft(m.below, 'room line to the text under it').toBeLessThanOrEqual(NOTE_GAP_MAX);
      expect.soft(m.above, 'text above to the room line').toBeLessThanOrEqual(NOTE_GAP_MAX);
      expect
        .soft(Math.abs(m.below - m.above), 'the same gap over and under the line')
        .toBeLessThanOrEqual(NOTE_GAP_SKEW);
      if (touch) {
        /* The 20px line still opens from a finger 8px above or below it: a 40px target. */
        expect.soft(m.tapUp && m.tapDown, `a ${TAP_TARGET}px tap target`).toBe(true);
      }
    } finally {
      await close(s);
    }
  });

  test(`a long file name gives way to the counts and the chip ${tag}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await open(browser, 'alex', { viewport: { width, height }, hasTouch: width < 1024 });
    try {
      const page = s.page;
      /* The session's worktree, so the note outside it carries the chip. */
      const mock = await pwRequest.newContext({ baseURL: MOCK });
      const seeded = await mock.post('/_mock/head/sessions', {
        data: {
          sessions: [
            { id: 'e2e-session-id', model_id: SESSION, workspace: WORKSPACE, state: 'idle' },
          ],
        },
      });
      expect(seeded.ok(), `seed sessions: ${seeded.status()}`).toBeTruthy();
      await mock.dispose();
      await page.goto(`/c/${editChat}`);
      const body = messageBodies(page).last();
      await expect(body).toContainText('nothing of ours is left unmerged', { timeout: 30_000 });
      const card = body.getByTestId('file-diff');
      await expect(card).toBeVisible();
      await expect(card.getByTestId('file-diff-outside')).toBeVisible();
      await page.waitForTimeout(800);
      await card.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await shot(page, `diff-header-${tag}`);
      const m = await card.evaluate((el) => {
        const rect = (id: string) =>
          (el.querySelector(`[data-testid="${id}"]`) as HTMLElement).getBoundingClientRect();
        const name = el.querySelector('[data-testid="file-diff-name"]') as HTMLElement;
        return {
          name: rect('file-diff-name').right,
          chip: rect('file-diff-outside').right,
          chipLeft: rect('file-diff-outside').left,
          counts: rect('file-diff-counts').left,
          header: rect('file-diff-header').right,
          card: el.getBoundingClientRect().right,
          cut: name.scrollWidth > name.clientWidth,
        };
      });
      test.info().annotations.push({ type: 'header', description: JSON.stringify(m) });
      expect.soft(m.name, 'name ends before the chip').toBeLessThanOrEqual(m.chipLeft + 0.5);
      expect.soft(m.chip, 'chip ends before the counts').toBeLessThanOrEqual(m.counts + 0.5);
      expect.soft(m.chip, 'chip inside the header').toBeLessThanOrEqual(m.header + 0.5);
      expect.soft(m.header, 'header inside the card').toBeLessThanOrEqual(m.card + 0.5);
      if (width <= 390) {
        expect.soft(m.cut, 'the name is cut with an ellipsis on a phone').toBe(true);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect.soft(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
    } finally {
      await close(s);
    }
  });
}
