import crypto from 'crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { MOCK_URL, apiAs, close, expectAlive, open } from './helpers';

/**
 * The personal assistant end to end on the mock model: a reminder said by voice fires on the
 * wall clock and reaches the push service and the pinned chat; snooze; a parent's reminder for a
 * kid; a tier 1 answer; a queued handoff; and each kid safety level on a page fetch, with the
 * entry the parent sees. Needs a stack started with STAGING_ASSISTANT_SCHEDULER=on.
 */
const MOCK_PUSH = 'mock:8000';
const TZ = 'Europe/Berlin';

type LogEntry = { t: number; method: string; path: string; headers?: Record<string, string> };

async function mockLog(): Promise<LogEntry[]> {
  const api = await pwRequest.newContext();
  try {
    const res = await api.get(`${MOCK_URL}/_log`);
    return res.ok() ? ((await res.json()) as LogEntry[]) : [];
  } finally {
    await api.dispose();
  }
}

const pushesTo = async (path: string) =>
  (await mockLog()).filter((e) => e.method === 'POST' && e.path === path);

async function subscribe(api: APIRequestContext, path: string) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const res = await api.post('/api/push/subscribe', {
    data: {
      endpoint: `http://${MOCK_PUSH}${path}`,
      keys: {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: crypto.randomBytes(16).toString('base64url'),
      },
    },
  });
  expect(res.ok(), `subscribe ${res.status()}`).toBeTruthy();
}

async function talk(api: APIRequestContext, text: string) {
  const res = await api.post('/api/assistant/talk', { data: { text, tz: TZ } });
  expect(res.ok(), `talk ${res.status()}: ${await res.text()}`).toBeTruthy();
  return res.json();
}

async function openAssistant(page: Page) {
  await page.getByTestId('assistant-row').click();
  await expect(page.getByTestId('assistant-dock')).toBeVisible({ timeout: 15_000 });
}

async function guard(admin: APIRequestContext, kidId: string, guardianId: string) {
  const res = await admin.put(`/api/assistant/family/${kidId}/guardianship`, {
    data: { guardians: [guardianId], ageBand: 'child8' },
  });
  expect(res.ok(), `guardianship ${res.status()}`).toBeTruthy();
}

