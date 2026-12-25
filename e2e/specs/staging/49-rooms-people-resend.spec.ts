import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import {
  answerOnScreen,
  close,
  expectMessage,
  messageBodies,
  open,
  openChat,
  sharedChat,
  startChat,
  strandPrompt,
  typeAndSend,
} from './helpers';

/**
 * Who a person can reach from the rooms area, and a prompt that got no answer.
 *
 * The rooms are named by their project, newest first, with the hash as a detail and the quiet ones
 * folded; the live seats are listed by box with a one-tap dm, and dms are their own section. A
 * prompt left without an answer says why under it and re-runs that same message on Resend - in a
 * shared chat, a post that only people saw offers to ask the model.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const PROJECT = 'project/a156c9c34c8e';
const QUIET = 'project/238970961014';
const COORDINATOR = 'letibot@box1';
const DAY = 86_400;

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

async function seedBox(mock: APIRequestContext) {
  const now = Math.floor(Date.now() / 1000);
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [
        {
          room: 'host',
          members: 108,
          lines: [{ text: 'the gate is green', ts: now - 3600, unread: false }],
        },
        {
          room: PROJECT,
          label: 'letibot',
          members: 75,
          lines: [{ text: 'rooms have names now', unread: false }],
        },
        {
          room: QUIET,
          label: 'wt-rag',
          members: 2,
          lines: [{ text: 'last month', ts: now - 30 * DAY, unread: false }],
        },
      ],
      seats: [
        { name: COORDINATOR, id: 'box1/cc-1', kind: 'external', doing: 'coordinating the fleet' },
        { name: 'dead@box1', id: 'box1/cc-2', kind: 'external' },
        { name: 's-4f2a@box1', id: 'box1/s-4f2a', kind: 'session', label: 'rooms fix' },
        { name: 'cc@box2', id: 'box2/cc-3', kind: 'external' },
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
      ],
    },
  });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

async function openRooms(page: Page) {
  await page.goto('/c/new');
  const panel = page.getByTestId('letibot-rooms-panel');
  const phone = (page.viewportSize()?.width ?? 1440) < 768;
  if (phone) {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
  } else {
    const button = page.getByTestId('nav-panel-letibot-rooms');
    await expect(button).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await button.click();
    }
  }
  await expect(panel).toBeVisible();
  return panel;
}

const seatRow = (panel: Locator, name: string) =>
  panel.locator(`[data-testid="letibot-seat-row"][data-seat="${name}"]`);

type LogRow = { t: number; method: string; path: string; body?: Record<string, unknown> };

async function posts(mock: APIRequestContext, room: string, since: number): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) =>
      row.t >= since &&
      row.method === 'POST' &&
      row.path.split('?')[0] === `/head/v1/rooms/${room}/messages`,
  );
}

test('rooms read by name, agents are listed by box, and a dm reaches the seat it names', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedBox(mock);

  const panel = await openRooms(alex.page);
  const names = panel.getByTestId('letibot-room-name');
  await expect(names).toHaveText(['letibot', 'host']);
  const project = panel.locator(`[data-testid="letibot-room-row"][data-room="${PROJECT}"]`);
  /* The row reads by its name; the project key rides in its tooltip. */
  await expect(project.locator('[title*="a156c9c34c8e"]').first()).toBeAttached();
  await expect(project).toContainText('75 members');
  /* The head's own count is the operator principal's: a first visit counts from here. */
  await expect(panel.getByTestId('letibot-room-unread')).toHaveCount(0);
  await expect(panel.getByTestId('letibot-rooms-quiet')).toContainText('1 quiet room');

  await expect(panel.getByTestId('letibot-seat-row')).toHaveCount(3);
  await expect(seatRow(panel, COORDINATOR)).toContainText('coordinating the fleet');
  await expect(seatRow(panel, 's-4f2a@box1')).toContainText('rooms fix');
  await expect(panel.getByTestId('letibot-agents-box')).toContainText('box2 - 1 seat');
  /* Agents are not people: the operator's own row is nobody to message, so there is no people list. */
  await expect(panel.getByTestId('letibot-people')).toHaveCount(0);
  await shot(alex.page, testInfo, 'rooms-people-1440x900-light');

  /* One tap on the coordinator: a dm view, and the line goes to that seat in the dm room. */
  const typedAt = Date.now() / 1000;
  await seatRow(panel, COORDINATOR).getByTestId('letibot-seat-message').click();
  await expect(panel.getByTestId('letibot-room-empty')).toContainText(COORDINATOR);
  await panel.getByTestId('letibot-room-input').fill('how do I reach you?');
  await panel.getByTestId('letibot-room-send').click();
  await expect
    .poll(async () => (await posts(mock, 'dm', typedAt)).map((row) => row.body))
    .toEqual([{ text: 'how do I reach you?', to: COORDINATOR }]);
  const messages = panel.getByTestId('letibot-room-messages');
  await expect(messages).toContainText('how do I reach you?');

  /* The seat answers in the dm: it arrives live, in the same conversation. */
  await mock.post('/_mock/head/rooms/say', {
    data: { room: 'dm', text: 'right here', author: COORDINATOR, kind: 'external', to: 'operator' },
  });
  await expect(messages).toContainText('right here');
  await shot(alex.page, testInfo, 'rooms-dm-1440x900-light');

  /* Back on the list the conversation is its own section; it was read, so nothing is unread. */
  await panel.getByTestId('letibot-room-back').click();
  const dm = panel.locator(`[data-testid="letibot-dm-row"][data-peer="${COORDINATOR}"]`);
  await expect(dm).toContainText('right here');
  await expect(dm.getByTestId('letibot-dm-unread')).toHaveCount(0);

  /* A line in a room after it was last read is one unread, counted for this person. */
  await mock.post('/_mock/head/rooms/say', { data: { room: PROJECT, text: 'one more' } });
  await expect(project.getByTestId('letibot-room-unread')).toHaveText('1');
  await project.click();
  await expect(panel.getByTestId('letibot-room-messages')).toContainText('one more');
  await panel.getByTestId('letibot-room-back').click();
  await expect(project.getByTestId('letibot-room-unread')).toHaveCount(0);

  /* The phone: the same list, one column. */
  await alex.page.setViewportSize({ width: 390, height: 844 });
  const phone = await openRooms(alex.page);
  await expect(phone.getByTestId('letibot-seat-row')).toHaveCount(3);
  await shot(alex.page, testInfo, 'rooms-people-390x844-light');

  await close(alex);
  await mock.dispose();
});

