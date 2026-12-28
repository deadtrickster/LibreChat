import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import {
  apiAs,
  close,
  ensureSessionChat,
  MOCK_URL,
  open,
  PASSWORD,
  storedChatId,
  unfoldDock,
  USERS,
  viewports,
} from './helpers';
import type { Session } from './helpers';
import {
  BOARDS_SEED,
  BOARD_CARD,
  notesHistory,
  PINNED_ROOM,
  PROJECTS,
  ROOM_LINES,
  SEED_SEAT,
  SESSIONS,
} from './head-seeds';

/**
 * The audit loop's pane shots: the surfaces around spec 89's session — the new chat landing, a
 * native chat, the sidebar on its chat list, the settings dialog's tabs, the sessions, rooms,
 * boards and projects panels, the boards page, the card dock open and folded, the artifacts panel
 * and the session chat with its sidebar closed or on its rail. Nothing here asserts the look; the
 * shots are the output, one per pane, named with its viewport and theme. A pane that cannot be
 * arranged is written to failures-<viewport-theme>.txt and the round goes on.
 *
 * E2E_VIEWPORTS, E2E_THEMES, E2E_PANES and E2E_SETTINGS choose a round's slice of the matrix.
 */
const SEAT = SEED_SEAT;
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'ui-audit-shots');
const REPORT = process.env.E2E_REPORT_DIR ?? os.tmpdir();
const CHAT_FILE = path.join(REPORT, 'ui-audit-chat.json');
/** The session chat the shot specs share, named in the report dir: whichever spec runs first builds it. */
const SESSION_CHAT_FILE = path.join(REPORT, 'ugly-chat.json');

/** Three viewports a round; later rounds rotate the rest of the width matrix through. */
const VIEWPORTS = viewports(process.env.E2E_VIEWPORTS) ?? [
  [390, 844],
  [884, 1104],
  [1280, 720],
];
const THEMES = (process.env.E2E_THEMES ?? 'light,dark').split(',');
const PANES = new Set(
  (
    process.env.E2E_PANES ??
    'chat,nosidebar,newchat,newletibot,native,sidebar,settings,sessions,rooms,boards,projects,dock,artifacts'
  ).split(','),
);
const SETTINGS = (process.env.E2E_SETTINGS ?? 'account,chat,general,speech').split(',');

async function seedSurroundings(mock: APIRequestContext) {
  await mock.post('/_mock/head/reset');
  await mock.post('/_mock/head/sessions', { data: { sessions: SESSIONS } });
  await mock.post('/_mock/head/projects', { data: { projects: PROJECTS } });
  await mock.post('/_mock/head/cards', { data: { [SEAT]: [BOARD_CARD] } });
  await mock.post('/_mock/head/notice', {
    data: {
      [SEAT]: {
        version: 1,
        level: 'info',
        kind: 'provider',
        text: 'deepseek41 is back: the outage wait ended and the session resumed',
        since_ms: 90_000,
        model: SEAT,
      },
    },
  });
  await mock.post('/_mock/head/rooms', { data: { rooms: [PINNED_ROOM] } });
  for (const line of ROOM_LINES) {
    await mock.post('/_mock/head/rooms/say', { data: { room: 'host', ...line } });
  }
  await mock.post('/_mock/head/seats', { data: BOARDS_SEED });
}

async function login(
  browser: Browser,
  viewport: [number, number],
  theme: string,
  nav: boolean,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    viewport: { width: viewport[0], height: viewport[1] },
    hasTouch: viewport[0] < 1024,
  });
  await context.addInitScript(
    ({ shown, chosen }) => {
      try {
        /* v0.9 keeps the sidebar under its own key; `navVisible` is the older name. */
        localStorage.setItem('unifiedSidebarExpanded', shown);
        localStorage.setItem('navVisible', shown);
        localStorage.setItem('color-theme', chosen);
      } catch {
        /* a sandboxed frame */
      }
    },
    { shown: String(nav), chosen: theme },
  );
  const page = await context.newPage();
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS.alex.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

