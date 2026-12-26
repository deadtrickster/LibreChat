import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { apiAs, MOCK_URL, PASSWORD, USERS } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * Rooms as a chat: a dm with an agent and a family room of people and agents. Grouped lines, day
 * separators, avatars and the agent badge, markdown with mentions and emoji, pictures that open
 * the lightbox, a details row, presence in a dm's header, and a one-row composer that offers
 * emoji. Kid's account, so its key stays out of the other specs.
 */
const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [884, 1104],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

const AGENT = 'helper@staging';
const FAMILY = 'project/f00dcafe1234';

/** A fixed clock time on a day relative to today, in epoch seconds. */
function at(daysAgo: number, hour: number, minute: number): number {
  const now = new Date();
  return (
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute).getTime() /
    1000
  );
}

const DM_LINES = [
  {
    author: AGENT,
    kind: 'external',
    to: 'operator',
    ts: at(1, 11, 4),
    text: 'Morning. Two things for today:\n\n1. the gate on `ik/rooms-design`\n2. the **reflow** sheets',
    unread: false,
  },
  {
    author: AGENT,
    kind: 'external',
    to: 'operator',
    ts: at(1, 11, 5),
    text: 'Both green :tada:',
    say: 'fyi',
    refs: [{ kind: 'evidence', id: '24f7b60c0' }],
    unread: false,
  },
  {
    author: 'operator',
    kind: 'operator',
    to: AGENT,
    ts: at(1, 22, 1),
    text: 'thanks :heart:',
    unread: false,
  },
  {
    author: AGENT,
    kind: 'external',
    to: 'operator',
    ts: at(0, 8, 15),
    text: 'Run it with\n\n```bash\nnpm run e2e -- 97-rooms-design\n```',
    unread: false,
  },
];

const FAMILY_LINES = [
  { author: 'alex', kind: 'operator', ts: at(1, 18, 30), text: 'Who is cooking tonight?' },
  {
    author: 'cook-helper@box2',
    kind: 'session',
    ts: at(1, 18, 31),
    thread: 1,
    text: 'Ideas for tonight:\n- pasta\n- soup :yum:',
  },
  { author: 'sam', kind: 'operator', ts: at(1, 18, 33), text: '@kid pasta please :+1:' },
  { author: 'kid', kind: 'operator', ts: at(1, 18, 34), text: 'yes!!' },
  {
    author: 'kid',
    kind: 'operator',
    ts: at(1, 18, 35),
    text: 'look what I drew',
    pictures: [
      { name: 'dragon.png', w: 640, h: 480, rgb: [220, 90, 60] },
      { name: 'castle-with-a-very-long-name.png', w: 300, h: 420, rgb: [60, 120, 200] },
    ],
  },
  { author: 'operator', kind: 'operator', ts: at(0, 9, 0), text: '@sam can you buy milk?' },
  { author: 'operator', kind: 'operator', ts: at(0, 9, 1), text: 'and bread' },
  {
    author: 'letibot@staging',
    kind: 'external',
    to: 'sam',
    ts: at(0, 9, 2),
    text: 'Added to the list for @sam: milk, bread.',
  },
  { author: 'sam', kind: 'operator', ts: at(0, 9, 10), text: 'on it @operator' },
].map((line) => ({ unread: false, ...line }));

const SEATS = [
  { name: AGENT, id: 'staging/cc-help', kind: 'external', state: 'idle', can_act: true },
  { name: 'letibot@staging', id: 'staging/cc-1', kind: 'external' },
  { name: 'cook-helper@box2', id: 'box2/s-cook', kind: 'session', state: 'rate_limited' },
  { name: 'sam', id: 'sam', kind: 'operator', box: 'staging' },
];

async function seed() {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      seats: SEATS,
      rooms: [
        { room: 'dm', members: 2, lines: DM_LINES },
        { room: FAMILY, label: 'family', members: 5, lines: FAMILY_LINES },
      ],
    },
  });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
  await mock.dispose();
}