/** A box the way a phone sees it: a person, agents, and the plumbing a session list leaves out. */
async function seedSeats(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/rooms', {
    data: {
      rooms: [{ room: 'host', members: 9, lines: [{ text: 'quiet', unread: false }] }],
      seats: [
        { name: 'operator', id: 'operator', kind: 'operator', box: 'box1' },
        { name: 'sam', id: 'sam', kind: 'operator', box: 'box1' },
        { name: 'cc@box1', id: 'box1/cc-1', kind: 'external', doing: 'on "the rc"' },
        { name: 'fix-2x1@box1', id: 'box1/s-1', kind: 'session', label: 'fix-2x1' },
        { name: '…5e1f0c2a@box1', id: 'box1/s-room-box1-5e1f0c2a', kind: 'session' },
        {
          name: '4242-project-0d1e2f3a4b5c-digest@box1',
          id: 'box1/s-4242',
          kind: 'session',
          label: '4242-project-0d1e2f3a4b5c-digest',
        },
        { name: 's-room-box2-9b7d@box2', id: 'box2/s-room-box2-9b7d', kind: 'external' },
        { name: 'worker@box2', id: 'box2/s-9', kind: 'external' },
        { name: 'orphan', id: 'orphan', seat_id: 'orphan', kind: 'external', box: '' },
      ],
    },
  });
  expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
}