async function shoot(page: Page, name: string) {
  await page.waitForTimeout(1_600);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  await recordSmall(page, name);
  await recordGeometry(page, name);
}

/**
 * Every visible control under 40 px in either direction, measured in the DOM: the checklist's tap
 * rule is a measurement, and the picture cannot show the box a bare glyph carries. An inline link
 * inside running text is exempt and is left out. The closed sidebar's controls are listed too: they
 * are off-canvas, not on the shot, and are left out when the picture is judged. The box a finger
 * reaches is the element's own, or the box an absolutely positioned `::before` or `::after` of its
 * own draws around it (a switch keeps a 40px target that way on a touch screen).
 */
async function recordSmall(page: Page, name: string) {
  const small = await page.evaluate(() => {
    const hit = (el: Element) => {
      const r = el.getBoundingClientRect();
      let w = r.width;
      let h = r.height;
      for (const pseudo of ['::before', '::after'] as const) {
        const s = getComputedStyle(el, pseudo);
        if (s.position !== 'absolute' || s.content === 'none' || s.content === 'normal') {
          continue;
        }
        const pw = parseFloat(s.width);
        const ph = parseFloat(s.height);
        if (Number.isFinite(pw)) {
          w = Math.max(w, pw);
        }
        if (Number.isFinite(ph)) {
          h = Math.max(h, ph);
        }
      }
      return { w, h };
    };
    const out: { tag: string; label: string; w: number; h: number }[] = [];
    const nodes = document.querySelectorAll<HTMLElement>(
      'button, [role="button"], [role="switch"], input, select, a[href]',
    );
    for (const el of Array.from(nodes)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        continue;
      }
      if (r.bottom < 0 || r.top > window.innerHeight) {
        continue;
      }
      if (el.closest('[data-testid="message-body"]') && el.tagName === 'A') {
        continue;
      }
      const { w, h } = hit(el);
      if (Math.round(w) >= 40 && Math.round(h) >= 40) {
        continue;
      }
      const label =
        el.getAttribute('aria-label') ??
        el.getAttribute('data-testid') ??
        (el.textContent ?? '').trim().slice(0, 28);
      out.push({
        tag: el.tagName.toLowerCase(),
        label,
        w: Math.round(w),
        h: Math.round(h),
      });
    }
    return out.slice(0, 60);
  });
  fs.writeFileSync(path.join(SHOTS, `small-${name}.json`), JSON.stringify(small));
}

/**
 * Where the fixed chrome sits on a shot: the header, its overflow menu's button, the card island
 * and the message rail, so an overlap is measured from the file and not guessed from the picture.
 */
async function recordGeometry(page: Page, name: string) {
  const rects = await page.evaluate(() => {
    const pick = (selector: string) =>
      Array.from(document.querySelectorAll(selector))
        .map((el) => {
          const r = el.getBoundingClientRect();
          return {
            x: Math.round(r.left),
            y: Math.round(r.top),
            w: Math.round(r.width),
            h: Math.round(r.height),
          };
        })
        .filter((r) => r.w > 0 && r.h > 0);
    return {
      header: pick('[data-testid="chat-header"]'),
      overflowMenu: pick('[data-testid="header-overflow-menu"]'),
      island: pick('[data-testid="card-island"]'),
      messageNav: pick('nav[aria-keyshortcuts="Shift+Alt+M"]'),
    };
  });
  fs.writeFileSync(path.join(SHOTS, `geom-${name}.json`), JSON.stringify(rects));
}

/** The pointer rests where it clicked, lighting a rail item's hover in the shot: park it on the
 *  composer's corner, where nothing highlights. */
async function parkPointer(page: Page) {
  const viewport = page.viewportSize();
  if (viewport) {
    await page.mouse.move(viewport.width - 4, viewport.height - 4);
  }
}

