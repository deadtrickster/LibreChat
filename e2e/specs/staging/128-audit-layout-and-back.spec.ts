import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  close,
  conversationId,
  ensureSessionChat,
  letibotKeyFor,
  open,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';
import { notesHistory } from './head-seeds';

/**
 * Four things a click-through pass measured on the live build, each pinned here as the invariant
 * the user should be able to count on:
 *
 * - a panel the rail has folded away keeps the width it has open, so nothing inside it is laid out
 *   in a strip of one glyph (landscape phone);
 * - nothing the conversation draws sits outside the viewport (desktop);
 * - a viewport resize lands in one step rather than easing the composer into its new place;
 * - on a phone, browser Back closes the drawer instead of leaving the conversation.
 *
 * The last test pins the shape of a reply that carries the harness's notes: the sentence the model
 * writes above them and the one it writes below are its own, and a reload must not move either.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SEAT = 'e2e-session@staging';
const SHOTS = process.env.E2E_SHOTS_DIR ?? '/report';
const CHATS_FILE = path.join(SHOTS, 'audit-layout-chats.json');
/** A phone held sideways: short enough that the sidebar opens folded. */
const LANDSCAPE = { width: 844, height: 390 };
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
/** The panel is 310px wide open; anything under this is a strip, not a column. */
const COLUMN_MIN = 200;
/** A scrollbar's worth of slack allowed between two readings of the same column. */
const SCROLLBAR = 20;
/** Rail entries for the panels the pass measured at 16 px, plus the chat history behind them. The
 *  gallery is only in the rail when artifacts are enabled, so it is skipped when absent. */
const PANELS = ['letibot-sessions', 'letibot-boards', 'artifacts-gallery', 'conversations'];
/** How long after a resize the layout may still be arriving. One frame of settling is honest. */
const SETTLE_MS = 100;

function write(name: string, data: unknown) {
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, name), JSON.stringify(data, null, 1));
}

/** Every leaf of text in the panel the rail clips, with the width it was laid out at. */
const PANEL_TEXT = `(() => {
  const panel = document.querySelector('aside > div > nav');
  const aside = panel?.closest('aside');
  if (!panel || !aside) {
    return { found: false };
  }
  const asideBox = aside.getBoundingClientRect();
  const panelBox = panel.getBoundingClientRect();
  return {
    found: true,
    opacity: getComputedStyle(panel).opacity,
    ariaHidden: panel.getAttribute('aria-hidden'),
    pointerEvents: getComputedStyle(panel).pointerEvents,
    asideWidth: Math.round(asideBox.width),
    panelWidth: Math.round(panelBox.width),
    panelRight: Math.round(panelBox.right),
    clipRight: Math.round(asideBox.right),
    texts: Array.from(panel.querySelectorAll('h1,h2,h3,h4,h5,h6,p,span,li,div'))
      .filter((el) => (el.textContent ?? '').trim() !== '' && el.children.length === 0)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        testid: el.getAttribute('data-testid'),
        text: (el.textContent ?? '').replace(/\\s+/g, ' ').slice(0, 40),
        width: Math.round(el.getBoundingClientRect().width),
      })),
  };
})()`;

/** The timestamps of the turns, the turn rail and its marks: what the pass found off-canvas. */
const TRANSCRIPT_EDGES = `(() => {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
  };
  const rail = document.querySelector('nav[class*="inset-e-2"]');
  return {
    innerWidth: innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    times: Array.from(document.querySelectorAll('.message-render time')).map((el) => ({
      text: (el.textContent ?? '').slice(0, 24),
      box: box(el),
    })),
    rail: rail ? box(rail) : null,
    ribs: rail ? Array.from(rail.querySelectorAll('span')).map((el) => box(el)) : [],
  };
})()`;

/**
 * Sample the composer every frame while the viewport changes, stamping the moment the window
 * resized. A layout that arrives in one step reports one box after that moment.
 */