test('people are humans, agents are grouped by box, plumbing folds away, handles keep their x', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);
  await seedSeats(mock);

  for (const [width, height] of [
    [390, 844],
    [884, 1104],
  ]) {
    await alex.page.setViewportSize({ width, height });
    const panel = await openRooms(alex.page);
    const people = panel.getByTestId('letibot-people');
    await expect(people.getByTestId('letibot-seat-row')).toHaveCount(1);
    await expect(seatRow(people, 'sam')).toBeVisible();
    const agents = panel.getByTestId('letibot-agents');
    await expect(panel.getByTestId('letibot-agents-heading')).toHaveText(/agents/i);
    /* The home box open, Claude Code seats before sessions; the plumbing is not in it. */
    await expect(agents.locator(':scope > ul > [data-testid="letibot-seat-row"]')).toHaveCount(2);
    await expect(
      agents.locator(':scope > ul > [data-testid="letibot-seat-row"]').first(),
    ).toHaveAttribute('data-seat', 'cc@box1');
    const boxes = panel.getByTestId('letibot-agents-box');
    await expect(boxes).toHaveText(['box2 - 1 seat', 'unknown box - 1 seat']);
    const infra = panel.getByTestId('letibot-agents-infra');
    await expect(infra).toContainText('Infrastructure - 3 seats');
    await expect(infra.getByTestId('letibot-seat-row')).toHaveCount(0);
    await shot(alex.page, testInfo, `rooms-seats-${width}x${height}-light`);

    await infra.getByRole('button', { expanded: false }).click();
    await expect(infra.getByTestId('letibot-seat-row')).toHaveCount(3);
    await expect(seatRow(infra, '…5e1f0c2a@box1')).toContainText('room coordinator on box1');
    await expect(seatRow(infra, '4242-project-0d1e2f3a4b5c-digest@box1')).toContainText(
      'project digest #4242 on box1',
    );
    await expect(seatRow(infra, 's-room-box2-9b7d@box2')).toContainText('room coordinator on box2');

    /* Inter would draw the x of `2x1` as a multiplication sign; the panel turns that off. */
    const features = await seatRow(agents, 'fix-2x1@box1').evaluate(
      (el) => getComputedStyle(el).fontFeatureSettings,
    );
    expect(features).toMatch(/"calt" 0/);
    await shot(alex.page, testInfo, `rooms-seats-infra-${width}x${height}-light`);
    await infra.getByRole('button', { expanded: true }).first().click();
  }

  await close(alex);
  await mock.dispose();
});

test('a prompt that got no answer says so in place and Resend re-runs that same message', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const id = await startChat(alex, 'resend opener e2e-rs-0');
  await strandPrompt(alex, id, 'lost prompt e2e-rs-1');
  await openChat(alex, id);

  const notice = alex.page.getByTestId('unanswered-prompt');
  await expect(notice).toHaveAttribute('data-state', 'no_reply', { timeout: 30_000 });
  await expect(notice).toContainText('The model did not answer.');
  await shot(alex.page, testInfo, 'resend-no-reply-1440x900-light');

  await notice.getByTestId('unanswered-resend').click();
  await answerOnScreen(alex, id, 'e2e-rs-1');
  await expect(notice).toHaveCount(0);
  /* Re-run, not re-sent: the prompt is saved once, and the answer is its child. */
  const list: {
    text?: string;
    isCreatedByUser?: boolean;
    parentMessageId?: string;
    messageId: string;
  }[] = await (await alex.api.get(`/api/messages/${id}`)).json();
  const prompts = list.filter((m) => m.isCreatedByUser && m.text === 'lost prompt e2e-rs-1');
  expect(prompts).toHaveLength(1);
  expect(list.some((m) => !m.isCreatedByUser && m.parentMessageId === prompts[0].messageId)).toBe(
    true,
  );
  await close(alex);
});

test('in a shared chat a post only people saw offers to ask the model, and asking answers it', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  const id = await sharedChat(alex, sam, 'resend shared e2e-rs-2');
  await openChat(sam, id, true);

  /* Two people here: a line that does not name the bot is a post to people, by design. */
  await typeAndSend(sam.page, 'what is the plan e2e-rs-3');
  await expectMessage(sam.page, 'what is the plan e2e-rs-3');
  const notice = sam.page.getByTestId('unanswered-prompt');
  await expect(notice).toHaveAttribute('data-state', 'human_only', { timeout: 30_000 });
  await expect(notice).toContainText('the model was not asked');
  await shot(sam.page, testInfo, 'resend-human-only-1440x900-light');

  await notice.getByTestId('unanswered-resend').click();
  await expect(
    messageBodies(sam.page).filter({ hasText: 'Mock reply:' }).filter({ hasText: 'e2e-rs-3' }),
  ).toHaveCount(1, { timeout: 60_000 });
  await expect(notice).toHaveCount(0);
  const list: { text?: string; isCreatedByUser?: boolean }[] = await (
    await alex.api.get(`/api/messages/${id}`)
  ).json();
  expect(
    list.filter((m) => m.isCreatedByUser && m.text === 'what is the plan e2e-rs-3'),
  ).toHaveLength(1);
  await close(alex, sam);
});
