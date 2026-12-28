import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { conversationId, open, openChat, send, waitForAnswer, unfoldDock } from './helpers';

/**
 * What a letibot chat runs: the header names the LLM behind the session and the mode it works in,
 * a switch reaches head-api with the session's own id, the mode that needs consent is confirmed on
 * its own card, and the bar above the composer reads the session's state and its context window.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** Its own session, so no other spec's open cards raise the dock over this chat. */
const SESSION = 'modelmode@staging';
const SESSION_PATH = `/head/v1/sessions/${encodeURIComponent(SESSION)}`;
const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? '';
const CONSENT = 'perm-mode-allow-all';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
const THEMES = ['light', 'dark'] as const;

type LogRow = { method: string; path: string; body?: Record<string, unknown> };

/** The calls the mock took for this session, so the spec reads the act and not only the UI. */
async function sessionCalls(
  mock: APIRequestContext,
  tail: string,
  method = 'POST',
): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter((row) => row.method === method && row.path === `${SESSION_PATH}/${tail}`);
}

async function runState(mock: APIRequestContext) {
  const state: { sessions: Record<string, { llm: string; mode: string | null }> } = await (
    await mock.get('/_mock/head/state')
  ).json();
  return state.sessions[SESSION];
}

async function answersOf(mock: APIRequestContext) {
  const state: { answers: unknown[] } = await (await mock.get('/_mock/head/state')).json();
  return state.answers;
}

async function letibotKey(session: Awaited<ReturnType<typeof open>>) {
  const key = await session.api.put('/api/keys', {
    data: {
      name: 'letibot',
      value: JSON.stringify({ apiKey: 'e2e-token' }),
      expiresAt: null,
    },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** A screenshot in the test's own output dir, and beside the report when E2E_SHOTS_DIR is set. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS_DIR) {
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS_DIR, path.basename(file)));
  }
}

