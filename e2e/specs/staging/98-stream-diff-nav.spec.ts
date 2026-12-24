import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  MOCK_URL,
  close,
  conversationId,
  expectAlive,
  lengthenChat,
  open,
  openChat,
  openToolGroups,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * A letibot turn streamed in five-character deltas never shows a fence, a fallback or its markers
 * as text; diff cards highlight by extension and show worktree-relative paths; the message rail's
 * current mark follows a wheel or scrollbar scroll, not only a click.
 */
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const SEAT = 'e2e-session@staging';
const WORKSPACE = '/home/alex/projects/app';
/** Anything here in the transcript is raw markup a person should never read. */
const LEAK =
  /```letibot|letibot:fallback|"version":\s*\d|(read|edit): notes\.txt - ok|Files changed: notes/;

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedHead(mock: APIRequestContext) {
  expect((await mock.post('/_mock/head/reset')).ok()).toBeTruthy();
  const seeded = await mock.post('/_mock/head/sessions', {
    data: {
      sessions: [
        {
          id: 'e2e-session-id',
          model_id: SEAT,
          title: 'e2e-session',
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

async function shot(page: Page, name: string) {
  if (SHOTS_DIR !== '') {
    await page.screenshot({ path: `${SHOTS_DIR}/stream-diff-nav/${name}.png` });
  }
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((chosen) => {
    localStorage.setItem('color-theme', chosen);
  }, theme);
  await page.reload();
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
}

/** A new letibot chat on the seat, its first prompt sent; the chat id once the route has it. */
async function letibotTurn(
  s: Session,
  prompt: string,
  beforeSend?: (page: Page) => Promise<void>,
): Promise<string> {
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEAT)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await beforeSend?.(s.page);
  await send(s.page, prompt);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  return conversationId(s.page);
}

/** Every edit row opened, so each diff card is drawn. */
async function openDiffs(page: Page) {
  await openToolGroups(page);
  const buttons = page.getByTestId('tool-call').getByRole('button');
  for (const button of await buttons.all()) {
    if ((await button.getAttribute('aria-expanded')) === 'false') {
      await button.click();
    }
  }
  await expect(page.getByTestId('file-diff').first()).toBeVisible();
}

test.describe('stream, diff cards and message rail', () => {
  test.setTimeout(240_000);
  let mock: APIRequestContext;
  let s: Session;

  test.beforeEach(async ({ browser }) => {
    mock = await pwRequest.newContext({ baseURL: MOCK_URL });
    await seedHead(mock);
    s = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
    await letibotKey(s);
  });

  test.afterEach(async () => {
    await close(s);
    await mock.dispose();
  });

  test('a turn streamed in small deltas never shows raw tool markup', async () => {
    // Every text change in the transcript is read the moment it is drawn, not on a poll.
    const watch = (page: Page) =>
      page.evaluate((pattern) => {
        const leak = new RegExp(pattern);
        const seen: string[] = [];
        (window as unknown as { __leaks: string[] }).__leaks = seen;
        const check = () => {
          for (const node of document.querySelectorAll('[data-testid="letibot-message"]')) {
            const text = (node as HTMLElement).innerText;
            if (leak.test(text)) {
              seen.push(text.slice(0, 400));
            }
          }
        };
        new MutationObserver(check).observe(document.body, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      }, LEAK.source);
    const id = await letibotTurn(s, 'e2e-diff-edit e2e-chunked', watch);
    await waitForAnswer(s, id, 'done-marker');
    await expect(s.page.getByText('done-marker').first()).toBeVisible();
    const leaks = await s.page.evaluate(() => (window as unknown as { __leaks: string[] }).__leaks);
    expect(leaks, 'raw markup drawn while streaming').toEqual([]);
    await shot(s.page, 'streamed-turn');
    // The same chat read back draws the same thing.
    await openChat(s, id);
    await expect(s.page.getByText('done-marker').first()).toBeVisible();
    for (const node of await s.page.getByTestId('letibot-message').all()) {
      expect(await node.innerText()).not.toMatch(LEAK);
    }
    await expectAlive(s);
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`diff cards highlight by extension and show worktree paths (${theme})`, async () => {
      await setTheme(s.page, theme);
      const id = await letibotTurn(s, 'e2e-diff-abs');
      await waitForAnswer(s, id, 'Both files written');
      await openChat(s, id);
      await openDiffs(s.page);
      const cards = s.page.getByTestId('file-diff');
      await expect(cards).toHaveCount(2);
      const css = cards.filter({ has: s.page.locator('[data-lang="css"]') });
      const js = cards.filter({ has: s.page.locator('[data-lang="javascript"]') });
      await expect(css.getByTestId('file-diff-path')).toHaveText('internal/web/static/style.css');
      await expect(css.getByTestId('file-diff-outside')).toHaveCount(0);
      await expect(css.getByTestId('file-diff-header')).toHaveAttribute(
        'title',
        `${WORKSPACE}/internal/web/static/style.css`,
      );
      await expect(js.getByTestId('file-diff-path')).toContainText('spill/touch-debug.js');
      await expect(js.getByTestId('file-diff-outside')).toBeVisible();
      await expect(js.getByTestId('file-diff-header')).toHaveAttribute(
        'title',
        /\/tmp\/spill\/touch-debug\.js$/,
      );
      // The row sentences name the files the same way, the full path in the row's title.
      const rows = s.page.getByTestId('tool-call');
      await expect(
        rows.filter({ hasText: 'Edited internal/web/static/style.css' }),
      ).toHaveAttribute('title', `${WORKSPACE}/internal/web/static/style.css`);
      await expect(rows.filter({ hasText: 'Wrote spill/touch-debug.js' })).toHaveCount(1);
      await expect(rows.filter({ hasText: '/home/alex' })).toHaveCount(0);
      for (const card of [css, js]) {
        await expect(card.locator('[class*="hljs-"]').first()).toBeVisible();
      }
      // Every token on a tinted line keeps 4.5:1 against the line's own background.
      const worst = await s.page.evaluate(() => {
        const rgb = (value: string) => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        const lum = ([r, g, b]: number[]) => {
          const ch = (v: number) => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
        };
        let min = Infinity;
        let what = '';
        for (const row of document.querySelectorAll('[data-testid="file-diff-line"]')) {
          const bg = rgb(getComputedStyle(row).backgroundColor);
          if (getComputedStyle(row).backgroundColor === 'rgba(0, 0, 0, 0)') {
            continue;
          }
          const cell = row.querySelector('[data-testid="file-diff-text"]')!;
          for (const el of [cell, ...cell.querySelectorAll('span')]) {
            const fg = rgb(getComputedStyle(el).color);
            const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
            const ratio = (a + 0.05) / (b + 0.05);
            if (ratio < min) {
              min = ratio;
              what = `${el.className || 'text'} ${getComputedStyle(el).color} on ${getComputedStyle(row).backgroundColor}`;
            }
          }
        }
        return { min, what };
      });
      expect(worst.min, `lowest token contrast: ${worst.what}`).toBeGreaterThanOrEqual(4.5);
      await css.scrollIntoViewIfNeeded();
      await shot(s.page, `diff-cards-${theme}`);
      await expectAlive(s);
    });
  }

  test('the rail follows a wheel and a scrollbar scroll, and a click still jumps', async () => {
    const id = await letibotTurn(s, 'rail e2e');
    await waitForAnswer(s, id);
    const answers = await lengthenChat(s, id, 30);
    await openChat(s, id);
    const nav = s.page.getByRole('navigation', { name: 'Message navigation' });
    await expect(nav).toBeVisible();
    const current = nav.locator('[aria-current="true"]');
    const currentId = async () => (await current.getAttribute('data-msg-id')) ?? '';
    /** The mark, which ribs are lit, and whether the mark sits in the rail's visible part. */
    const railState = () =>
      s.page.evaluate(() => {
        const col = document.querySelector('[data-message-nav-column]') as HTMLElement;
        const cur = col.querySelector('[aria-current="true"]') as HTMLElement | null;
        const lit = [...col.querySelectorAll('[data-msg-id]')].filter((rib) =>
          rib.querySelector('span')?.className.includes('bg-text-primary'),
        );
        const c = col.getBoundingClientRect();
        const r = cur?.getBoundingClientRect();
        return {
          current: cur?.getAttribute('data-msg-id') ?? '',
          lit: lit.map((rib) => rib.getAttribute('data-msg-id')),
          inView: r != null && r.top >= c.top - 1 && r.bottom <= c.bottom + 1,
        };
      });
    const scroller = s.page
      .locator('.scrollbar-gutter-stable')
      .filter({ has: s.page.locator('#messages-end') });
    const box = (await scroller.boundingBox())!;
    const wheel = async (dy: number, times: number) => {
      await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < times; i++) {
        const before = await currentId();
        await s.page.mouse.wheel(0, dy);
        await expect.poll(currentId, { message: `wheel ${dy} moves the mark` }).not.toBe(before);
        const state = await railState();
        expect(state.lit, 'only the mark is lit').toEqual([state.current]);
        expect(state.inView, 'the mark is in the rail').toBe(true);
      }
    };

    // A chat opens at its end; the wheel walks the mark up row by row.
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await wheel(-900, 5);
    await shot(s.page, 'rail-after-wheel');

    // A scrollbar drag is a scroll with no wheel event: the scroll position alone moves.
    const beforeBar = await currentId();
    await scroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(currentId, { message: 'rail moved on scrollbar' }).not.toBe(beforeBar);
    expect(answers.slice(-6)).not.toContain(await currentId());

    // A click on a rib jumps there and marks it, and the wheel moves the mark on from it.
    const target = answers[8];
    await nav.locator(`[data-msg-id="${target}"]`).click();
    await expect.poll(currentId, { message: 'rail marks the clicked row' }).toBe(target);
    await shot(s.page, 'rail-after-click');
    await wheel(900, 3);

    // Keyboard navigation, then the wheel again.
    await s.page.keyboard.press('Shift+Alt+M');
    await s.page.keyboard.press('ArrowUp');
    await s.page.keyboard.press('Enter');
    await wheel(-1200, 3);

    // A live turn in the open chat, then the wheel once it has ended.
    await send(s.page, 'e2e-run-3');
    await waitForAnswer(s, id, 'Three parts rendered');
    await expect(s.page.getByText('Three parts rendered').first()).toBeVisible();
    await wheel(-900, 3);
    await expectAlive(s);
  });
});
