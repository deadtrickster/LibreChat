import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';
import type { Page, Route, TestInfo } from '@playwright/test';

/*
 * The TV screen, driven only by the keys a remote sends (arrows, Enter, Escape as Back), with
 * every endpoint mocked. Each test also checks the 10-foot rules on what it shows: the focus
 * ring, text at least 28 px at 1080p (scaled), the 5% safe area, no sideways scroll.
 */

type Reminder = {
  id: string;
  text: string;
  kind: string;
  recurring: boolean;
  nextFireAt: string | null;
  state: string;
  policy?: { ownerMayCancel?: boolean; ownerMaySnooze?: boolean };
};

type Mock = {
  signedIn: boolean;
  approved: boolean;
  role: string;
  assistant: boolean;
  reminders: Reminder[];
  talks: string[];
  calls: string[];
};

const inMin = (n: number) => new Date(Date.now() + n * 60000).toISOString();
const agoMin = (n: number) => new Date(Date.now() - n * 60000).toISOString();

function baseReminders(): Reminder[] {
  return [
    {
      id: 'r1',
      text: 'Pasta timer',
      kind: 'timer',
      recurring: false,
      nextFireAt: inMin(4),
      state: 'scheduled',
    },
    {
      id: 'r2',
      text: 'Take out the bins',
      kind: 'reminder',
      recurring: true,
      nextFireAt: inMin(60 * 20),
      state: 'scheduled',
      policy: { ownerMayCancel: false, ownerMaySnooze: true },
    },
  ];
}

const MESSAGES = () => [
  {
    messageId: 'm1',
    isCreatedByUser: true,
    createdAt: agoMin(180),
    text: 'why is the sky blue',
    metadata: { assistant: { context: { id: 't0', label: 'why is the sky blue', mode: 'new' } } },
  },
  {
    messageId: 'm2',
    isCreatedByUser: false,
    createdAt: agoMin(179),
    text: 'Sunlight scatters off the air, and blue light scatters the most.',
    metadata: { assistant: {} },
  },
  {
    messageId: 'm3',
    isCreatedByUser: true,
    createdAt: agoMin(6),
    text: 'what can I cook with rice and eggs',
    metadata: { assistant: { context: { id: 't1', label: 'dinner ideas', mode: 'new' } } },
  },
  {
    messageId: 'm4',
    isCreatedByUser: false,
    createdAt: agoMin(5),
    text: 'Fried rice works well: cook the rice, scramble two eggs and fold them in with soy sauce.',
    metadata: { assistant: {} },
  },
];

const USER = { id: 'u-tv', name: 'Living room TV', role: 'ADULT' };

