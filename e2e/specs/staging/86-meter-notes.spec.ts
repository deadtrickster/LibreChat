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
  send,
  waitForAnswer,
} from './helpers';

/**
 * A letibot chat's context ring and the notes the harness put in its session.
 *
 * The ring reads head-api's measurement (the status strip's source), never the chat's local
 * estimate, and its Compact control runs the session's `/compact`. A recovered turn's notices
 * come back in head-api stack 11's shape (`of`, `messages`): each room message is its own muted
 * line labelled `room #host · sender`, a monitor note names paths as the diff headers do, and a
 * reply an older fork stored with those rows as prose is drawn the same way after a reload.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const WORKSPACE = '/home/alex/projects/app';
/* The operator's own cases: a monitor note over three long spill paths, a deploy announce. */
const SPILL = '/home/alex/.cache/letibot/gc/box1.home.example/s-1797541287947235456/tmp/spill';
const OP_MONITOR = `[monitor] beyond the ask: wrote ${SPILL}/touch-image-test.js outside the worktree; added a skip to ${SPILL}/touch-image-area.js; added a skip to ${SPILL}/old-layout-test.js, and 3 more`;
const OP_ROOM =
  '#7471 [host] from letibot@staging (external) to all, evidence 535414944, announce\n' +
  '> stack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. TUI user-story fixes, head-api `held` + board answer route.';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');

async function shot(page: Page, testInfo: TestInfo, name: string, target?: Locator) {
  const take = (file: string) =>
    target ? target.screenshot({ path: file }) : page.screenshot({ path: file, fullPage: false });
  await take(testInfo.outputPath(`${name}.png`));
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    await take(path.join(SHOTS, `${name}.png`));
  }
}

/** A run of background turns is one folded line: open it to read its notes. */
async function openBackground(body: Locator) {
  const summary = body.getByTestId('background-summary');
  await expect(summary).toHaveCount(1, { timeout: 30_000 });
  if ((await summary.getAttribute('aria-expanded')) !== 'true') {
    await summary.click();
  }
}

async function letibotKey(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedWorkspace(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/sessions', {
    data: {
      sessions: [
        {
          id: 'e2e-session-id',
          model_id: SESSION,
          workspace: WORKSPACE,
          state: 'idle',
          live: true,
          remote_control: true,
        },
      ],
    },
  });
  expect(seeded.ok(), `seed sessions: ${seeded.status()}`).toBeTruthy();
}

test.describe.configure({ mode: 'serial' });