async function composerAcrossResize(page: Page, to: { width: number; height: number }) {
  await page.evaluate(() => {
    const w = window as unknown as {
      __audit: { frames: { t: number; comp: number[] | null }[]; resizeT: number | null };
    };
    w.__audit = { frames: [], resizeT: null };
    const start = performance.now();
    window.addEventListener('resize', () => {
      w.__audit.resizeT = performance.now() - start;
    });
    const tick = () => {
      const el = document.querySelector('[data-testid="composer-surface"]');
      const r = el?.getBoundingClientRect();
      w.__audit.frames.push({
        t: Math.round(performance.now() - start),
        comp: r
          ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
          : null,
      });
      if (performance.now() - start < 900) {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
  await page.waitForFunction(
    () => (window as unknown as { __audit?: { frames: unknown[] } }).__audit?.frames.length === 1,
  );
  const frames = page.evaluate(
    () =>
      new Promise((resolve) => {
        const w = window as unknown as { __audit: { frames: unknown[]; resizeT: number | null } };
        setTimeout(() => resolve({ frames: w.__audit.frames, resizeT: w.__audit.resizeT }), 950);
      }),
  );
  await page.setViewportSize(to);
  return (await frames) as {
    frames: { t: number; comp: number[] | null }[];
    resizeT: number | null;
  };
}

const sameBox = (a: number[] | null, b: number[] | null) => JSON.stringify(a) === JSON.stringify(b);

/** What PANEL_TEXT answers: the panel's own box and every leaf of text laid out inside it. */
type PanelProbe = {
  found: boolean;
  opacity?: string;
  ariaHidden?: string | null;
  pointerEvents?: string;
  asideWidth?: number;
  panelWidth?: number;
  panelRight?: number;
  clipRight?: number;
  texts?: { tag: string; testid: string | null; text: string; width: number }[];
};

test('a folded panel keeps the width it has open (844x390)', async ({ browser }) => {
  test.setTimeout(240_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: LANDSCAPE });
  const seen: Record<string, unknown> = {};
  try {
    const id = await ensureSessionChat(browser, mock, CHATS_FILE, notesHistory);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(2000);
    /* The pass read these panels while the sidebar was folded, which is how a letibot panel sits
       mounted behind the rail: opened once from the rail — a rail entry expands the sidebar — and
       folded again with the panel still active. Each is read open and then folded on the same page,
       so the claim is the difference between two readings of one layout rather than a width picked
       from the air: a short label is legitimately narrow, a heading wrapped to one glyph is not. */
    for (const panel of PANELS) {
      const entry = s.page.getByTestId('nav-rail').getByTestId(`nav-panel-${panel}`);
      if ((await entry.count()) === 0) {
        continue;
      }
      await entry.click();
      await s.page.waitForTimeout(900);
      const open = (await s.page.evaluate(PANEL_TEXT)) as PanelProbe;
      expect(open.found, `${panel}: the rail's panel is mounted`).toBe(true);
      expect(Number(open.opacity), `${panel}: the rail entry opened the sidebar`).toBe(1);

      await s.page.getByTestId('close-sidebar-button').click();
      await s.page.waitForTimeout(700);
      const folded = (await s.page.evaluate(PANEL_TEXT)) as PanelProbe;
      expect(Number(folded.opacity), `${panel}: the panel is the folded one`).toBe(0);
      expect(folded.panelWidth, `${panel}: the folded panel is a column`).toBeGreaterThanOrEqual(
        COLUMN_MIN,
      );

      const narrowed = (open.texts ?? [])
        .filter((t) => t.width >= COLUMN_MIN)
        .map((t) => {
          const at = (folded.texts ?? []).find((f) => f.text === t.text);
          return at != null && at.width < t.width - SCROLLBAR
            ? { text: t.text, folded: at.width, open: t.width }
            : null;
        })
        .filter((x): x is { text: string; folded: number; open: number } => x !== null);
      expect(narrowed, `${panel}: text laid out narrower than the panel has open`).toEqual([]);
      seen[panel] = { folded, open };
    }
  } finally {
    write('audit-128-folded-panel.json', seen);
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});

test('the folded panel is still folded: invisible, and clipped by the rail', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: LANDSCAPE });
  try {
    const id = await ensureSessionChat(browser, mock, CHATS_FILE, notesHistory);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(1500);
    const probe = (await s.page.evaluate(PANEL_TEXT)) as {
      ariaHidden: string | null;
      opacity: string;
      pointerEvents: string;
      asideWidth: number;
      panelRight: number;
      clipRight: number;
    };
    expect(probe.ariaHidden).toBe('true');
    expect(Number(probe.opacity)).toBe(0);
    expect(probe.pointerEvents).toBe('none');
    expect(probe.asideWidth).toBeLessThanOrEqual(90);
    /* Kept at its open width, the panel reaches past the rail's edge — and the rail clips it. */
    expect(probe.panelRight).toBeGreaterThan(probe.clipRight);
  } finally {
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});

test('nothing the conversation draws sits outside the viewport (1280x800)', async ({ browser }) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: DESKTOP });
  try {
    const id = await ensureSessionChat(browser, mock, CHATS_FILE, notesHistory);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(2000);
    const probe = (await s.page.evaluate(TRANSCRIPT_EDGES)) as {
      innerWidth: number;
      docScrollWidth: number;
      times: { text: string; box: number[] }[];
      rail: number[] | null;
      ribs: number[][];
    };
    write('audit-128-edges.json', probe);
    expect(probe.times.length, 'the turns carry their timestamps').toBeGreaterThan(0);
    expect(probe.rail, 'the turn rail is drawn').not.toBeNull();
    const outside = [
      ...probe.times.map((t) => [`<time> "${t.text}"`, t.box]),
      ...probe.ribs.map((b, i) => [`rail mark ${i}`, b]),
      ['rail', probe.rail ?? []],
    ].filter(
      ([, b]) =>
        (b as number[]).length === 4 &&
        ((b as number[])[0] < -1 || (b as number[])[0] + (b as number[])[2] > probe.innerWidth + 1),
    );
    expect(outside, 'conversation nodes laid out outside the viewport').toEqual([]);
    expect(probe.docScrollWidth).toBeLessThanOrEqual(probe.innerWidth);
  } finally {
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});