function sse(events: Array<[string, unknown]>): string {
  return events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

async function mockServer(page: Page, over: Partial<Mock> = {}): Promise<Mock> {
  const mock: Mock = {
    signedIn: true,
    approved: false,
    role: 'ADULT',
    assistant: true,
    reminders: baseReminders(),
    talks: [],
    calls: [],
    ...over,
  };
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    mock.calls.push(`${m} ${p}`);
    if (p === '/api/auth/refresh') {
      return mock.signedIn
        ? json(route, { token: 'tok', user: { ...USER, role: mock.role } })
        : route.fulfill({
            status: 200,
            contentType: 'text/plain',
            body: 'Refresh token not provided',
          });
    }
    if (p === '/api/auth/logout') {
      mock.signedIn = false;
      return json(route, { ok: true });
    }
    if (p === '/api/auth/device/code') {
      return json(route, {
        device_code: 'dev-1',
        user_code: 'WXYZ-2345',
        verification_uri: '/activate',
        verification_uri_complete: '/activate?code=WXYZ-2345',
        expires_in: 600,
        interval: 1,
      });
    }
    if (p === '/api/auth/device/token') {
      if (!mock.approved) {
        return json(route, { error: 'authorization_pending' }, 400);
      }
      mock.signedIn = true;
      return json(route, {
        token: 'tok',
        user: { _id: USER.id, name: USER.name, role: mock.role },
      });
    }
    if (p === '/api/assistant/me') {
      return mock.assistant
        ? json(route, {
            enabled: true,
            profile: { name: 'Robin', conversationId: 'conv-1', tz: 'UTC' },
          })
        : json(route, { error: 'off' }, 404);
    }
    if (p === '/api/assistant/context') {
      return json(route, {
        current: { id: 't1', label: 'dinner ideas', lastAt: agoMin(5) },
        newAfterMin: 10,
        defaultMode: 'continue',
      });
    }
    if (p === '/api/assistant/reminders' && m === 'GET') {
      return json(route, { reminders: mock.reminders, setForOthers: [] });
    }
    if (p === '/api/assistant/reminders' && m === 'POST') {
      const body = req.postDataJSON() as { text: string; inMinutes: number };
      const r: Reminder = {
        id: `t${mock.reminders.length + 1}`,
        text: body.text,
        kind: 'timer',
        recurring: false,
        nextFireAt: inMin(body.inMinutes),
        state: 'scheduled',
      };
      mock.reminders.push(r);
      return json(route, r);
    }
    const one = p.match(/^\/api\/assistant\/reminders\/([^/]+)(?:\/(done|snooze))?$/);
    if (one) {
      const r = mock.reminders.find((x) => x.id === one[1]);
      if (r) {
        const states: Record<string, string> = { snooze: 'snoozed', done: 'done' };
        r.state = states[one[2] ?? ''] ?? 'cancelled';
        if (one[2] === 'snooze') {
          r.nextFireAt = inMin(10);
        }
      }
      return json(route, r ?? {});
    }
    if (p === '/api/messages/conv-1') {
      return json(route, MESSAGES());
    }
    if (p === '/api/assistant/talk') {
      mock.talks.push(req.postDataBuffer()?.toString('latin1') ?? '');
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse([
          ['transcript', { text: 'set a timer for pasta' }],
          ['route', { tier: 0, rule: 'timer' }],
          [
            'context',
            {
              id: 'one-off',
              label: 'set a timer',
              mode: 'new',
              by: 'default',
              singleShot: true,
              next: null,
            },
          ],
          ['delta', { text: 'Timer set for 8 minutes.\n\nI will ring here on the TV.' }],
          [
            'action',
            {
              type: 'reminder_created',
              reminder: { id: 'r9', text: 'Pasta', nextFireAt: inMin(8), state: 'scheduled' },
            },
          ],
          ['done', {}],
        ]),
      });
    }
    return json(route, {}, 404);
  });
  return mock;
}