test("the ring reads head-api's context and Compact runs the session's /compact", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex.api);
    const shaped = await mock.post('/_mock/head/status', {
      data: { [SESSION]: { state: 'idle', resident: 424_000, window: 524_288, cached_pct: 99 } },
    });
    expect(shaped.ok()).toBe(true);
    const page = alex.page;
    await page.setViewportSize({ width: 884, height: 1104 });
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, 'measure the ring');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(page);
    await waitForAnswer(alex, id);
    await page.goto(`/c/${id}`);
    await expect(messageBodies(page).first()).toBeVisible({ timeout: 30_000 });
    const before = await messageBodies(page).count();

    // The strip and the ring say the same numbers: both are head-api's.
    // The header's line drops the unit before the number when its row is short.
    await expect(page.getByTestId('letibot-status-context')).toHaveText(/^424k ?\/ ?524k( ctx)?$/);
    const ring = page.getByTestId('letibot-context-ring');
    await expect(ring).toHaveAttribute('aria-valuenow', '424000');
    await expect(ring).toHaveAttribute('aria-valuemax', '524288');

    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
      await page.reload();
      await page.getByTestId('token-usage').click();
      const card = page.getByTestId('token-usage-card');
      await expect(card).toHaveAttribute('data-source', 'letibot');
      await expect(card.getByTestId('letibot-context-figures')).toHaveText('424k / 524k (81%)');
      await expect(card.getByTestId('letibot-context-cached')).toHaveText('99%');
      await expect(card.getByTestId('letibot-compact')).toBeVisible();
      await shot(page, testInfo, `ring-884x1104-${theme}`, card);
      await page.keyboard.press('Escape');
    }

    await page.getByTestId('token-usage').click();
    await page.getByTestId('letibot-compact').click();
    await expect(page.getByTestId('letibot-compact-outcome')).toBeVisible({ timeout: 15_000 });
    const state = await (await mock.get('/_mock/head/state')).json();
    const ran = (state.verbs as { model: string; line: string }[]).filter(
      (v) => v.model === SESSION,
    );
    expect(ran.map((v) => v.line)).toEqual(['/compact']);
    // The session compacted; this chat wrote no summary turn of its own.
    await page.keyboard.press('Escape');
    await expect(messageBodies(page)).toHaveCount(before);
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('room deliveries and monitor notes are labelled muted lines in a recovered turn', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const PROMPT = 'e2e-old-deadline read the labelled notes';
  try {
    await mock.post('/_mock/head/reset');
    await seedWorkspace(mock);
    await letibotKey(alex.api);
    const page = alex.page;
    await page.setViewportSize({ width: 884, height: 1104 });
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, PROMPT);
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const recovery = page.getByTestId('letibot-reply-recovery');
    await expect(recovery).toHaveAttribute('data-phase', 'missing', { timeout: 60_000 });

    const now = Date.now();
    const turn = 't-labelled#0';
    const row = (seq: number, role: string, text: string) => ({
      seq,
      role,
      text,
      ts: now - (10 - seq) * 1_000,
      turn_id: turn,
    });
    // No `of` in the seeded rows: the mock answers them as head-api stack 11 does.
    const rows = [
      row(0, 'user', PROMPT),
      row(1, 'assistant', 'Nothing pending.'),
      row(2, 'notice', OP_MONITOR),
      row(3, 'notice', OP_ROOM),
      row(
        4,
        'notice',
        '[meanwhile] 2 room messages while you were idle:\n\n#7472 [project/abc] from sam@staging (external) to all, passing by\n> the gate is green\n\n#7473 [dm] from kid@staging (session) to you\n> one question',
      ),
      row(5, 'assistant', 'Standing by.'),
    ];
    expect((await mock.post('/_mock/head/history', { data: { [SESSION]: rows } })).ok()).toBe(true);
    expect(
      (await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } })).ok(),
    ).toBe(true);
    await recovery.getByRole('button', { name: 'Load the reply' }).click();

    const check = async (body: Locator) => {
      await openBackground(body);
      const notes = body.locator('[data-testid="notice"][data-note="true"]');
      await expect(notes).toHaveCount(4, { timeout: 30_000 });
      const monitor = notes.nth(0);
      await expect(monitor.getByTestId('notice-chip')).toHaveText('monitor');
      await expect(monitor.getByTestId('notice-chip')).toBeVisible();
      await expect(monitor).toContainText('wrote …/spill/touch-image-test.js outside the worktree');
      await expect(monitor).toContainText('…/spill/old-layout-test.js, and 3 more');
      await expect(monitor).not.toContainText('[monitor]');
      await expect(monitor).not.toContainText('/home/alex/.cache');
      const chips = [
        ['#host', 'letibot'],
        ['#project/abc', 'sam'],
        ['#dm', 'kid'],
      ];
      for (const [i, [roomName, from]] of chips.entries()) {
        const room = notes.nth(i + 1);
        await expect(room.getByTestId('notice-chip')).toHaveText('room');
        await expect(room.getByTestId('notice-room')).toHaveText(roomName);
        await expect(room.getByTestId('notice-from')).toHaveText(from);
        await expect(room).not.toContainText('#747');
      }
      await expect(notes.nth(1)).toContainText('stack 10 (535414944) deployed fleet-wide');
      await expect(notes.nth(2)).toContainText('the gate is green');
      await expect(body).not.toContainText('[meanwhile]');
      await expect(notes.filter({ hasText: 'Standing by.' })).toHaveCount(0);
      await expect(notes.filter({ hasText: 'Nothing pending.' })).toHaveCount(0);
    };
    await check(messageBodies(page).last());

    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
      await page.reload();
      const body = messageBodies(page).last();
      await check(body);
      await shot(page, testInfo, `notes-884x1104-${theme}`, body);
      // Open, the monitor note reads whole; a tapped path shows itself whole and the note stays open.
      const monitor = body.locator('[data-note="true"]').first();
      await monitor.locator('summary').click();
      const paths = monitor.getByTestId('notice-path');
      await expect(paths).toHaveCount(3);
      await expect(paths.first()).toHaveText('…/spill/touch-image-test.js');
      await paths.first().click();
      await expect(paths.first()).toHaveText(`${SPILL}/touch-image-test.js`);
      await expect(monitor).toHaveAttribute('open', '');
      const room = body.locator('[data-note="true"]').nth(1);
      await room.locator('summary').click();
      await expect(room).toContainText('board answer route.');
      await shot(page, testInfo, `notes-open-884x1104-${theme}`, body);
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('a reply stored with the notes as prose reads as notes after a reload', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await seedWorkspace(mock);
    await letibotKey(alex.api);
    const page = alex.page;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, 'e2e-prose-notes what happened');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(page);
    await waitForAnswer(alex, id, 'Nothing pending.');
    await page.goto(`/c/${id}`);
    const body = messageBodies(page).last();
    await openBackground(body);
    const notes = body.locator('[data-note="true"]');
    await expect(notes).toHaveCount(2, { timeout: 30_000 });
    await expect(notes.nth(0).getByTestId('notice-chip')).toHaveText('monitor');
    await expect(notes.nth(0)).toContainText('wrote …/spill/touch-image-test.js');
    await expect(notes.nth(1).getByTestId('notice-room')).toHaveText('#host');
    await expect(notes.nth(1).getByTestId('notice-from')).toHaveText('letibot');
    await expect(body).not.toContainText('#7471 [host]');
    await expect(body).not.toContainText('[monitor]');
    await expect(body).toContainText('Nothing pending.');
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
      await page.reload();
      await openBackground(messageBodies(page).last());
      await expect(messageBodies(page).last().locator('[data-note="true"]')).toHaveCount(2, {
        timeout: 30_000,
      });
      await shot(page, testInfo, `prose-notes-390x844-${theme}`, messageBodies(page).last());
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});