/** The sidebar on its chat list; a landscape phone folds it to the rail, whose button opens it. */
async function openSidebar(page: Page) {
  const openButton = page.getByTestId('header-open-sidebar-button').filter({ visible: true });
  const filter = page.getByTestId('chat-filter-menu').filter({ visible: true });
  const rail = page
    .getByTestId('nav-rail')
    .getByTestId('open-sidebar-button')
    .filter({ visible: true });
  await expect(openButton.or(filter).or(rail).first()).toBeVisible();
  if (
    await rail
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await rail.first().click();
    await page.waitForTimeout(500);
  }
  if (
    await filter
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    return;
  }
  if (
    await openButton
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await openButton.first().click();
    await page.waitForTimeout(400);
  }
  const switcher = page.getByTestId('panel-switcher-button').filter({ visible: true });
  if (
    !(await filter
      .first()
      .isVisible()
      .catch(() => false)) &&
    (await switcher
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await switcher.first().click();
    await page.getByText('Chats', { exact: true }).last().click();
    await page.waitForTimeout(400);
  }
  await parkPointer(page);
}

async function openPanel(page: Page, id: string, label: string) {
  const direct = page.getByTestId(`nav-panel-${id}`).filter({ visible: true });
  if (
    await direct
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await direct.first().click();
  } else {
    await openSidebar(page);
    const rail = page.getByTestId(`nav-panel-${id}`).filter({ visible: true });
    if (
      await rail
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await rail.first().click();
    } else {
      const switcher = page.getByTestId('panel-switcher-button').filter({ visible: true });
      await switcher.first().click();
      await page.getByText(label, { exact: true }).last().click();
    }
  }
  await page.waitForTimeout(600);
  await parkPointer(page);
}

const projectsPanel = (page: Page) => page.getByTestId('letibot-projects-panel');
const projectSessions = (page: Page) => page.getByTestId('letibot-project-sessions');

async function openStroppy(page: Page) {
  /* openPanel toggles: with the list up from the step before, it closed the panel and the row's
   * click waited 15 s for nothing (the `projects-page` step, at every width). */
  if (
    !(await projectsPanel(page)
      .isVisible()
      .catch(() => false))
  ) {
    await openPanel(page, 'letibot-projects', 'Projects');
  }
  if (
    !(await projectSessions(page)
      .isVisible()
      .catch(() => false))
  ) {
    await page
      .locator('[data-testid="letibot-project-row"][data-project="stroppy"]')
      .getByRole('button')
      .first()
      .click();
  }
  await expect(projectSessions(page)).toBeVisible();
  return projectsPanel(page);
}

/**
 * One shot. `arrange` starts from wherever the page is: most steps begin with a goto, and a step
 * that continues the one before it says so. `needs` names the chat a step cannot run without.
 */
type Step = {
  pane: string;
  shot: string;
  needs?: 'session' | 'native';
  arrange: (page: Page) => Promise<void>;
};
const step = (
  pane: string,
  shot: string,
  arrange: (page: Page) => Promise<void>,
  needs?: 'session' | 'native',
): Step => ({ pane, shot, needs, arrange });

let nativeChat = '';
let sessionChat = '';

async function openSessionChat(page: Page) {
  await page.goto(`/c/${sessionChat}`);
  await expect(page.getByTestId('message-body').first()).toBeVisible({ timeout: 30_000 });
}

async function openNativeChat(page: Page) {
  await page.goto(`/c/${nativeChat}`);
  await expect(page.getByTestId('message-body').first()).toBeVisible({ timeout: 30_000 });
}

const STEPS: Step[] = [
  /* The session chat as this width keeps its sidebar, then on the rail between md and lg. */
  step(
    'chat',
    'session-chat',
    async (page) => {
      await openSessionChat(page);
      await page.waitForTimeout(1_200);
    },
    'session',
  ),
  step('newchat', 'new-chat', async (page) => {
    await page.goto('/c/new');
    await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  }),
  step('newletibot', 'new-letibot', async (page) => {
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SEAT)}`);
    await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  }),
  step(
    'native',
    'native-chat',
    async (page) => {
      await openNativeChat(page);
      await page.waitForTimeout(800);
    },
    'native',
  ),
  step(
    'sidebar',
    'sidebar',
    async (page) => {
      await openNativeChat(page);
      await openSidebar(page);
    },
    'native',
  ),
  ...SETTINGS.map((section) =>
    step('settings', `settings-${section}`, async (page) => {
      await page.goto(`/c/new?settings=${section}`);
      await expect(page.getByTestId('settings-dialog')).toBeVisible({ timeout: 20_000 });
    }),
  ),
  step('sessions', 'sessions-panel', async (page) => {
    await page.goto('/c/new');
    await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await openPanel(page, 'letibot-sessions', 'Sessions');
    await expect(page.getByTestId('letibot-sessions-panel')).toBeVisible({ timeout: 20_000 });
  }),
  step(
    'rooms',
    'rooms-list',
    async (page) => {
      await openSessionChat(page);
      await openPanel(page, 'letibot-rooms', 'Rooms');
    },
    'session',
  ),
  /* Continues the room list: no goto, the first room opens in the panel. */
  step('rooms', 'rooms-room', async (page) => {
    await page.getByTestId('letibot-room-row').first().click();
    await expect(page.getByTestId('letibot-room-message').last()).toBeVisible();
  }),
  step(
    'boards',
    'boards-seat',
    async (page) => {
      await openSessionChat(page);
      await openPanel(page, 'letibot-boards', 'Boards');
      await expect(page.getByTestId('letibot-seat-row').first()).toBeVisible();
      const seat = page.locator('[data-testid="letibot-seat-row"][data-seat="box1/cc-1"]');
      await (
        (await seat.count()) > 0 ? seat.first() : page.getByTestId('letibot-seat-row').first()
      ).click();
    },
    'session',
  ),
  /* The board's own page, as the panel's expand opens it. */
  step('boards', 'boards-page', async (page) => {
    await page.goto(`/boards?seat=${encodeURIComponent('box1/cc-1')}`);
    await page.waitForTimeout(2_500);
  }),
  step('projects', 'projects-list', async (page) => {
    await page.goto('/c/new');
    await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await openPanel(page, 'letibot-projects', 'Projects');
    await expect(page.getByTestId('letibot-project-row')).toHaveCount(4);
  }),
  step('projects', 'projects-page', async (page) => {
    await openStroppy(page);
    await expect(page.getByTestId('letibot-seat-todo-row')).toHaveCount(3);
  }),
  step('projects', 'projects-new', async (page) => {
    const panel = await openStroppy(page);
    await panel.getByTestId('letibot-project-new').click();
    await expect(panel.getByTestId('letibot-project-new-session')).toBeVisible();
  }),
  step(
    'dock',
    'dock-open',
    async (page) => {
      await openSessionChat(page);
      if (
        !(await page
          .getByTestId('card-dock')
          .isVisible()
          .catch(() => false))
      ) {
        /* A phone keeps its open cards as a count in the corner of the chat; that opens the dock. */
        await page.getByTestId('card-island').first().click();
      }
      await expect(page.getByTestId('card-dock')).toBeVisible({ timeout: 15_000 });
      /* A phone or a landscape phone starts the dock folded to one line; one tap opens it. */
      await unfoldDock(page);
    },
    'session',
  ),
  /* Continues the open dock: its collapse button folds the card to a pill. */
  step('dock', 'dock-folded', async (page) => {
    await page.getByTestId('card-collapse').click();
    await expect(page.getByTestId('card-expand')).toBeVisible();
  }),
  step(
    'artifacts',
    'artifacts-panel',
    async (page) => {
      await openSessionChat(page);
      await openPanel(page, 'artifacts-gallery', 'Artifacts');
      await expect(page.getByTestId('artifacts-gallery')).toBeVisible({ timeout: 20_000 });
    },
    'session',
  ),
];

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  nativeChat = storedChatId(CHAT_FILE);
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  sessionChat = await ensureSessionChat(browser, mock, SESSION_CHAT_FILE, notesHistory);
  if (!nativeChat) {
    const { api } = await apiAs('alex');
    const s = (await open(browser, 'alex', { viewport: { width: 1280, height: 900 } })) as Session;
    await s.page.goto('/c/new');
    await expect(s.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await s.page.getByTestId('text-input').fill('e2e-audit native chat: which box is free?');
    await s.page.getByTestId('send-button').click();
    await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    nativeChat = s.page.url().match(/\/c\/([^/?#]+)/)?.[1] ?? '';
    expect(nativeChat.length, `native chat id from ${s.page.url()}`).toBeGreaterThan(3);
    await expect
      .poll(
        async () => {
          const res = await s.api.get(`/api/messages/${nativeChat}`);
          const list = res.ok() ? await res.json() : [];
          return (
            Array.isArray(list) &&
            list.some(
              (m: { isCreatedByUser?: boolean; unfinished?: boolean }) =>
                !m.isCreatedByUser && !m.unfinished,
            )
          );
        },
        { timeout: 60_000, message: 'native reply saved' },
      )
      .toBe(true);
    fs.writeFileSync(CHAT_FILE, JSON.stringify({ id: nativeChat }));
    await close(s);
    await api.dispose();
  }
  await seedSurroundings(mock);
  await mock.dispose();
});

for (const [width, height] of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${width}x${height}-${theme}`;
    test(`audit ${tag}`, async ({ browser }) => {
      test.setTimeout(240_000);
      fs.mkdirSync(SHOTS, { recursive: true });
      fs.rmSync(path.join(SHOTS, `failures-${tag}.txt`), { force: true });
      const fail = (shot: string, error: unknown) =>
        fs.appendFileSync(
          path.join(SHOTS, `failures-${tag}.txt`),
          `${shot}: ${String((error as Error)?.message ?? error).split('\n')[0]}\n`,
        );
      const { context, page } = await login(browser, [width, height], theme, width >= 768);
      try {
        for (const { pane, shot, needs, arrange } of STEPS) {
          const missing =
            (needs === 'session' && !sessionChat) || (needs === 'native' && !nativeChat);
          /* A step whose frame another step already is would only shoot it twice: the sidebar is
           * open from md up already, and a phone's chat starts with its cards folded. */
          const sameFrame =
            (shot === 'sidebar' && width >= 768) || (shot === 'dock-folded' && width < 768);
          if (!PANES.has(pane) || missing || sameFrame) {
            continue;
          }
          /* Said before the step runs, so a step that fails leaves a planned shot missing. */
          fs.appendFileSync(path.join(SHOTS, 'planned.txt'), `${shot}-${tag}\n`);
          try {
            await arrange(page);
            await shoot(page, `${shot}-${tag}`);
          } catch (error) {
            fail(`${shot}-${tag}`, error);
          }
        }
      } finally {
        await context.close();
      }
      /* Below md the sidebar is a closed drawer in every shot: no frame of its own. */
      if (PANES.has('nosidebar') && sessionChat && width >= 768) {
        fs.appendFileSync(path.join(SHOTS, 'planned.txt'), `chat-nosidebar-${tag}\n`);
        const bare = await login(browser, [width, height], theme, false);
        try {
          await openSessionChat(bare.page);
          await shoot(bare.page, `chat-nosidebar-${tag}`);
        } catch (error) {
          fail(`chat-nosidebar-${tag}`, error);
        } finally {
          await bare.context.close();
        }
      }
    });
  }
}