test('a viewport resize lands in one step (390 -> 1280)', async ({ browser }) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: PHONE });
  try {
    const id = await ensureSessionChat(browser, mock, CHATS_FILE, notesHistory);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(2000);
    const run = await composerAcrossResize(s.page, DESKTOP);
    write('audit-128-resize.json', run);
    expect(run.resizeT, 'the window resized').not.toBeNull();
    const after = run.frames.filter((f) => f.t >= (run.resizeT ?? 0) && f.comp);
    const final = after[after.length - 1]?.comp ?? null;
    expect(final).not.toBeNull();
    const distinct = after.filter((f, i) => i === 0 || !sameBox(f.comp, after[i - 1].comp));
    expect(distinct.length, `the composer arrived in ${distinct.length} steps`).toBeLessThanOrEqual(
      2,
    );
    const settled = after.find((f) => sameBox(f.comp, final));
    expect(
      (settled?.t ?? 0) - (run.resizeT ?? 0),
      'the composer kept moving after the resize',
    ).toBeLessThanOrEqual(SETTLE_MS);
  } finally {
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});

test('on a phone, Back closes the drawer and stays in the chat', async ({ browser }) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true });
  const navIndex = () =>
    s.page.evaluate(
      () =>
        (window as unknown as { navigation?: { currentEntry?: { index: number } } }).navigation
          ?.currentEntry?.index ?? -1,
    );
  try {
    const id = await ensureSessionChat(browser, mock, CHATS_FILE, notesHistory);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(1500);
    const before = await navIndex();
    expect(before).toBeGreaterThan(-1);

    await s.page.getByTestId('header-open-sidebar-button').click();
    await expect(s.page.getByTestId('close-sidebar-button')).toBeVisible();
    await s.page.waitForTimeout(700);
    const drawer = await s.page.locator('#mobile-drawer').boundingBox();
    expect(drawer?.width).toBeGreaterThanOrEqual(PHONE.width - 1);
    expect(await navIndex(), 'opening the drawer is one history entry').toBe(before + 1);
    expect(new URL(s.page.url()).pathname).toBe(`/c/${id}`);

    await s.page.goBack();
    await s.page.waitForTimeout(800);
    await expect(s.page.getByTestId('close-sidebar-button')).toBeHidden();
    expect(new URL(s.page.url()).pathname, 'Back left the conversation').toBe(`/c/${id}`);
    expect(await navIndex()).toBe(before);
  } finally {
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});

