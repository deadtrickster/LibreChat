import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  expectMessage,
  open,
  openChat,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'follow@staging';
/** What the mock streams as the rest of the turn the answered card held open. */
const FOLLOW_TEXT = 'after-the-card';
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');
const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
} as const;
const THEMES = ['light', 'dark'] as const;

function shot(page: Session['page'], name: string) {
  if (!SHOTS) {
    return Promise.resolve();
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  return page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** A letibot chat whose one open card stands for a turn that is still running. */
async function chatHoldingACard(alex: Session, mock: APIRequestContext): Promise<string> {
  await mock.post('/_mock/head/reset');
  const key = await alex.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();

  await alex.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(alex.page.getByTestId('text-input')).toBeVisible();
  await send(alex.page, 'Start the migration');
  await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(alex.page);
  await waitForAnswer(alex, id, 'One question before I go on');

  // The session asked its question and has not finished its turn: answering that card must
  // stream the rest of it. `follow` is the mock's word for that, and it replaces the card the
  // opener raised so the dock holds exactly one.
  await mock.post('/_mock/head/cards', {
    data: {
      [SESSION]: [
        {
          req_id: 'req-1',
          title: 'The session asks a question',
          body: 'Which database should the e2e migration target?',
          choices: ['postgres', 'sqlite'],
          free_reply: true,
          follow: true,
        },
      ],
    },
  });
  await openChat(alex, id, true);
  await expect(alex.page.getByTestId('letibot-card-dock')).toBeVisible();
  return id;
}

/** Completions the mock saw carrying the follow marker since `since` (epoch seconds): its log
 * keeps the last 200 lines only, so in the full suite a plain count falls as traffic pushes old
 * lines out. */
async function followCompletions(mock: APIRequestContext, since: number) {
  const log: {
    t: number;
    method: string;
    path: string;
    body?: { letibot?: { follow?: boolean } };
  }[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) =>
      row.t >= since &&
      row.method === 'POST' &&
      row.path === '/head/v1/chat/completions' &&
      row.body?.letibot?.follow === true,
  );
}

for (const [viewport, size] of Object.entries(VIEWPORTS)) {
  for (const theme of THEMES) {
    test(`answering a card streams the rest of that turn (${viewport}, ${theme})`, async ({
      browser,
    }) => {
      const alex = await open(browser, 'alex');
      await alex.page.setViewportSize(size);
      await alex.page.addInitScript(
        (mode) => localStorage.setItem('color-theme', mode),
        theme as string,
      );
      const mock = await pwRequest.newContext({ baseURL: MOCK });
      try {
        const id = await chatHoldingACard(alex, mock);
        const answeredAt = Date.now() / 1000 - 1;

        await alex.page.getByTestId('letibot-choice-1').click();
        await shot(alex.page, `follow-answer-${viewport}-${theme}`);

        // The card is answered and gone, and the turn that asked it keeps talking in this chat.
        await expect(alex.page.getByTestId('letibot-card-dock')).toHaveCount(0);
        await expectMessage(alex.page, FOLLOW_TEXT);
        await shot(alex.page, `follow-done-${viewport}-${theme}`);

        // A follow is not a prompt: nothing was typed, and nothing was sent as one.
        await expect(alex.page.getByTestId('text-input')).toHaveValue('');
        await waitForAnswer(alex, id, FOLLOW_TEXT);
        // Exactly one completion carried the follow marker since the answer: the turn the card
        // unblocked.
        expect(await followCompletions(mock, answeredAt)).toHaveLength(1);
        await expectAlive(alex);
      } finally {
        await mock.dispose();
        await close(alex);
      }
    });
  }
}
