import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import {
  agentId,
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  send,
  startChat,
  waitForAnswer,
} from './helpers';

/**
 * A letibot turn's parts and the notes the harness put in its session.
 *
 * The mixed turn carries every part kind a letibot reply has, grouped and alternating: thoughts,
 * prose, a run of reads, two edits with their diff cards, two pictures, another edit. The gaps
 * between them are measured against a native turn's, which is the reference.
 *
 * A recovered turn's history holds rows the harness wrote (a monitor finding, a relayed room
 * message): they are quiet notes with a chip, never prose of the answer, and a tool fence in the
 * history is a tool row the moment the reply is recovered, not after a reload.
 */

/** A run of background turns may be folded to one line: open it when it is. */
async function openBackground(body: Locator) {
  const summary = body.getByTestId('background-summary');
  if (
    (await summary.count()) > 0 &&
    (await summary.first().getAttribute('aria-expanded')) !== 'true'
  ) {
    await summary.first().click();
  }
}
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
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

function keep(testInfo: TestInfo, name: string, data: unknown) {
  const body = JSON.stringify(data, null, 1);
  fs.writeFileSync(testInfo.outputPath(name), body);
  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, name), body);
  }
}

async function letibotKey(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/**
 * The blocks of a message a reader sees, top to bottom, each with its kind, and the gap of blank
 * space from each to the next. A block inside a collapsed panel is not on screen and not counted.
 */
async function partGaps(body: Locator) {
  return body.evaluate((root) => {
    const KINDS: [string, string][] = [
      ['[class*="group/thinking"] button', 'think'],
      ['.markdown', 'text'],
      ['[data-testid="tool-call"]', 'tool'],
      ['[data-fold-root] > div:first-child', 'group'],
      ['[data-testid="file-diff"]', 'diff'],
      /* A native call's files follow its row as the turn's file rows, outside the row's box. */
      [
        '[data-testid="attachment-images"], [data-testid="tool-attachments"] > div, [data-testid="artifact-row-group"], [data-testid="stl-card"]',
        'media',
      ],
      ['[data-note="true"]', 'note'],
      ['[data-testid="letibot-no-reply"]', 'noreply'],
    ];
    const shown = (el: Element) => {
      for (let at: Element | null = el; at && at !== root; at = at.parentElement) {
        if (at.getBoundingClientRect().height === 0) return false;
      }
      return true;
    };
    const blocks: { kind: string; top: number; bottom: number }[] = [];
    for (const [selector, kind] of KINDS) {
      for (const el of Array.from(root.querySelectorAll(selector))) {
        const box = el.getBoundingClientRect();
        if (box.height > 0 && shown(el)) {
          blocks.push({ kind, top: Math.round(box.top), bottom: Math.round(box.bottom) });
        }
      }
    }
    blocks.sort((a, b) => a.top - b.top || b.bottom - a.bottom);
    const gaps: string[] = [];
    let prev: { kind: string; top: number; bottom: number } | null = null;
    for (const block of blocks) {
      if (prev && block.top >= prev.bottom) {
        gaps.push(`${prev.kind}>${block.kind}:${block.top - prev.bottom}`);
      }
      if (!prev || block.bottom > prev.bottom) {
        prev = block;
      }
    }
    return { blocks, gaps };
  });
}

/** The gaps of one kind pair, e.g. `tool>media`. */
const gapsOf = (gaps: string[], pair: string) =>
  gaps.filter((g) => g.startsWith(`${pair}:`)).map((g) => Number(g.split(':')[1]));

test.describe.configure({ mode: 'serial' });

test('a long mixed letibot turn: the gaps between its parts, beside a native turn', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex.api);
    const page = alex.page;
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, 'e2e-mixed-turn change the port');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const mixed = conversationId(page);
    await waitForAnswer(alex, mixed, 'Done: three files changed.');

    const cad = await agentId(alex, 'CAD designer');
    const native = await startChat(alex, 'e2e-cad make a 20 mm cube', {
      url: `/c/new?agent_id=${cad}`,
      until: 'Tool finished',
    });

    const measured: Record<string, unknown> = {};
    for (const [w, h] of [
      [1440, 3200],
      [390, 4000],
    ]) {
      for (const theme of ['light', 'dark'] as const) {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
        for (const [name, id] of [
          ['mixed', mixed],
          ['native', native],
        ]) {
          await page.goto(`/c/${id}`);
          const body = messageBodies(page).last();
          await expect(body).toBeVisible({ timeout: 30_000 });
          await page.waitForTimeout(1_000);
          measured[`${name}-${w}-${theme}`] = await partGaps(body);
          await shot(page, testInfo, `parts-${name}-${w}x${h}-${theme}`, body);
        }
      }
    }
    keep(testInfo, 'parts-gaps.json', measured);

    // Our cards sit the way the native ones do: a picture under its tool row, a diff card under
    // its group's sentence and between cards, and no "no reply" line in a turn that made media.
    for (const key of ['1440-light', '390-dark']) {
      const ours = (measured[`mixed-${key}`] as Awaited<ReturnType<typeof partGaps>>).gaps;
      const native = (measured[`native-${key}`] as Awaited<ReturnType<typeof partGaps>>).gaps;
      expect(ours.some((g) => g.startsWith('noreply') || g.includes('>noreply'))).toBe(false);
      const reference = gapsOf(native, 'tool>media')[0];
      expect(reference, `native tool>media in ${native.join(' ')}`).toBeGreaterThan(0);
      for (const gap of gapsOf(ours, 'tool>media')) {
        expect(
          Math.abs(gap - reference),
          `tool>media ${gap} vs native ${reference}`,
        ).toBeLessThanOrEqual(1);
      }
      const cards = [...gapsOf(ours, 'diff>diff'), ...gapsOf(ours, 'group>diff')];
      expect(cards.length).toBeGreaterThan(1);
      expect(new Set(cards).size, `card gaps ${cards.join(',')}`).toBe(1);
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

test('notes the harness put in a recovered turn are quiet lines, and its tool fence a tool row', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const PROMPT = 'e2e-old-deadline check the notes';
  const MONITOR = '[monitor] beyond the ask: wrote /tmp/spill/scroll-shots.js outside the worktree';
  const ROOM = '#7448 [host] from letibot@staging (external) to all, evidence 24f7b60c0, announce';
  const QUOTE = '> the build is green on the staging box';
  const TOOL = {
    version: 2,
    id: 'call_read_notes',
    name: 'read',
    target: 'notes.txt',
    outcome: 'ok',
    summary: '1| one',
    output: '1| one\n',
  };
  try {
    await mock.post('/_mock/head/reset');
    await letibotKey(alex.api);
    const page = alex.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, PROMPT);
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const recovery = page.getByTestId('letibot-reply-recovery');
    await expect(recovery).toHaveAttribute('data-phase', 'missing', { timeout: 60_000 });

    const now = Date.now();
    const turn = 't-notes#0';
    const rows = [
      { seq: 0, role: 'user', text: PROMPT, ts: now - 6_000, turn_id: turn },
      { seq: 1, role: 'assistant', text: 'Reading the notes.', ts: now - 5_000, turn_id: turn },
      {
        seq: 2,
        role: 'tool',
        text: '```letibot-tool\n' + JSON.stringify(TOOL) + '\n```',
        ts: now - 4_500,
        turn_id: turn,
      },
      {
        seq: 3,
        role: 'assistant',
        text: 'Nothing pending on my side.',
        ts: now - 4_000,
        turn_id: turn,
      },
      // `of: null`: an older head-api, which says nothing of what a notice is.
      { seq: 4, role: 'notice', text: MONITOR, ts: now - 3_000, turn_id: turn, of: null },
      {
        seq: 5,
        role: 'notice',
        text: `${ROOM}\n${QUOTE}`,
        ts: now - 2_000,
        turn_id: turn,
        of: null,
      },
      { seq: 6, role: 'assistant', text: 'Standing by.', ts: now - 1_000, turn_id: turn },
    ];
    expect((await mock.post('/_mock/head/history', { data: { [SESSION]: rows } })).ok()).toBe(true);
    expect(
      (await mock.post('/_mock/head/status', { data: { [SESSION]: { state: 'idle' } } })).ok(),
    ).toBe(true);

    // The button, not a reload: the answer it brings back is drawn at once, fences mapped.
    await recovery.getByRole('button', { name: 'Load the reply' }).click();
    const answer = messageBodies(page).last();
    // The notes and the no-op reply after them are one folded run: open it to read them.
    await expect(answer.getByTestId('background-summary')).toBeVisible({ timeout: 30_000 });
    await openBackground(answer);
    await expect(answer).toContainText('Standing by.', { timeout: 30_000 });
    await expect(answer).not.toContainText('```letibot');
    await expect(answer).not.toContainText('"version"');
    await expect(answer.getByTestId('tool-call')).toHaveCount(1);

    await openBackground(answer);
    const notes = answer.locator('[data-testid="notice"][data-note="true"]');
    await expect(notes).toHaveCount(2);
    await expect(notes.nth(0)).toContainText(MONITOR.replace('[monitor] ', ''));
    await expect(notes.nth(0).getByTestId('notice-chip')).toHaveText('note');
    await expect(notes.nth(1).locator('summary')).toContainText(
      '#7448 [host] from letibot@staging',
    );
    await expect(notes.nth(1).getByTestId('notice-body')).toBeHidden();
    // The answer's own prose is not inside a note.
    await expect(notes.filter({ hasText: 'Standing by.' })).toHaveCount(0);

    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => localStorage.setItem('color-theme', t), theme);
      await page.reload();
      const body = messageBodies(page).last();
      await expect(body.getByTestId('background-summary')).toBeVisible({ timeout: 30_000 });
      await openBackground(body);
      await expect(body.locator('[data-note="true"]')).toHaveCount(2, { timeout: 30_000 });
      await expect(body.getByTestId('tool-call')).toHaveCount(1);
      await shot(page, testInfo, `notes-1440x900-${theme}`, body);
      await body.locator('[data-note="true"] summary').last().click();
      await expect(body.getByTestId('notice-body')).toContainText(QUOTE);
      await shot(page, testInfo, `notes-open-1440x900-${theme}`, body);
    }
    await expectAlive(alex);
  } finally {
    await close(alex);
    await mock.dispose();
  }
});