async function letibotKey(api: APIRequestContext) {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function loggedIn(
  browser: Browser,
  width: number,
  height: number,
  theme: Theme,
  lang = 'en-US',
) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    hasTouch: width < 768,
    serviceWorkers: 'block',
  });
  await ctx.addInitScript(
    ({ chosen, language }) => {
      localStorage.setItem('color-theme', chosen);
      localStorage.setItem('lang', JSON.stringify(language));
    },
    { chosen: theme, language: lang },
  );
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByLabel(/Email|почт|E-Mail/i).fill(USERS.alex.email);
  await page.getByLabel(/Password|Пароль|Passwort/i).fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}

const roomsPanel = (page: Page) => page.getByTestId('letibot-rooms-panel');

/** The rail's button from `md`, the drawer's panel switcher below it. Both are toggles. */
async function openRoomsPanel(page: Page) {
  const panel = roomsPanel(page);
  await page.evaluate(() => sessionStorage.removeItem('letibot:open-room'));
  const rail = page.getByTestId('nav-panel-letibot-rooms');
  const mounted = await rail
    .waitFor({ state: 'attached', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (mounted && (await rail.isVisible().catch(() => false))) {
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

async function openDm(page: Page): Promise<Locator> {
  const panel = await openRoomsPanel(page);
  await panel.locator(`[data-testid="letibot-dm-row"][data-peer="${AGENT}"]`).click();
  await expect(panel.getByTestId('letibot-room-messages')).toBeVisible();
  await expect(panel.getByTestId('letibot-room-message').first()).toBeVisible();
  await page.waitForTimeout(400);
  return panel;
}

async function openFamily(page: Page): Promise<Locator> {
  const panel = await openRoomsPanel(page);
  await panel.locator(`[data-testid="letibot-room-row"][data-room="${FAMILY}"]`).click();
  await expect(panel.getByTestId('letibot-room-messages')).toBeVisible();
  await expect(panel.getByTestId('letibot-room-message').first()).toBeVisible();
  await page.waitForTimeout(400);
  return panel;
}

async function composeEmoji(page: Page) {
  const panel = await openFamily(page);
  const input = panel.getByTestId('letibot-room-input');
  await input.click();
  await input.pressSequentially('love it :hea');
  await expect(panel.getByTestId('letibot-room-emoji')).toBeVisible();
}

type Row = { id: string; arrange: (page: Page) => Promise<unknown>; lang?: string };
const ROWS: Row[] = [
  { id: 'rooms-design-dm', arrange: openDm },
  { id: 'rooms-design-group', arrange: openFamily },
  { id: 'rooms-design-composer', arrange: composeEmoji },
];

test.beforeAll(async () => {
  const { api } = await apiAs('alex');
  await letibotKey(api);
  await api.dispose();
});

test.beforeEach(async () => {
  await seed();
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const { ctx, page } = await loggedIn(browser, width, height, theme, row.lang);
          try {
            await row.arrange(page);
            /* The pointer rests where it clicked; a hover time there is not the layout. */
            await page.mouse.move(width - 2, height - 2);
            await shoot(page, row.id, row.id, testInfo);
            await checkReflow(page, { feature: row.id, surface: roomsPanel(page) });
          } finally {
            await ctx.close();
          }
        });
      }
    }
  });
}

