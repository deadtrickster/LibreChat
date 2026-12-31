import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import {
  PASSWORD,
  USERS,
  apiAs,
  close,
  conversationId,
  openToolGroups,
  send,
  viewports,
  waitForAnswer,
} from './helpers';
import type { Session, Who } from './helpers';
import { shoot } from './reflow';

/**
 * The palette of a diff card and of the code inside it. The added and removed lines are a wash
 * of the state colour over the code ground — `color-mix(in srgb, <state> 12%, <code body>)`, a
 * computed value, never a picked fill — the marker column and the +N −N counts carry the state
 * colour itself, and every colour a syntax token paints clears 4.5:1 against the plain, the
 * added and the removed ground alike, in both themes. A band copied from a picker instead of a
 * mix, or a syntax colour that only clears the plain ground, fails here.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const MARKER = 'e2e-diff-palette';
const CHAT_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'diff-palette-chat.json');
const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [1280, 800],
  [720, 900],
  [900, 720],
  [390, 844],
  [844, 390],
];
const THEMES = (process.env.E2E_THEMES ?? 'light,dark').split(',') as ('light' | 'dark')[];

type Theme = 'light' | 'dark';

/** What the colours must compute to. The grounds are `--surface-code-body` — white in the light
 *  theme, gray-850 (23 23 23) in the dark one — and the bands are 12% of `--good` / `--bad`
 *  over it; the syntax values are the ones measured at >= 4.5:1 against all three grounds. */
const PALETTE: Record<
  Theme,
  {
    plainBg: string;
    addBg: string;
    delBg: string;
    keyword: string;
    string: string;
    number: string;
    type: string;
    comment: string;
    good: string;
    bad: string;
    dim: string;
  }
> = {
  dark: {
    plainBg: 'rgb(23, 23, 23)',
    addBg: 'rgb(29, 44, 32)',
    delBg: 'rgb(51, 35, 34)',
    keyword: 'rgb(143, 188, 255)',
    string: 'rgb(229, 189, 124)',
    number: 'rgb(203, 172, 247)',
    type: 'rgb(134, 207, 221)',
    comment: 'rgb(163, 172, 184)',
    good: 'rgb(76, 194, 97)',
    bad: 'rgb(255, 123, 114)',
    dim: 'rgb(155, 164, 176)',
  },
  light: {
    plainBg: 'rgb(255, 255, 255)',
    addBg: 'rgb(228, 240, 231)',
    delBg: 'rgb(248, 229, 229)',
    keyword: 'rgb(11, 79, 163)',
    string: 'rgb(111, 69, 0)',
    number: 'rgb(106, 53, 166)',
    type: 'rgb(10, 90, 110)',
    comment: 'rgb(86, 94, 105)',
    good: 'rgb(26, 127, 55)',
    bad: 'rgb(198, 40, 40)',
    dim: 'rgb(92, 100, 112)',
  },
};

