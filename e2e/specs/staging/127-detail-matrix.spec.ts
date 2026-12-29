import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { close, conversationId, open, send, startChat, waitForAnswer } from './helpers';
import type { Session } from './helpers';

/**
 * The detail-level matrix, run in every rc. One letibot reply holds text, a room line, an edit
 * call, a plain call and a second room line; each detail level must draw what it names and nothing
 * else. Around it: the gaps over and under room lines and diff cards, the author header of a
 * person-to-agent chat, the left edge every icon of a reply shares, and a hover bar that never
 * covers the next message.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const WORKSPACE = '/home/alex/projects/app';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'detail-matrix');
const CHATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'detail-matrix.json');
const DUMPS = process.env.E2E_REPORT_DIR ?? os.tmpdir();
/** The seeded chat whose reply opens with a conversation summary: `seed-summary.sh`. */
const SUMMARY_CHAT = '6f1d3e1a-5c3b-4a51-9a3e-0000000000b1';

/** A room line sits a paragraph's gap (8px) from the text over it and the text under it. */
const NOTE_GAP = 8;
const NOTE_SKEW = 2;
/** The clear space under a diff card before text, as spec 124 holds it. */
const CARD_CLEAR = 16;
const CARD_LOOSE = 24;
/**
 * The space each kind of block keeps [above, below], as style.css's `data-reply-flow` table holds it.
 * Between two blocks the larger of the first's below and the second's above wins.
 */
const SPACE: Record<string, [number, number]> = {
  text: [8, 8],
  note: [8, 8],
  diff: [8, 16],
  media: [8, 16],
  tool: [10, 10],
  expand: [0, 10],
  fold: [4, 16],
  background: [8, 8],
  other: [8, 8],
};
/** Icons of one reply share one left edge, to the pixel. */
const EDGE = 1;

type Level = 'conversation' | 'read-edits' | 'normal' | 'loud';
const LEVELS: Level[] = ['conversation', 'read-edits', 'normal', 'loud'];
const VIEWPORTS: [number, number][] = [
  [390, 844],
  [1280, 800],
];

/** What each level draws of the reply: the edit's diff card, the plain call's row, and whether an
 *  edit call comes with a tool-call row around its card. */
const DRAWS: Record<Level, { diff: boolean; plainCall: boolean; editRow: boolean }> = {
  conversation: { diff: false, plainCall: false, editRow: false },
  'read-edits': { diff: true, plainCall: false, editRow: false },
  normal: { diff: true, plainCall: true, editRow: true },
  loud: { diff: true, plainCall: true, editRow: true },
};

let sessionChat = '';
let agentChat = '';

async function shot(page: Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function seedSessions() {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  try {
    const seeded = await mock.post('/_mock/head/sessions', {
      data: {
        sessions: [
          { id: 'e2e-session-id', model_id: SESSION, workspace: WORKSPACE, state: 'idle' },
        ],
      },
    });
    expect(seeded.ok(), `seed sessions: ${seeded.status()}`).toBeTruthy();
  } finally {
    await mock.dispose();
  }
}

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(300_000);
  if (fs.existsSync(CHATS_FILE)) {
    ({ sessionChat, agentChat } = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')) as {
      sessionChat: string;
      agentChat: string;
    });
    return;
  }
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  try {
    await mock.post('/_mock/head/reset');
    await seedSessions();
    await letibotKey(alex);
    const page = alex.page;
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await expect(page.getByTestId('text-input')).toBeVisible();
    await send(page, 'e2e-matrix-turn the first');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    sessionChat = conversationId(page);
    await waitForAnswer(alex, sessionChat, 'No action left');
    await send(page, 'e2e-matrix-turn and once more, a long line so the bubble is wide enough');
    /* The second reply is stored whole: four messages, the last one ending the turn. */
    const stored = async () => {
      const rows = (await (await alex.api.get(`/api/messages/${sessionChat}`)).json()) as {
        text?: string;
        content?: { text?: string }[];
      }[];
      const last = rows[rows.length - 1];
      const text = `${last?.text ?? ''}${(last?.content ?? []).map((c) => c?.text ?? '').join('')}`;
      return rows.length === 4 && text.includes('No action left');
    };
    await expect.poll(stored, { timeout: 60_000 }).toBe(true);

    agentChat = await startChat(alex, 'e2e-image draw the living room', {
      until: 'Tool finished',
    });
    fs.mkdirSync(path.dirname(CHATS_FILE), { recursive: true });
    fs.writeFileSync(CHATS_FILE, JSON.stringify({ sessionChat, agentChat }));
  } finally {
    await close(alex);
    await mock.dispose();
  }
});

async function openAt(s: Session, chat: string, level: Level) {
  await s.page.evaluate((l) => localStorage.setItem('verbosity', JSON.stringify(l)), level);
  await s.page.goto(`/c/${chat}`);
}