test('the header chips and the status bar tell the truth about a letibot session', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await letibotKey(alex);

  await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(page.getByTestId('text-input')).toBeVisible();
  await send(page, 'model and mode e2e');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(alex, id, 'One question before I go on');

  // (a) The chip names the LLM head-api reports, which is not the session the picker shows.
  const chip = page.getByTestId('letibot-model-chip');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveText('DeepSeek V4.1 Flash');
  await expect(chip).not.toHaveText(SESSION);
  expect(await sessionCalls(mock, 'models', 'GET')).toHaveLength(1);
  // (b) The menu groups the LLMs by where they run, with the window and the tick on the one running.
  await chip.click();
  const glm = page.getByTestId('letibot-llm-glm-5.4');
  await expect(glm).toBeVisible();
  await expect(glm).toContainText('200k');
  await expect(page.getByTestId('letibot-llm-deepseek-v4.1-flash')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  /* The cloud row reports no window, so it shows its name and no number. */
  await expect(page.getByTestId('letibot-llm-claude-sonnet')).toContainText('Claude Sonnet');
  await expect(page.getByTestId('letibot-when-turn_end')).toBeVisible();
  await expect(page.getByTestId('letibot-model-search')).toBeVisible();
  await shot(page, testInfo, 'model-menu-1440x900-light');

  // (c) Picking another LLM asks head-api for it, for this session, at once. The menu's timing
  // defaults to the turn's end while a turn runs, so the opener's turn is waited out first.
  await expect(page.getByTestId('stop-button')).toBeHidden();
  await glm.click();
  await expect
    .poll(() => sessionCalls(mock, 'model'), { message: 'the switch reached head-api' })
    .toHaveLength(1);
  // head-api reads the session as `model` and the target as `llm`.
  expect((await sessionCalls(mock, 'model'))[0].body).toEqual({
    model: SESSION,
    llm: 'glm-5.4',
    when: 'now',
  });
  await expect(chip).toHaveText('GLM 5.4');
  await expect.poll(() => runState(mock)).toMatchObject({ llm: 'glm-5.4' });

  // (d) The header row reads the session: how full its window is. The wide header names the LLM
  // on its chip, so the row does not repeat it.
  const bar = page.getByTestId('chat-header').getByTestId('letibot-status-bar');
  await expect(bar).toBeVisible();
  await expect(page.getByTestId('letibot-status-context')).toHaveText('41k / 262k ctx');
  await shot(page, testInfo, 'status-bar-1440x900-light');

  // (e) `allow-all` is not set by the click: it raises its own consent card, and the dock shows it.
  await mock.post('/_mock/head/cards', { data: { [SESSION]: [] } });
  await page.getByTestId('letibot-mode-chip').click();
  /* The row's accessible name carries the daemon's `about` sentence, so the row is read by id. */
  await page.getByTestId('letibot-mode-allow-all').click();
  await expect
    .poll(() => sessionCalls(mock, 'mode'), { message: 'the mode change reached head-api' })
    .toHaveLength(1);
  const dock = page.getByTestId('card-dock');
  await unfoldDock(page);
  await expect(dock).toHaveAttribute('data-req-id', CONSENT);
  await shot(page, testInfo, 'mode-consent-1440x900-light');
  expect(await answersOf(mock)).toEqual([]);

  /* Both chips and both surfaces, at both viewports, in both themes. On a phone the rows live in
     the header's one overflow menu, which carries the same rows the desktop chips hold. */
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      const name = `${viewport.width}x${viewport.height}-${theme}`;
      await page.setViewportSize(viewport);
      /* Init scripts run in the order added, so the last one sets the theme this load reads. */
      await page
        .context()
        .addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await openChat(alex, id, true);

      const phone = viewport.width < 700;
      const trigger = phone
        ? page.getByTestId('header-overflow-menu')
        : page.getByTestId('letibot-model-chip');
      await expect(trigger).toBeVisible();
      if (phone) {
        /* One button of dots in the corner: the chips and their own menu are gone. */
        await expect(page.getByTestId('letibot-model-chip')).toHaveCount(0);
        await expect(page.getByTestId('letibot-mode-chip')).toHaveCount(0);
        await expect(page.getByTestId('letibot-session-menu')).toHaveCount(0);
      } else {
        /* The chips read the session back from head-api, so the switch survives a reload. */
        await expect(trigger).toHaveText('GLM 5.4');
        await expect(page.getByTestId('letibot-mode-chip')).toBeVisible();
      }
      await shot(page, testInfo, `chips-${name}`);

      await trigger.click();
      if (phone) {
        /* The overflow holds one model row; the picker opens from it. */
        await page.getByTestId('letibot-model-open').click();
      }
      await expect(page.getByTestId('letibot-llm-glm-5.4')).toBeVisible();
      await shot(page, testInfo, `model-menu-${name}`);
      await page.keyboard.press('Escape');

      await expect(bar).toBeVisible();
      await shot(page, testInfo, `status-bar-${name}`);
    }
  }

  // (f) A fuller window is the warning the bar exists to give: amber at four fifths, red near the end.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page
    .context()
    .addInitScript((value) => localStorage.setItem('color-theme', value), 'light');
  await mock.post('/_mock/head/status', {
    data: {
      [SESSION]: { state: 'asking', notice: 'Waiting on your answer', context_tokens: 210_000 },
    },
  });
  await openChat(alex, id, true);
  await expect(page.getByTestId('letibot-status-context')).toHaveText('210k / 262k ctx');
  await expect(page.getByTestId('letibot-status-notice')).toHaveText('Waiting on your answer');
  /* The context figure itself, not only the state dot, carries the warning. */
  await expect(page.getByTestId('letibot-status-context')).toHaveClass(/text-status-warning/);
  await shot(page, testInfo, 'status-bar-amber-1440x900-light');

  await mock.post('/_mock/head/status', { data: { [SESSION]: { context_tokens: 250_000 } } });
  await openChat(alex, id, true);
  await expect(page.getByTestId('letibot-status-context')).toHaveClass(/text-status-error/);

  // (g) The consent card is answered only by an act on the card. A reload brings it back folded to
  // its pill, as every card not raised by the prompt just sent; one tap opens it and answers nothing.
  await expect(dock).toHaveAttribute('data-collapsed', 'true');
  await unfoldDock(page);
  await expect(dock).toHaveAttribute('data-req-id', CONSENT);
  expect(await answersOf(mock)).toEqual([]);
  await page.getByTestId('card-choice-1').click();
  await expect
    .poll(async () => (await answersOf(mock)).length, {
      message: 'the consent answer reached head-api',
    })
    .toBe(1);
});