/** A multipart field from a recorded /talk body. */
function field(body: string, name: string): string | null {
  const m = body.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r]*)\\r\\n`));
  return m ? m[1] : null;
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.TV_SHOTS_DIR
    ? path.join(process.env.TV_SHOTS_DIR, info.project.name)
    : info.outputPath('shots');
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

const focusedId = (page: Page) =>
  page.evaluate(
    () => (document.activeElement as HTMLElement | null)?.getAttribute('data-tv-id') ?? null,
  );

/** The 10-foot rules on whatever is on screen now. */
async function checkScreen(page: Page) {
  const r = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const minPx = 28 * (vw / 1920) - 0.6;
    const small: string[] = [];
    const outside: string[] = [];
    const root = document.querySelector('.tv-root');
    if (!root) {
      return { error: 'no .tv-root' };
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent?.trim()) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        continue;
      }
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < minPx) {
        small.push(`${n.textContent.trim().slice(0, 30)}=${size}px`);
      }
    }
    const left = vw * 0.05 - 1;
    const right = vw * 0.95 + 1;
    const top = vh * 0.05 - 1;
    const bottom = vh * 0.95 + 1;
    const overlay = document.querySelector('.tv-overlay');
    const boxes = Array.from(
      root.querySelectorAll<HTMLElement>('[data-nav], .tv-top, .tv-list, .tv-answer, .tv-h1'),
    );
    for (const el of boxes) {
      if (el.closest('.tv-list') && el.classList.contains('tv-btn')) {
        continue;
      }
      if (overlay && !overlay.contains(el)) {
        continue;
      }
      const b = el.getBoundingClientRect();
      if (!b.width) {
        continue;
      }
      /* A focused button is drawn 5% larger; its layout box is what must sit inside. */
      const scale = el === document.activeElement ? 0.06 : 0;
      const dx = (b.width * scale) / 2;
      const dy = (b.height * scale) / 2;
      if (
        b.left + dx < left ||
        b.right - dx > right ||
        b.top + dy < top ||
        b.bottom - dy > bottom
      ) {
        outside.push(
          `${el.className || el.tagName} ${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.right)},${Math.round(b.bottom)}`,
        );
      }
    }
    const active = document.activeElement as HTMLElement | null;
    const ring = active && active !== document.body ? getComputedStyle(active).boxShadow : 'none';
    return {
      small,
      outside,
      sideways: document.documentElement.scrollWidth > vw + 1,
      ring,
      focused:
        active?.getAttribute('data-tv-id') ?? active?.textContent?.trim().slice(0, 20) ?? null,
    };
  });
  expect(r.error).toBeUndefined();
  expect(r.small, 'text under 28px at 1080p scale').toEqual([]);
  expect(r.outside, 'outside the 5% safe area').toEqual([]);
  expect(r.sideways, 'sideways scroll').toBe(false);
  expect(r.ring, `focus ring on ${r.focused}`).not.toBe('none');
}

async function openTv(page: Page, theme: string) {
  await page.goto(`/tv?theme=${theme}`);
  await expect(page.locator('.tv-root')).toBeVisible();
}

const themeOf = (info: TestInfo) => (info.project.name.endsWith('light') ? 'light' : 'dark');

test.describe('tv screen', () => {
  test('signs in with a code and lands on Home', async ({ page }, info) => {
    const mock = await mockServer(page, { signedIn: false });
    await openTv(page, themeOf(info));
    await expect(page.getByTestId('tv-user-code')).toHaveText('WXYZ-2345');
    await expect(page.getByTestId('tv-url')).toContainText('/activate');
    await expect(page.locator('.tv-qr svg')).toBeVisible();
    expect(await focusedId(page)).toBe('new-code');
    await checkScreen(page);
    await shot(page, info, '01-signin');
    mock.approved = true;
    await expect(page.locator('[data-tv-id="mic"]')).toBeVisible({ timeout: 10_000 });
    expect(await focusedId(page)).toBe('mic');
  });

  test('says when the server has no device sign-in yet', async ({ page }, info) => {
    await mockServer(page, { signedIn: false });
    await page.route('**/api/auth/device/code', (route) =>
      route.fulfill({ status: 404, body: '{}' }),
    );
    await openTv(page, themeOf(info));
    await expect(page.getByTestId('tv-signin-status')).toContainText('not available');
    await checkScreen(page);
  });

  test('Home: focus order and the context toggle', async ({ page }, info) => {
    await mockServer(page);
    await openTv(page, themeOf(info));
    await expect(page.locator('[data-tv-id="mic"]')).toBeFocused();
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await expect(page.locator('[data-tv-id="ctx-this"]')).toHaveAttribute('aria-checked', 'true');
    /* The chosen side is drawn filled, not only ticked. */
    await expect(page.locator('[data-tv-id="ctx-this"]')).toHaveClass(/(^| )tv-on( |$)/);
    await expect(page.locator('[data-tv-id="mic"]')).toHaveClass(/(^| )tv-mic-idle( |$)/);
    await expect(page.getByTestId('tv-next')).toContainText('Pasta timer');
    await checkScreen(page);
    await shot(page, info, '02-home');
    const keys = async (...list: string[]) => {
      for (const key of list) {
        await page.keyboard.press(key);
      }
      return focusedId(page);
    };
    expect(await keys('ArrowDown')).toBe('ctx-this');
    expect(await keys('ArrowLeft')).toBe('ctx-new');
    expect(await keys('ArrowLeft')).toBe('ctx-new');
    expect(await keys('ArrowRight')).toBe('ctx-this');
    expect(await keys('ArrowDown')).toMatch(/^open-|^read-aloud$/);
    expect(await keys('ArrowLeft', 'ArrowLeft', 'ArrowLeft')).toBe('open-recent');
    expect(await keys('ArrowRight')).toBe('open-reminders');
    expect(await keys('ArrowRight')).toBe('read-aloud');
    expect(await keys('ArrowRight')).toBe('open-account');
    expect(await keys('ArrowRight')).toBe('open-account');
    expect(await keys('ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp')).toMatch(/^ctx-/);
    expect(await keys('ArrowUp')).toBe('mic');
    expect(await keys('ArrowUp')).toBe('mic');
    expect(await keys('ArrowDown', 'ArrowLeft')).toBe('ctx-new');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-tv-id="ctx-new"]')).toHaveAttribute('aria-checked', 'true');
    /* The topic stays one press away. */
    await expect(page.locator('[data-tv-id="ctx-this"]')).toBeEnabled();
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await checkScreen(page);
    await shot(page, info, '03-home-new-chat');
  });

  test('tap to talk: listening, thinking, the answer, and what it did', async ({ page }, info) => {
    const mock = await mockServer(page);
    await openTv(page, themeOf(info));
    const mic = page.locator('[data-tv-id="mic"]');
    await expect(mic).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(mic).toHaveAttribute('data-phase', 'listening');
    await page.waitForTimeout(1200);
    await checkScreen(page);
    await shot(page, info, '04-listening');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tv-answer')).toContainText('Timer set for 8 minutes.');
    await expect(page.getByTestId('tv-answer')).toContainText('set a timer for pasta');
    await expect(page.getByTestId('tv-action')).toContainText('Pasta');
    await expect(mic).toHaveAttribute('data-phase', 'idle');
    expect(mock.talks).toHaveLength(1);
    expect(field(mock.talks[0], 'context')).toBe('continue');
    expect(field(mock.talks[0], 'contextId')).toBe('t1');
    expect(field(mock.talks[0], 'contextBy')).toBe('default');
    expect(mock.talks[0]).toContain('name="audio"');
    /* A one-off timer does not move the topic the toggle shows. */
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await checkScreen(page);
    await shot(page, info, '05-answer');
    await page.keyboard.press('ArrowRight');
    expect(await focusedId(page)).toBe('answer');
    await checkScreen(page);
  });

  test('hold to talk sends on release; Back while listening discards', async ({ page }, info) => {
    const mock = await mockServer(page);
    await openTv(page, themeOf(info));
    const mic = page.locator('[data-tv-id="mic"]');
    await expect(mic).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(mic).toHaveAttribute('data-phase', 'listening');
    await page.keyboard.press('Escape');
    await expect(mic).toHaveAttribute('data-phase', 'idle');
    expect(mock.talks).toHaveLength(0);
    await page.keyboard.down('Enter');
    await expect(mic).toHaveAttribute('data-phase', 'listening');
    await page.waitForTimeout(900);
    await page.keyboard.up('Enter');
    await expect(page.getByTestId('tv-answer')).toContainText('Timer set');
    expect(mock.talks).toHaveLength(1);
  });

  test('New chat by tap goes with the turn', async ({ page }, info) => {
    const mock = await mockServer(page);
    await openTv(page, themeOf(info));
    await expect(page.locator('[data-tv-id="mic"]')).toBeFocused();
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
    expect(await focusedId(page)).toBe('mic');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-tv-id="mic"]')).toHaveAttribute('data-phase', 'listening');
    /* Some audio first: a send with no recorded data is "Nothing was heard". */
    await page.waitForTimeout(800);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tv-answer')).toContainText('Timer set');
    expect(field(mock.talks[0], 'context')).toBe('new');
    expect(field(mock.talks[0], 'contextBy')).toBe('tap');
    expect(field(mock.talks[0], 'contextId')).toBeNull();
  });

  test('Recent: continue a topic, Back returns focus', async ({ page }, info) => {
    await mockServer(page);
    await openTv(page, themeOf(info));
    await expect(page.locator('[data-tv-id="mic"]')).toBeFocused();
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowLeft');
    }
    expect(await focusedId(page)).toBe('open-recent');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Recent' })).toBeVisible();
    await expect(page.getByTestId('tv-recent').locator('.tv-item')).toHaveCount(2);
    await expect(page.getByTestId('tv-recent').locator('.tv-item').first()).toContainText(
      'dinner ideas',
    );
    await checkScreen(page);
    await shot(page, info, '06-recent');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-tv-id="mic"]')).toBeVisible();
    expect(await focusedId(page)).toBe('open-recent');
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('tv-recent').locator('.tv-item').nth(1)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('why is the sky blue');
    await expect(page.locator('[data-tv-id="ctx-this"]')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('tv-answer')).toContainText('blue light scatters');
    expect(await focusedId(page)).toBe('mic');
  });

  test('Reminders: timers, rows by policy, Back', async ({ page }, info) => {
    const mock = await mockServer(page);
    await openTv(page, themeOf(info));
    await expect(page.locator('[data-tv-id="mic"]')).toBeFocused();
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowLeft');
    }
    await page.keyboard.press('ArrowRight');
    expect(await focusedId(page)).toBe('open-reminders');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Reminders' })).toBeVisible();
    expect(await focusedId(page)).toBe('timer-5');
    const rows = page.getByTestId('tv-reminder');
    await expect(rows).toHaveCount(2);
    /* The bins reminder may not be cancelled by its owner: no Cancel button. */
    await expect(rows.nth(1).getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    await expect(rows.nth(0).getByRole('button', { name: 'Cancel' })).toHaveCount(1);
    await checkScreen(page);
    await shot(page, info, '07-reminders');
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(3);
    expect(mock.calls).toContain('POST /api/assistant/reminders');
    await page.keyboard.press('ArrowDown');
    await expect(rows.nth(0).getByRole('button', { name: 'Done' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(rows).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-tv-id="mic"]')).toBeVisible();
    expect(await focusedId(page)).toBe('open-reminders');
  });

  test('the mic key from another screen goes Home and listens', async ({ page }, info) => {
    await mockServer(page);
    await openTv(page, themeOf(info));
    await expect(page.locator('[data-tv-id="mic"]')).toBeFocused();
    await expect(page.locator('[data-tv-id="ctx-this"]')).toContainText('dinner ideas');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    expect(await focusedId(page)).toBe('open-account');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible();
    await expect(page.locator('.tv-big').first()).toHaveText('Living room TV');
    expect(await focusedId(page)).toBe('sign-out');
    await checkScreen(page);
    await shot(page, info, '08-account');
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('letichat:tv-mic', { detail: { phase: 'down' } })),
    );
    await expect(page.locator('[data-tv-id="mic"]')).toHaveAttribute('data-phase', 'listening');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-tv-id="mic"]')).toHaveAttribute('data-phase', 'idle');
  });

  test('a ringing reminder takes focus; Back closes it', async ({ page }, info) => {
    const reminders = baseReminders();
    reminders[0].state = 'firing';
    reminders[0].nextFireAt = agoMin(0);
    const mock = await mockServer(page, { reminders });
    await openTv(page, themeOf(info));
    await expect(page.getByRole('alertdialog')).toContainText('Pasta timer');
    expect(await focusedId(page)).toBe('ring-done');
    await page.keyboard.press('ArrowRight');
    expect(await focusedId(page)).toBe('ring-snooze');
    await page.keyboard.press('ArrowRight');
    expect(await focusedId(page)).toBe('ring-snooze');
    await checkScreen(page);
    await shot(page, info, '09-ringing');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(await focusedId(page)).toBe('mic');
    expect(mock.calls.filter((c) => c.includes('/done') || c.includes('/snooze'))).toEqual([]);
  });

  test('a USER (kid-safe) device account gets the same Home', async ({ page }, info) => {
    await mockServer(page, { role: 'USER' });
    await openTv(page, themeOf(info));
    await expect(page.locator('[data-tv-id="mic"]')).toBeFocused();
    await expect(page.getByTestId('tv-notice')).toHaveCount(0);
  });

  test('says so when the assistant is off or the account is an admin', async ({ page }, info) => {
    const mock = await mockServer(page, { assistant: false });
    await openTv(page, themeOf(info));
    await expect(page.getByTestId('tv-notice')).toContainText('not turned on');
    expect(await focusedId(page)).toBe('retry');
    await checkScreen(page);
    await shot(page, info, '10-unavailable');
    mock.role = 'ADMIN';
    mock.calls.length = 0;
    await page.reload();
    await expect(page.getByTestId('tv-notice')).toContainText('admin account');
    expect(mock.calls).not.toContain('GET /api/assistant/me');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tv-user-code')).toBeVisible();
  });
});
