import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import {
  MOCK_URL,
  answerOnScreen,
  close,
  conversationId,
  expectAlive,
  open,
  send,
  startChat,
  typeText,
} from './helpers';

/** S7 (and S12, S13): a proposal the model offers is edited in place; Done is the person's reply. */

const SESSION = 'e2e-session@staging';
const V1_SUBJECT = 'Fix the login redirect';
const V2_SUBJECT = 'Keep the return path through login';

type LogEntry = { t: number; method: string; path: string; body?: { messages?: unknown[] } };

function partText(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text) : ''))
      .join('');
  }
  return '';
}

/** A title request quotes the whole chat as one user message; it is not the person's turn. */
const isTitleRequest = (text: string) => text.includes('\nHuman: ');

/** The last user message of every chat turn the mock received after `since`. */
async function userTurns(mock: APIRequestContext, since: number): Promise<string[]> {
  const log: LogEntry[] = await (await mock.get('/_log')).json();
  return log
    .filter((e) => e.method === 'POST' && e.path.split('?')[0].endsWith('/chat/completions'))
    .filter((e) => e.t >= since)
    .map((e) => {
      const messages = (e.body?.messages ?? []) as Array<{ role?: string; content?: unknown }>;
      const user = [...messages].reverse().find((m) => m.role === 'user');
      return partText(user?.content);
    })
    .filter((text) => !isTitleRequest(text));
}

async function mockNow(mock: APIRequestContext): Promise<number> {
  const log: LogEntry[] = await (await mock.get('/_log')).json();
  return Math.max(0, ...log.map((e) => e.t)) + 0.001;
}

async function nextTurnWith(mock: APIRequestContext, since: number, needle: string) {
  let found = '';
  await expect
    .poll(
      async () => {
        found = (await userTurns(mock, since)).find((text) => text.includes(needle)) ?? '';
        return found !== '';
      },
      { timeout: 45_000, message: `a model request carrying "${needle}"` },
    )
    .toBe(true);
  return found;
}

function card(page: Page) {
  return page.getByTestId('proposal-card').last();
}

async function editTo(page: Page, text: string) {
  await card(page).getByTestId('proposal-edit').click();
  const editor = card(page).getByTestId('proposal-editor');
  await expect(editor).toBeFocused();
  await editor.fill(text);
}