test('a chat chosen from the drawer is one screen, and Back leaves it', async ({ browser }) => {
  test.setTimeout(180_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s = await open(browser, 'alex', { viewport: PHONE, hasTouch: true });
  const navIndex = () =>
    s.page.evaluate(
      () =>
        (window as unknown as { navigation?: { currentEntry?: { index: number } } }).navigation
          ?.currentEntry?.index ?? -1,
    );
  const trail: unknown[] = [];
  try {
    const id = await ensureSessionChat(browser, mock, CHATS_FILE, notesHistory);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(1500);
    const before = await navIndex();

    await s.page.getByTestId('header-open-sidebar-button').click();
    await expect(s.page.getByTestId('close-sidebar-button')).toBeVisible();
    const other = s.page
      .locator(`[data-testid="convo-item"]:not([data-conversation-id="${id}"])`)
      .first();
    await expect(other).toBeVisible();
    await other.click();
    await s.page.waitForTimeout(1500);
    await expect(s.page.getByTestId('close-sidebar-button')).toBeHidden();
    const chosen = new URL(s.page.url()).pathname;
    trail.push({ where: 'chosen', path: chosen, navIndex: await navIndex(), before });
    expect(chosen).toMatch(/^\/c\/(?!new)/);

    /* Back after a chat chosen from the drawer is a screen, never a no-op: if the drawer left an
       entry behind when the navigation took its place, Back steps over it and lands on the chat
       the person was reading before. */
    await s.page.goBack();
    await s.page.waitForTimeout(1200);
    trail.push({
      where: 'after-back',
      path: new URL(s.page.url()).pathname,
      navIndex: await navIndex(),
    });
    expect(trail[trail.length - 1]).toMatchObject({ path: `/c/${id}` });
  } finally {
    write('audit-128-drawer-nav.json', trail);
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});

test('the notes row sits where the model wrote it, and a reload does not move it', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const s: Session = await open(browser, 'alex', { viewport: DESKTOP });
  const shape = (page: Page) =>
    page.$$eval('[data-testid="message-body"]', (els) =>
      els.map((el) =>
        Array.from(el.children).map((c) =>
          [
            c.tagName.toLowerCase(),
            c.getAttribute('data-testid') ?? c.getAttribute('data-note') ?? '',
            (c.textContent ?? '').replace(/\s+/g, ' ').slice(0, 48),
          ].join(' '),
        ),
      ),
    );
  try {
    await mock.post('/_mock/head/reset');
    await letibotKeyFor(s.api);
    await mock.post('/_mock/head/status', { data: { [SEAT]: { state: 'idle' } } });
    await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEAT)}`);
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await send(s.page, 'e2e-live-notes what changed');
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(s.page);
    await waitForAnswer(s, id, '114 passed');
    await s.page.waitForTimeout(1200);
    const live = await shape(s.page);
    await s.page.goto(`/c/${id}`);
    await s.page.waitForTimeout(2500);
    const saved = await shape(s.page);
    write('audit-128-notes.json', { id, live, saved });

    const withNotes = live.find((body) => body.some((row) => row.includes('background-group')));
    expect(withNotes, 'the answer carries a background-updates row').toBeTruthy();
    const said = withNotes?.filter((row) => row.includes('Nothing pending.')) ?? [];
    const groupAt = withNotes?.findIndex((row) => row.includes('background-group')) ?? -1;
    /* The model wrote the sentence twice, once above its notes and once below: the page draws what
       it was given, once each, with the row of notes between them. */
    expect(said).toHaveLength(2);
    expect(groupAt).toBeGreaterThan(0);
    expect(groupAt).toBe(withNotes!.length - 2);
    /* And the same reply renders the same way from history as it did live. */
    expect(saved).toEqual(live);
  } finally {
    await mock.dispose().catch(() => undefined);
    await close(s);
  }
});