test.describe('personal assistant', () => {
  test.describe.configure({ mode: 'serial' });

  test('a reminder said by voice fires on time, rings by push and lands in the pinned chat', async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex');
    await subscribe(alex.api, '/push/e2e-assistant-alex');
    const take = Buffer.concat([
      Buffer.from('RIFF....WAVE'),
      Buffer.from('e2e-say: remind me to stretch in 3 seconds\n'),
    ]);
    const started = Date.now();
    const res = await alex.api.post('/api/assistant/talk', {
      multipart: { audio: { name: 'take.wav', mimeType: 'audio/wav', buffer: take }, tz: TZ },
    });
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = await res.json();
    expect(body.transcript).toBe('remind me to stretch in 3 seconds');
    expect(body.route).toMatchObject({ tier: 1, decidedBy: 'qwen4' });
    expect(body.actions[0]).toMatchObject({
      type: 'reminder_created',
      reminder: { text: 'stretch' },
    });
    expect(body.text).toMatch(/^OK, stretch: today \d\d:\d\d\.$/);
    expect(body.timings.msStt).not.toBeNull();

    /* A reused stack holds earlier pushes (the mock keeps the last 200) and running timers: this
     ring is the one sent after the request, held a day. */
    const reminderRing = async () =>
      (await pushesTo('/push/e2e-assistant-alex'))
        .filter((e) => e.t * 1000 >= started - 1000)
        .find((e) => Number(e.headers?.ttl) > 20 * 3600);
    await expect.poll(reminderRing, { timeout: 20_000 }).toBeTruthy();
    const firedAfter = Date.now() - started;
    expect(firedAfter, 'fired within 5 s of due').toBeLessThan(3_000 + 5_000 + 2_000);
    const ring = (await reminderRing()) as LogEntry;
    expect(ring.headers?.urgency).toBe('high');

    await openAssistant(alex.page);
    const card = alex.page
      .getByTestId('assistant-reminder-card')
      .filter({ hasText: 'stretch' })
      .last();
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(alex.page.getByTestId('assistant-via').first()).toBeVisible();
    await expect(
      alex.page.getByTestId('assistant-chip-ringing').filter({ hasText: 'stretch' }).first(),
    ).toBeVisible();

    // Snooze from the pinned card: the reminder waits ten minutes and the chip says so.
    await card.getByTestId('assistant-reminder-snooze').click();
    await expect(card.getByTestId('assistant-reminder-result')).toBeVisible();
    const list = await (await alex.api.get('/api/assistant/reminders')).json();
    expect(
      list.reminders.find((r: { id: string }) => r.id === body.actions[0].reminder.id),
    ).toMatchObject({
      state: 'snoozed',
      snoozes: 1,
    });
    await expectAlive(alex);
    await close(alex);
  });

  test('a ring shows its chip at once, not on the next 30 s poll', async ({ browser }) => {
    const alex = await open(browser, 'alex');
    await openAssistant(alex.page);
    const body = await talk(alex.api, 'remind me to wave in 4 seconds');
    expect(body.actions[0]).toMatchObject({ type: 'reminder_created', reminder: { text: 'wave' } });
    const card = alex.page
      .getByTestId('assistant-reminder-card')
      .filter({ hasText: 'wave' })
      .last();
    await expect(card).toBeVisible({ timeout: 20_000 });
    const rang = Date.now();
    await expect(
      alex.page.getByTestId('assistant-chip-ringing').filter({ hasText: 'wave' }).first(),
    ).toBeVisible({ timeout: 30_000 });
    expect(Date.now() - rang, 'ringing chip within 3 s of the ring').toBeLessThan(3_000);
    const done = await alex.api.post(
      `/api/assistant/reminders/${body.actions[0].reminder.id}/done`,
    );
    expect(done.ok(), `done ${done.status()}`).toBeTruthy();
    await expectAlive(alex);
    await close(alex);
  });

  test('typed in the Assistant chat: a timer by rule, a model answer, a queued handoff', async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex');
    await openAssistant(alex.page);
    const input = alex.page.getByTestId('text-input');
    await input.fill('timer 5 min');
    await input.press('Enter');
    await expect(alex.page.getByText('Timer set for 5 min.').last()).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      alex.page
        .getByTestId('assistant-chip-timer')
        .filter({ hasText: /4:5\d|5:00/ })
        .first(),
    ).toBeVisible();

    await input.fill('what is the capital of France');
    await input.press('Enter');
    await expect(
      alex.page.getByText('Mock assistant: what is the capital of France').last(),
    ).toBeVisible({
      timeout: 15_000,
    });

    await input.fill('e2e-handoff compare three backup tools and write it up');
    await input.press('Enter');
    await expect(alex.page.getByTestId('assistant-work-card').last()).toContainText('Queued', {
      timeout: 15_000,
    });
    const queued = await (await alex.api.get('/api/assistant/handoffs')).json();
    expect(queued.handoffs[0]).toMatchObject({ state: 'queued' });

    const answer = await talk(alex.api, 'what is the capital of Germany');
    expect(answer.route).toEqual({ tier: 1, rule: 'model', decidedBy: 'qwen4' });
    await expectAlive(alex);
    await close(alex);
  });

  test('a parent sets a kid reminder: the kid sees who set it, snoozes twice, cannot cancel', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const { api: admin, userId: alexId } = await apiAs('alex');
    const { api: kidApi, userId: kidId } = await apiAs('kid');
    await guard(admin, kidId, alexId);
    await subscribe(admin, '/push/e2e-assistant-guardian');

    const alex = await open(browser, 'alex');
    await openAssistant(alex.page);
    await alex.page.getByTestId('assistant-reminders-open').click();
    const form = alex.page.getByTestId(`assistant-new-reminder-${kidId}`);
    await form.getByTestId(`assistant-new-reminder-${kidId}-text`).fill('Practice piano');
    const local = new Date(Date.now() + 2 * 3600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const when = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`;
    await form.getByTestId(`assistant-new-reminder-${kidId}-when`).fill(when);
    await form.getByTestId(`assistant-new-reminder-${kidId}-save`).click();
    await expect(
      alex.page.getByTestId('assistant-kid-reminders').getByText('Practice piano').first(),
    ).toBeVisible({ timeout: 10_000 });

    const kidList = await (await kidApi.get('/api/assistant/reminders')).json();
    const piano = kidList.reminders.find((r: { text: string }) => r.text === 'Practice piano');
    expect(piano).toMatchObject({
      createdBy: alexId,
      policy: { ownerMayCancel: false, maxSnoozes: 2 },
    });
    expect((await kidApi.delete(`/api/assistant/reminders/${piano.id}`)).status()).toBe(403);

    // One that rings now: the kid snoozes it twice and the guardian hears about it.
    const soon = await (
      await admin.post('/api/assistant/reminders', {
        data: { text: 'Feed the cat', inSeconds: 2, forUserId: kidId },
      })
    ).json();
    await expect
      .poll(
        async () =>
          (await (await kidApi.get('/api/assistant/reminders')).json()).reminders.find(
            (r: { id: string }) => r.id === soon.id,
          )?.state,
        { timeout: 20_000 },
      )
      .toBe('delivered');
    expect(
      (
        await kidApi.post(`/api/assistant/reminders/${soon.id}/snooze`, { data: { minutes: 1 } })
      ).ok(),
    ).toBeTruthy();
    await expect
      .poll(
        async () =>
          (await (await kidApi.get('/api/assistant/reminders')).json()).reminders.find(
            (r: { id: string }) => r.id === soon.id,
          )?.state,
        { timeout: 90_000 },
      )
      .toBe('delivered');
    const secondSnooze = Date.now();
    expect(
      (
        await kidApi.post(`/api/assistant/reminders/${soon.id}/snooze`, { data: { minutes: 1 } })
      ).ok(),
    ).toBeTruthy();
    await expect
      .poll(
        async () =>
          (await pushesTo('/push/e2e-assistant-guardian')).filter(
            (e) => e.t * 1000 >= secondSnooze - 1000,
          ).length,
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await expect
      .poll(
        async () =>
          (await (await kidApi.get('/api/assistant/reminders')).json()).reminders.find(
            (r: { id: string }) => r.id === soon.id,
          )?.state,
        { timeout: 90_000 },
      )
      .toBe('delivered');
    expect((await kidApi.post(`/api/assistant/reminders/${soon.id}/snooze`)).status()).toBe(403);

    const kid = await open(browser, 'kid');
    await openAssistant(kid.page);
    await expect(kid.page.getByTestId('assistant-kid-notice')).toBeVisible();
    await expect(
      kid.page.getByTestId('assistant-reminder-card').filter({ hasText: 'Feed the cat' }).first(),
    ).toContainText('from Alex');
    await kid.page.getByTestId('assistant-reminders-open').click();
    const row = kid.page
      .getByTestId('assistant-reminder-row')
      .filter({ hasText: 'Practice piano' })
      .first();
    await expect(row).toBeVisible();
    await expect(row.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    await expectAlive(alex);
    await expectAlive(kid);
    await close(alex, kid);
    await Promise.all([admin.dispose(), kidApi.dispose()]);
  });

  for (const [level, url, result] of [
    ['strict', 'https://example.test/fine', 'blocked'],
    ['strict', 'https://simple.wikipedia.org/wiki/Volcano', 'allowed'],
    ['standard', 'https://example.test/scary', 'blocked'],
    ['standard', 'https://example.test/fine', 'allowed'],
    ['relaxed', 'https://example.test/scary', 'allowed'],
  ] as const) {
    test(`kid safety ${level}: ${url} is ${result} and the parent sees it`, async () => {
      const { api: admin, userId: alexId } = await apiAs('alex');
      const { api: kidApi, userId: kidId } = await apiAs('kid');
      await guard(admin, kidId, alexId);
      expect(
        (await admin.put(`/api/assistant/family/${kidId}/settings`, { data: { level } })).ok(),
      ).toBeTruthy();
      expect(
        (
          await kidApi.put(`/api/assistant/family/${kidId}/settings`, {
            data: { level: 'relaxed' },
          })
        ).status(),
      ).toBe(403);
      const answer = await talk(kidApi, `e2e-fetch ${url}`);
      expect(answer.route.tier).toBe(1);
      if (result === 'blocked') {
        expect(answer.text).toBe('That page is not suitable. Ask a parent.');
      } else {
        expect(answer.text).toMatch(/^Here is what I found: /);
      }
      const log = await (await admin.get(`/api/assistant/family/${kidId}/searches`)).json();
      expect(log.entries[0]).toMatchObject({ tool: 'web_fetch', url, level, result });
      if (level === 'standard' && result === 'blocked') {
        expect(log.entries[0].reason).toBe('graphic violence');
      }
      await Promise.all([admin.dispose(), kidApi.dispose()]);
    });
  }

  test('the parent reads the search log and the kid chat in Settings, read-only', async ({
    browser,
  }) => {
    const { api: admin, userId: alexId } = await apiAs('alex');
    const { userId: kidId } = await apiAs('kid');
    await guard(admin, kidId, alexId);
    const alex = await open(browser, 'alex');
    await alex.page.getByTestId('nav-user').click();
    await alex.page.getByTestId('nav-settings').click();
    await alex.page.getByRole('tab', { name: /Account/ }).click();
    await expect(alex.page.getByTestId(`assistant-kid-${kidId}`)).toBeVisible({ timeout: 15_000 });
    await alex.page.getByTestId(`assistant-kid-searches-open-${kidId}`).click();
    await expect(
      alex.page.getByTestId('assistant-kid-search-log').locator('[data-result="blocked"]').first(),
    ).toBeVisible();
    await alex.page.keyboard.press('Escape');
    await alex.page.getByTestId(`assistant-kid-chat-open-${kidId}`).click();
    await expect(alex.page.getByTestId('assistant-kid-chat')).toContainText('Read-only');
    await expectAlive(alex);
    await close(alex);
    await admin.dispose();
  });
});