// ---- colour arithmetic: the same sRGB math a WCAG checker does, on the rendered values.
// A computed `color-mix` comes back as `color(srgb ...)`, in fractions and at full precision;
// the rounding to bytes is what the browser paints, so the fractions are compared as itself.
const channels = (s: string): [number, number, number] => {
  const mixed = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(s);
  if (mixed) {
    return [Number(mixed[1]) * 255, Number(mixed[2]) * 255, Number(mixed[3]) * 255];
  }
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(s);
  if (!m) {
    throw new Error(`not an rgb colour: "${s}"`);
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};
const luminance = ([r, g, b]: [number, number, number]) => {
  const f = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (a: string, b: string) => {
  const [la, lb] = [luminance(channels(a)), luminance(channels(b))];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
/** `color-mix` rounds; a rendered band is allowed one step off its computed value. */
const expectColor = (actual: string, want: string, what: string) => {
  const [a, w] = [channels(actual), channels(want)];
  expect(
    a.every((v, i) => Math.abs(v - w[i]) <= 1),
    `${what}: rendered ${actual}, expected ${want}`,
  ).toBe(true);
};

/** Every colour the two cards paint, read off the rendered page. A syntax class that appears in
 *  several spans must paint one colour everywhere: each list is deduplicated. */
type Paint = {
  bodyBg: string;
  addBg: string;
  delBg: string;
  fg: string;
  gutter: string;
  markerAdd: string;
  markerDel: string;
  countsAdd: string;
  countsDel: string;
  keyword: string[];
  string: string[];
  number: string[];
  type: string[];
  comment: string[];
};

async function paintOf(page: Page): Promise<Paint> {
  return page.evaluate(() => {
    const bg = (el: Element) => getComputedStyle(el).backgroundColor;
    const fg = (el: Element) => getComputedStyle(el).color;
    const need = <T extends Element>(sel: string): T => {
      const el = document.querySelector(sel);
      if (!el) {
        throw new Error(`no element for ${sel}`);
      }
      return el as T;
    };
    const row = (op: string) => need(`tr[data-testid="file-diff-line"][data-op="${op}"]`);
    const addRow = row('add');
    const delRow = row('del');
    const spans = (cls: string) => [
      ...new Set(
        [...document.querySelectorAll(`[data-testid="file-diff-text"] .${cls}`)].map((el) =>
          getComputedStyle(el).color,
        ),
      ),
    ];
    return {
      bodyBg: bg(need('[data-testid="file-diff-body"]')),
      addBg: bg(addRow),
      delBg: bg(delRow),
      fg: fg(need('[data-testid="file-diff-text"]')),
      gutter: fg(need('[data-testid="file-diff-gutter"]')),
      markerAdd: fg(need('tr[data-testid="file-diff-line"][data-op="add"] td:nth-child(3)')),
      markerDel: fg(need('tr[data-testid="file-diff-line"][data-op="del"] td:nth-child(3)')),
      countsAdd: fg(need('[data-testid="file-diff-added"]')),
      countsDel: fg(need('[data-testid="file-diff-removed"]')),
      keyword: spans('hljs-keyword'),
      string: spans('hljs-string'),
      number: spans('hljs-number'),
      type: spans('hljs-built_in'),
      comment: spans('hljs-comment'),
    };
  });
}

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

/** Open the seeded chat and every fold down to the diff lines, with the highlighter applied:
 *  lowlight loads lazily, so the colour of a token span means nothing before one exists. */
async function openCard(
  browser: Browser,
  chatId: string,
  theme: Theme,
  viewport: { width: number; height: number } = { width: 1280, height: 800 },
): Promise<Session> {
  const s = await openAt(browser, 'alex', viewport, theme);
  await s.page.goto(`/c/${chatId}`);
  await openToolGroups(s.page);
  const buttons = s.page.getByTestId('tool-call').getByRole('button');
  for (const button of await buttons.all()) {
    if ((await button.getAttribute('aria-expanded')) === 'false') {
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
    }
  }
  await expect(s.page.getByTestId('file-diff-line').first()).toBeVisible();
  await expect(s.page.locator('.hljs-keyword').first()).toBeVisible({ timeout: 30_000 });
  return s;
}

let chatId = '';

test.beforeAll(async ({ browser }) => {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(CHAT_FILE)
    ? ((JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')) as { chat?: string })?.chat ?? '')
    : '';
  if (saved && (await api.get(`/api/convos/${saved}`)).ok()) {
    chatId = saved;
    await mock.dispose();
    return;
  }
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await mock.post('/_mock/head/reset');
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, MARKER);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  chatId = conversationId(s.page);
  await waitForAnswer(s, chatId, '"type":"changed_files"');
  const renamed = await s.api.post('/api/convos/update', {
    data: { arg: { conversationId: chatId, title: 'diff palette e2e' } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()}`).toBeTruthy();
  fs.writeFileSync(CHAT_FILE, JSON.stringify({ chat: chatId }));
  await close(s);
  await mock.post('/_mock/head/reset');
  await mock.dispose();
});

for (const theme of ['dark', 'light'] as Theme[]) {
  test(`the diff card paints the house palette (${theme})`, async ({ browser }) => {
    const w = PALETTE[theme];
    const s = await openCard(browser, chatId, theme);
    const paint = await paintOf(s.page);
    await close(s);

    // The bands: a state colour washed over the code ground, not a fill of it.
    expectColor(paint.bodyBg, w.plainBg, 'card body');
    expectColor(paint.addBg, w.addBg, 'added line');
    expectColor(paint.delBg, w.delBg, 'removed line');
    // The state colour itself lives in the marker column and the counts, nowhere else on the card.
    expectColor(paint.markerAdd, w.good, 'add marker');
    expectColor(paint.markerDel, w.bad, 'remove marker');
    expectColor(paint.countsAdd, w.good, '+N count');
    expectColor(paint.countsDel, w.bad, '−N count');
    expectColor(paint.gutter, w.dim, 'line-number gutter');
    // And the code: one colour per token class, every span included.
    for (const [cls, got, want] of [
      ['keyword', paint.keyword, w.keyword],
      ['string', paint.string, w.string],
      ['number', paint.number, w.number],
      ['type', paint.type, w.type],
      ['comment', paint.comment, w.comment],
    ] as [string, string[], string][]) {
      expect(got.length, `hljs-${cls} paints one colour, saw ${got.join(' / ')}`).toBe(1);
      expect(got[0], `hljs-${cls} is absent`).toBeTruthy();
      expectColor(got[0], want, `hljs-${cls}`);
    }

    // The reading colours clear every ground they can sit on by 4.5:1 or more. The marker and
    // the counts are state, not text, and exempt; the body text is read off the page.
    const grounds: [string, string][] = [
      ['plain', paint.bodyBg],
      ['added', paint.addBg],
      ['removed', paint.delBg],
    ];
    const inks: [string, string][] = [
      ['text', paint.fg],
      ['gutter', paint.gutter],
      ['keyword', paint.keyword[0]],
      ['string', paint.string[0]],
      ['number', paint.number[0]],
      ['type', paint.type[0]],
      ['comment', paint.comment[0]],
    ];
    const fails: string[] = [];
    for (const [gName, ground] of grounds) {
      for (const [iName, ink] of inks) {
        const ratio = contrast(ink, ground);
        if (ratio < 4.5) {
          fails.push(`${iName} on ${gName}: ${ratio.toFixed(2)} (${ink} vs ${ground})`);
        }
      }
    }
    expect(fails, `contrast under 4.5:1 (${theme})`).toEqual([]);
  });
}

for (const [width, height] of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`shot of the card ${width}x${height} ${theme}`, async ({ browser }, testInfo) => {
      const s = await openCard(browser, chatId, theme, { width, height });
      await shoot(s.page, 'diff-palette', 'card', testInfo);
      await close(s);
    });
  }
}