test.describe('rooms design', () => {
  test('a dm reads as a chat with an agent', async ({ browser }, testInfo) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'light');
    try {
      const panel = await openDm(page);
      const header = panel.getByTestId('letibot-room-header');
      await expect(header).toHaveAttribute('data-presence', 'live');
      await expect(header).toContainText('helper');
      await expect(header).toContainText('live');
      await expect(header.getByTestId('letibot-room-agent-badge')).toHaveText('agent');

      const messages = panel.getByTestId('letibot-room-messages');
      /* No address line in a dm, no internal kind word anywhere. */
      await expect(panel.getByTestId('letibot-room-to')).toHaveCount(0);
      for (const word of ['external', 'operator', 'session', 'fyi']) {
        await expect(messages).not.toContainText(word);
      }
      /* Yesterday's two lines from the agent are one group, then mine, then today's. */
      const groups = messages.getByTestId('letibot-room-group');
      await expect(groups).toHaveCount(3);
      await expect(groups.nth(0).getByTestId('letibot-room-message')).toHaveCount(2);
      await expect(groups.nth(1)).toHaveAttribute('data-own', 'true');
      await expect(messages.getByTestId('letibot-room-day')).toHaveText(['Yesterday', 'Today']);
      await expect(groups.nth(0).locator('time').first()).toHaveText('11:04');
      await expect(groups.nth(1).locator('time').last()).toHaveText('22:01');

      /* Mine sit right of theirs: the bubble starts well past their avatar and name. */
      const theirs = await groups.nth(0).getByTestId('letibot-room-text').first().boundingBox();
      const mine = await groups.nth(1).getByTestId('letibot-room-text').boundingBox();
      expect(mine?.x ?? 0).toBeGreaterThan((theirs?.x ?? 0) + 40);
      /* A short line of mine is one line, not squeezed to its narrowest word. */
      expect(mine?.height ?? 99).toBeLessThan(30);

      const first = groups.nth(0).getByTestId('letibot-room-text').first();
      await expect(first.locator('ol > li')).toHaveCount(2);
      await expect(first.locator('code')).toHaveText('ik/rooms-design');
      await expect(first.locator('strong')).toHaveText('reflow');
      await expect(messages).toContainText('🎉');
      await expect(messages).toContainText('❤️');
      await expect(messages).not.toContainText(':heart:');
      await expect(messages.locator('pre code')).toContainText('npm run e2e');

      /* A click opens the line's details: seq, what it asks, the seat kind, evidence. */
      const green = groups.nth(0).getByTestId('letibot-room-message').nth(1);
      await green.getByTestId('letibot-room-text').click();
      const details = green.getByTestId('letibot-room-details');
      await expect(details).toContainText('#2');
      await expect(details).toContainText('fyi');
      await expect(details).toContainText('evidence 24f7b60c0');
      await shoot(page, 'rooms-design', 'dm-details', testInfo);

      await expect(panel.getByTestId('letibot-room-send')).toHaveText('Send');
      await expect(panel.getByTestId('letibot-room-input')).toHaveAttribute(
        'placeholder',
        'Message helper',
      );
    } finally {
      await ctx.close();
    }
  });

  test('a family room groups people and agents, with mentions, pictures and days', async ({
    browser,
  }, testInfo) => {
    const { ctx, page } = await loggedIn(browser, 1440, 900, 'dark');
    try {
      const panel = await openFamily(page);
      const header = panel.getByTestId('letibot-room-header');
      await expect(header).toContainText('family');
      await expect(header.getByTestId('letibot-room-header-detail')).toHaveText('5 members');
      await expect(
        header.getByTestId('letibot-room-facepile').getByTestId('letibot-room-avatar'),
      ).toHaveCount(4);

      const messages = panel.getByTestId('letibot-room-messages');
      await expect(messages.getByTestId('letibot-room-day')).toHaveText(['Yesterday', 'Today']);
      const groups = messages.getByTestId('letibot-room-group');
      await expect(groups.locator('[data-testid="letibot-room-author"]')).toHaveText([
        'alex',
        'cook-helper',
        'sam',
        'kid',
        'You',
        'letibot',
        'sam',
      ]);
      /* Kid's two lines are one group; mine are one group. */
      await expect(groups.nth(3).getByTestId('letibot-room-message')).toHaveCount(2);
      await expect(groups.nth(4).getByTestId('letibot-room-message')).toHaveCount(2);
      /* Agents carry the badge, people none. */
      await expect(messages.getByTestId('letibot-room-agent-badge')).toHaveCount(2);
      for (const person of [0, 2, 3, 6]) {
        await expect(groups.nth(person).getByTestId('letibot-room-agent-badge')).toHaveCount(0);
      }
      /* The reply quotes its root instead of being indented. */
      await expect(groups.nth(1).getByTestId('letibot-room-reply-to')).toContainText(
        'alex: Who is cooking tonight?',
      );
      await expect(groups.nth(1).locator('ul > li')).toHaveCount(2);
      await expect(groups.nth(1)).toContainText('😋');
      /* An agent's line to someone else says so in a group room. */
      await expect(groups.nth(5).getByTestId('letibot-room-to')).toHaveText('to sam');

      const mentions = messages.locator('[data-mention]');
      await expect(mentions).toHaveCount(4);
      await expect(messages.locator('[data-mention="operator"][data-me="true"]')).toHaveCount(1);
      await expect(messages).toContainText('👍');

      const pictures = groups.nth(3).getByTestId('letibot-room-picture');
      await expect(pictures).toHaveCount(2);
      await expect(groups.nth(3).getByTestId('letibot-room-picture-name')).toHaveText([
        'dragon.png',
        'castle-with-a-very-long-name.png',
      ]);
      const box = await pictures.first().boundingBox();
      expect(box?.width ?? 0).toBeGreaterThan(100);
      await shoot(page, 'rooms-design', 'family', testInfo);
      await pictures.first().click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await shoot(page, 'rooms-design', 'family-lightbox', testInfo);
    } finally {
      await ctx.close();
    }
  });

  test('a shortcode is offered as emoji, and a typed one is sent as typed', async ({ browser }) => {
    const { ctx, page } = await loggedIn(browser, 390, 844, 'light');
    try {
      const panel = await openFamily(page);
      const input = panel.getByTestId('letibot-room-input');
      await input.click();
      await input.pressSequentially('so :hea');
      const option = panel.getByTestId('letibot-room-emoji-option').first();
      await expect(option).toHaveAttribute('data-code', 'heart');
      await input.press('Enter');
      await expect(input).toHaveValue('so ❤️ ');
      await expect(panel.getByTestId('letibot-room-emoji')).toHaveCount(0);

      await input.fill('done :tada:');
      const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
      await panel.getByTestId('letibot-room-send').click();
      await expect(input).toHaveValue('');
      const mine = panel.locator('[data-testid="letibot-room-group"][data-own="true"]').last();
      await expect(mine).toContainText('done 🎉');
      const log: { method: string; path: string; body?: { text?: string } }[] = await (
        await mock.get('/_log')
      ).json();
      /* The line itself, not the read mark the open room posts beside it. */
      const posted = log.filter(
        (row) =>
          row.method === 'POST' &&
          row.path.startsWith(`/head/v1/rooms/`) &&
          row.path.endsWith('/messages'),
      );
      expect(posted[posted.length - 1]?.body?.text).toBe('done :tada:');
      await mock.dispose();
    } finally {
      await ctx.close();
    }
  });

  for (const [lang, send, today, hint] of [
    ['ru', 'Отправить', 'Сегодня', 'Написать helper'],
    ['de', 'Senden', 'Heute', 'Nachricht an helper'],
  ] as const) {
    test(`the room speaks ${lang}, on a 24-hour clock`, async ({ browser }, testInfo) => {
      const { ctx, page } = await loggedIn(browser, 1440, 900, 'light', lang);
      try {
        const panel = await openDm(page);
        await expect(panel.getByTestId('letibot-room-send')).toHaveText(send);
        await expect(panel.getByTestId('letibot-room-day').last()).toHaveText(today);
        /* The placeholder reads whole in the 300 px panel, not cut by an ellipsis. */
        const input = panel.getByTestId('letibot-room-input');
        await expect(input).toHaveAttribute('placeholder', hint);
        const fits = await input.evaluate((el: HTMLTextAreaElement) => {
          const style = getComputedStyle(el);
          const ctx = document.createElement('canvas').getContext('2d');
          if (ctx == null) {
            return false;
          }
          ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const room =
            el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          return ctx.measureText(el.placeholder).width <= room;
        });
        expect(fits).toBe(true);
        await expect(
          panel.getByTestId('letibot-room-group').nth(1).locator('time').last(),
        ).toHaveText('22:01');
        await shoot(page, 'rooms-design', `dm-${lang}`, testInfo);
      } finally {
        await ctx.close();
      }
    });
  }
});