for (const [width, height] of VIEWPORTS) {
  for (const level of LEVELS) {
    const tag = `${level}-${width}x${height}`;

    test(`a reply at ${tag} draws what its level names`, async ({ browser }) => {
      test.setTimeout(120_000);
      const touch = width < 1024;
      const s = await open(browser, 'alex', { viewport: { width, height }, hasTouch: touch });
      try {
        await seedSessions();
        const page = s.page;
        await openAt(s, sessionChat, level);
        const reply = page.locator('.agent-turn').first();
        await expect(reply).toContainText('No action left', { timeout: 30_000 });
        await page.waitForTimeout(1200);
        await reply.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
        await shot(page, `matrix-${tag}`);
        fs.writeFileSync(
          path.join(DUMPS, `matrix-${tag}.html`),
          await reply.evaluate((el) => el.outerHTML),
        );

        const want = DRAWS[level];
        /* Notes and text have no switch. */
        await expect(reply.locator('[data-testid="notice"][data-kind="room"]')).toHaveCount(2);
        await expect(reply).toContainText('Asked letibot@staging');
        await expect(reply).toContainText('The tree is clean.');
        await expect(reply.getByTestId('file-diff')).toHaveCount(want.diff ? 1 : 0);
        const row = (id: string) =>
          reply.locator(`[data-testid="tool-call"][data-task-tool-call="${id}"]`);
        await expect.soft(row('call_mt_2'), 'the plain call').toHaveCount(want.plainCall ? 1 : 0);
        await expect
          .soft(row('call_mt_1'), 'the edit call drawn with its tool-call row')
          .toHaveCount(want.editRow ? 1 : 0);

        /* A person-to-agent chat draws no author header over the agent's turns. */
        const headers = await page
          .locator('.agent-turn h2')
          .evaluateAll(
            (hs) =>
              hs.filter(
                (h) => !h.classList.contains('sr-only') && h.getBoundingClientRect().height > 0,
              ).length,
          );
        expect.soft(headers, 'author headers in a person-to-agent chat').toBe(0);

        const m = await reply.evaluate((el) => {
          const body = el.querySelector('[data-testid="message-body"]') as HTMLElement;
          /* Blocks in the flow: drawn, and not lifted out of it (a screen-reader line, a float). */
          const blocks = Array.from(body.children).filter(
            (n) =>
              n.getBoundingClientRect().height > 0 && getComputedStyle(n).position !== 'absolute',
          );
          const isText = (n: Element | undefined) => n?.hasAttribute('data-message-text') === true;
          /* A note's own line, not its touch area or wrapper, against the text blocks beside it. */
          const notes = blocks
            .map((block, i) => ({ block, i }))
            .filter(({ block }) => block.querySelector('[data-testid="notice"][data-kind="room"]'))
            .map(({ block, i }) => {
              const line = (
                block.querySelector('[data-testid="notice-text"]') as HTMLElement
              ).getBoundingClientRect();
              const prev = blocks[i - 1];
              const next = blocks[i + 1];
              /* A diff card straight under the line (read-edits drops the call's row) counts too. */
              const card = next?.matches('[data-testid="letibot-tool-diffs"]') === true;
              return {
                above: isText(prev)
                  ? Math.round(line.top - prev.getBoundingClientRect().bottom)
                  : null,
                below:
                  isText(next) || card
                    ? Math.round(next.getBoundingClientRect().top - line.bottom)
                    : null,
                card,
              };
            });
          const cards = blocks
            .map((block, i) => ({ block, i }))
            .filter(({ block }) => block.matches('[data-testid="letibot-tool-diffs"]'))
            .map(({ block, i }) => {
              const card = (
                block.querySelector('[data-testid="file-diff"]') as HTMLElement
              ).getBoundingClientRect();
              const next = blocks[i + 1];
              return {
                below: isText(next)
                  ? Math.round(next.getBoundingClientRect().top - card.bottom)
                  : null,
              };
            });
          /* Every two neighbouring blocks, by kind, with the gap between their boxes. */
          const kind = (n: Element) => {
            if (n.hasAttribute('data-message-text')) return 'text';
            if (n.hasAttribute('data-note-line')) return 'note';
            if (n.matches('[data-testid="letibot-tool-diffs"]')) return 'diff';
            if (n.matches('[data-testid="letibot-tool-media"]')) return 'media';
            if (n.matches('[data-testid="tool-call"]')) return 'tool';
            if (n.matches('[data-fold-root]')) return 'fold';
            if (n.matches('[data-tool-panel]')) return 'expand';
            if (n.matches('[data-testid="background-group"]')) return 'background';
            return `other:${n.tagName.toLowerCase()}.${n.className.toString().split(' ')[0]}`;
          };
          const pairs = blocks.slice(1).map((next, i) => ({
            pair: `${kind(blocks[i])}>${kind(next)}`,
            gap: Math.round(
              next.getBoundingClientRect().top - blocks[i].getBoundingClientRect().bottom,
            ),
          }));
          return { notes, cards, pairs };
        });
        test.info().annotations.push({ type: 'gaps', description: JSON.stringify(m) });
        expect(m.notes.length, 'room lines measured').toBe(2);
        /* At read-edits the first room line sits right over the edit's diff card. */
        expect(m.notes[0].card, 'a diff card straight under the first room line').toBe(
          level === 'read-edits',
        );
        for (const note of m.notes) {
          for (const gap of [note.above, note.below]) {
            if (gap != null) {
              expect
                .soft(gap, 'a room line keeps a paragraph gap')
                .toBeGreaterThanOrEqual(NOTE_GAP - NOTE_SKEW);
              expect
                .soft(gap, 'a room line keeps a paragraph gap')
                .toBeLessThanOrEqual(NOTE_GAP + NOTE_SKEW);
            }
          }
        }
        for (const { pair, gap } of m.pairs) {
          const [above, below] = pair.split('>');
          /* A call's open panel sits right under its row and takes over the row's space below. */
          const want =
            pair === 'tool>expand'
              ? 0
              : Math.max(SPACE[above]?.[1] ?? SPACE.other[1], SPACE[below]?.[0] ?? SPACE.other[0]);
          expect.soft(gap, `${pair}: the larger of the two blocks' space`).toBe(want);
        }
        for (const card of m.cards) {
          if (card.below != null) {
            expect
              .soft(card.below, 'clear space under a diff card')
              .toBeGreaterThanOrEqual(CARD_CLEAR);
            expect
              .soft(card.below, 'no loose space under a diff card')
              .toBeLessThanOrEqual(CARD_LOOSE);
          }
        }
      } finally {
        await close(s);
      }
    });
  }

  test(`the hover bar never covers the next message ${width}x${height}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await open(browser, 'alex', { viewport: { width, height }, hasTouch: width < 1024 });
    try {
      await seedSessions();
      const page = s.page;
      await openAt(s, sessionChat, 'normal');
      const reply = page.locator('.agent-turn').first();
      await expect(reply).toContainText('No action left', { timeout: 30_000 });
      await page.waitForTimeout(1000);
      await reply.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      const box = await reply.boundingBox();
      await page.mouse.move((box?.x ?? 0) + 40, (box?.y ?? 0) + (box?.height ?? 0) - 10);
      await page.waitForTimeout(500);
      await shot(page, `hover-bar-${width}x${height}`);
      const m = await reply.evaluate((el) => {
        const row = el.closest('.message-render') ?? el;
        const buttons = Array.from(row.querySelectorAll('button')).filter((b) => {
          const r = b.getBoundingClientRect();
          return r.height > 0 && r.top >= el.getBoundingClientRect().bottom - 40;
        });
        const user = Array.from(
          document.querySelectorAll('.user-turn [data-testid="message-body"]'),
        ).find((u) => u.getBoundingClientRect().top > el.getBoundingClientRect().top);
        const ur = user?.getBoundingClientRect();
        const hits = buttons
          .map((b) => b.getBoundingClientRect())
          .filter(
            (r) =>
              ur != null &&
              getComputedStyle(row).visibility !== 'hidden' &&
              r.right > ur.left &&
              r.left < ur.right &&
              r.bottom > ur.top &&
              r.top < ur.bottom,
          ).length;
        return { buttons: buttons.length, hits };
      });
      test.info().annotations.push({ type: 'bar', description: JSON.stringify(m) });
      expect(m.hits, 'action buttons over the next message').toBe(0);
    } finally {
      await close(s);
    }
  });

  test(`a reply's icons share one left edge ${width}x${height}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await open(browser, 'alex', { viewport: { width, height }, hasTouch: width < 1024 });
    try {
      const page = s.page;
      /* The author icon against a tool row's icon, then against the summary row's icon. */
      const edges = async (chat: string, rowIcon: string, name: string) => {
        await openAt(s, chat, 'normal');
        const reply = page.locator('.agent-turn').last();
        await expect(reply.locator('h2:not(.sr-only)').first()).toBeVisible({ timeout: 30_000 });
        await expect(reply.locator(rowIcon).first()).toBeVisible({ timeout: 30_000 });
        await page.waitForTimeout(800);
        await shot(page, `icon-edge-${name}-${width}x${height}`);
        return reply.evaluate((el, sel) => {
          const left = (n: Element | null) => (n ? n.getBoundingClientRect().left : NaN);
          return {
            header: left(el.querySelector('h2:not(.sr-only) svg')),
            row: left(el.querySelector(sel)),
          };
        }, rowIcon);
      };
      const tool = await edges(agentChat, '[data-testid="tool-call"] svg', 'tool');
      const summary = await edges(SUMMARY_CHAT, '.group\\/summary button svg', 'summary');
      test
        .info()
        .annotations.push({ type: 'edges', description: JSON.stringify({ tool, summary }) });
      expect
        .soft(Math.abs(tool.header - tool.row), 'author icon and tool row icon')
        .toBeLessThanOrEqual(EDGE);
      expect
        .soft(Math.abs(summary.header - summary.row), 'author icon and summary icon')
        .toBeLessThanOrEqual(EDGE);
    } finally {
      await close(s);
    }
  });
}