test.describe('proposals', () => {
  let mock: APIRequestContext;

  test.beforeAll(async () => {
    mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  });

  test.afterAll(async () => {
    await mock.dispose();
  });

  test('S7: edit a proposed commit message and press Done; the model gets the diff', async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex');
    const { page } = alex;
    const id = await startChat(alex, 'write the commit message e2e-proposal', {
      until: 'Edit it, or press Done',
    });
    await expect(card(page)).toBeVisible({ timeout: 30_000 });
    await expect(card(page)).toHaveAttribute('data-kind', 'commit');
    await expect(card(page)).toHaveAttribute('data-version', '1');
    await expect(card(page).getByTestId('proposal-body')).toContainText(V1_SUBJECT);

    const since = await mockNow(mock);
    await editTo(page, `${V2_SUBJECT}\n\nThe callback dropped the return path.`);
    await card(page).getByTestId('proposal-done').click();

    const sent = await nextTurnWith(mock, since, 'edited proposal p1 (commit) v1 -> v2');
    expect(sent).toContain(`-${V1_SUBJECT}\n+${V2_SUBJECT}`);
    expect(sent).toContain(`final text:\n\`\`\`text\n${V2_SUBJECT}`);
    await answerOnScreen(alex, id, `Using your version: ${V2_SUBJECT}`);
    await expect(card(page)).toHaveAttribute('data-version', '2');

    /* The version survives a reload: it is kept on the message. */
    await page.reload();
    await expect(card(page)).toHaveAttribute('data-version', '2', { timeout: 30_000 });
    await expect(card(page).getByTestId('proposal-body')).toContainText(V2_SUBJECT);
    await expectAlive(alex);
    await close(alex);
  });

  test('S7: Done without a change sends "accepted unchanged"', async ({ browser }) => {
    const alex = await open(browser, 'alex');
    const { page } = alex;
    const id = await startChat(alex, 'commit message please e2e-proposal', {
      until: 'Edit it, or press Done',
    });
    const since = await mockNow(mock);
    await card(page).getByTestId('proposal-edit').click();
    await card(page).getByTestId('proposal-done').click();
    const sent = await nextTurnWith(mock, since, 'accepted proposal p1');
    expect(sent.trim()).toBe('accepted proposal p1 (commit) v1 unchanged');
    await answerOnScreen(alex, id, 'Committing my draft as it is.');
    await expect(card(page)).toHaveAttribute('data-version', '1');
    await close(alex);
  });

  test('S7: Cancel drops the edit and sends nothing', async ({ browser }) => {
    const alex = await open(browser, 'alex');
    const { page } = alex;
    await startChat(alex, 'commit message e2e-proposal', { until: 'Edit it, or press Done' });
    const since = await mockNow(mock);
    await editTo(page, 'something I do not want');
    await card(page).getByTestId('proposal-cancel').click();
    await expect(card(page).getByTestId('proposal-body')).toContainText(V1_SUBJECT);
    await page.waitForTimeout(3_000);
    expect((await userTurns(mock, since)).filter((t) => t.includes('proposal p1'))).toEqual([]);
    await expect(page.getByTestId('composer-chip-proposal')).toHaveCount(0);
    await close(alex);
  });

  test('S7, S12: editing again makes v3, and Restore brings v1 back as v4', async ({ browser }) => {
    const alex = await open(browser, 'alex');
    const { page } = alex;
    const id = await startChat(alex, 'commit message e2e-proposal', {
      until: 'Edit it, or press Done',
    });
    let since = await mockNow(mock);
    await editTo(page, V2_SUBJECT);
    await card(page).getByTestId('proposal-done').click();
    await nextTurnWith(mock, since, 'v1 -> v2');
    await answerOnScreen(alex, id, `Using your version: ${V2_SUBJECT}`);

    since = await mockNow(mock);
    await editTo(page, `${V2_SUBJECT}\n\nRefs: #12`);
    await card(page).getByTestId('proposal-done').click();
    const third = await nextTurnWith(mock, since, 'edited proposal p1 (commit) v2 -> v3');
    expect(third).toContain('+Refs: #12');
    await answerOnScreen(alex, id, 'Using your version');
    await expect(card(page).getByTestId('proposal-version')).toHaveText('v3');

    since = await mockNow(mock);
    await card(page).getByTestId('proposal-older').click();
    await card(page).getByTestId('proposal-older').click();
    await expect(card(page).getByTestId('proposal-version')).toHaveText('v1');
    await expect(card(page).getByTestId('proposal-body')).toContainText(V1_SUBJECT);
    await card(page).getByTestId('proposal-restore').click();
    const restored = await nextTurnWith(mock, since, 'restored proposal p1 (commit) to v1 as v4');
    expect(restored).toContain(`final text:\n\`\`\`text\n${V1_SUBJECT}`);
    await expect(card(page)).toHaveAttribute('data-version', '4');
    await close(alex);
  });

  test('S7: with typed text, Done rides along as a chip and both go as one message', async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex');
    const { page } = alex;
    const id = await startChat(alex, 'commit message e2e-proposal', {
      until: 'Edit it, or press Done',
    });
    await typeText(page, 'also push it');
    const since = await mockNow(mock);
    await editTo(page, V2_SUBJECT);
    await card(page).getByTestId('proposal-done').click();

    const chip = page.getByTestId('composer-chip-proposal');
    await expect(chip).toBeVisible();
    await expect(chip).toContainText('edited proposal p1 (commit) v1 -> v2');
    await page.waitForTimeout(2_000);
    expect((await userTurns(mock, since)).filter((t) => t.includes('proposal p1'))).toEqual([]);

    await page.getByTestId('send-button').click();
    const sent = await nextTurnWith(mock, since, 'edited proposal p1');
    expect(sent.startsWith('also push it\n\nedited proposal p1 (commit) v1 -> v2')).toBe(true);
    await expect(chip).toHaveCount(0);
    await answerOnScreen(alex, id, `Using your version: ${V2_SUBJECT}`);
    await close(alex);
  });

  test('S13: the same Done in a remote-controlled letibot chat reaches the session', async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex');
    const { page } = alex;
    await mock.post('/_mock/head/reset');
    const key = await alex.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, 'draft the commit e2e-proposal');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    const id = conversationId(page);
    await answerOnScreen(alex, id, 'Edit it, or press Done');
    await expect(card(page)).toBeVisible();

    const since = await mockNow(mock);
    await editTo(page, V2_SUBJECT);
    await card(page).getByTestId('proposal-done').click();
    const log: LogEntry[] = [];
    await expect
      .poll(
        async () => {
          const all: LogEntry[] = await (await mock.get('/_log')).json();
          log.splice(0, log.length, ...all.filter((e) => e.t >= since));
          return log.some(
            (e) =>
              e.path.startsWith('/head/') &&
              JSON.stringify(e.body ?? {}).includes('edited proposal p1 (commit) v1 -> v2'),
          );
        },
        { timeout: 45_000, message: 'the session received the edit as the prompt' },
      )
      .toBe(true);
    await answerOnScreen(alex, id, `Using your version: ${V2_SUBJECT}`);
    await expectAlive(alex);
    await close(alex);
  });
});
