import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  messageBodies,
  open,
  openChat,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/** Where the shots go: E2E_SHOTS_DIR (the run's own folder), else the report's screens/. */
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');

const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'e2e-session@staging';
const RAW_ID = 'brave_web_search';
const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '390x844', width: 390, height: 844 },
];
const THEMES = ['light', 'dark'];

/** The fence the mock answers message `1` with; `label` is the session's own wording. */
const toolFence = (label = '') => ({
  version: 1,
  id: 'call_brave',
  name: RAW_ID,
  ...(label ? { label } : {}),
  target: 'letibot harness',
  outcome: 'ok',
  summary: '3 results',
  output: 'three results\n',
});

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** Seed the fence, run one letibot turn, and reopen the chat so the row comes from the message. */
async function letibotTurn(browser: Browser, fence: unknown) {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  const seeded = await mock.post('/_mock/head/tool', { data: fence });
  expect(seeded.ok(), `/_mock/head/tool: ${seeded.status()}`).toBeTruthy();
  await mock.dispose();

  const alex = await open(browser, 'alex');
  const key = await alex.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();

  await alex.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await send(alex.page, '1');
  await alex.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(alex.page);
  await waitForAnswer(alex, id, 'The session continues with');
  await openChat(alex, id);
  return alex;
}

async function resetMock() {
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/reset');
  await mock.dispose();
}

test.afterAll(resetMock);

test('a letibot tool row names a brave search in words and shows the call in its panel', async ({
  browser,
}) => {
  const alex: Session = await letibotTurn(browser, toolFence());
  const { page } = alex;

  const row = page.getByTestId('tool-call').first();
  await expect(row, 'the row is there').toBeVisible();
  const collapsed = (await row.innerText()).replace(/\s+/g, ' ').trim();
  expect(collapsed, 'the row reads as the sentence of the search it ran').toContain(
    'Searched the web for "letibot harness"',
  );
  expect(collapsed, 'the row shows no raw tool id').not.toContain(RAW_ID);

  const shown = await page.locator('body').innerText();
  expect(shown, 'nothing on the page says the raw id').not.toContain(RAW_ID);
  await expect(
    messageBodies(page).filter({ hasText: RAW_ID }),
    'no message body carries the raw id',
  ).toHaveCount(0);

  for (const theme of THEMES) {
    await page.addInitScript((mode) => localStorage.setItem('color-theme', mode), theme);
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.reload();
      await expect(page.getByTestId('text-input')).toBeVisible();
      await expect(row).toBeVisible();

      const button = row.getByRole('button').first();
      if ((await button.getAttribute('aria-expanded')) === 'true') {
        await button.click();
      }
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await row.scrollIntoViewIfNeeded();
      const box = await row.boundingBox();
      expect(box, 'the row is on screen').not.toBeNull();
      expect(box!.x, 'row starts inside the viewport').toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, 'row ends inside the viewport').toBeLessThanOrEqual(
        viewport.width + 1,
      );
      await shot(page, `letibot-tool-collapsed-${viewport.name}-${theme}`);

      await button.click();
      /* A letibot tool row's expanded body is its payload panel — what the call returned, in its
         own named region — not the host's detail header, and no raw id comes on screen. */
      const payload = page.getByTestId('tool-payload').first();
      await expect(payload, 'the row opens its payload panel').toBeVisible();
      await expect(
        payload.getByTestId('tool-payload-output-text'),
        'the payload is what the call returned',
      ).toContainText('three results');
      const expanded = await page.locator('body').innerText();
      expect(expanded, 'the raw id stays off the screen').not.toContain(RAW_ID);
      expect(expanded, 'no fence is drawn').not.toContain('```letibot');
      await payload.scrollIntoViewIfNeeded();
      await shot(page, `letibot-tool-expanded-${viewport.name}-${theme}`);
      await button.click();
    }
  }

  await expectAlive(alex);
  await close(alex);
});

test('a fence’s own words do not replace the table’s sentence', async ({ browser }) => {
  const ownWords = 'Searching the web for letibot';
  const alex = await letibotTurn(browser, toolFence(ownWords));
  const { page } = alex;

  const row = page.getByTestId('tool-call').first();
  await expect(row, 'the row is there').toBeVisible();
  const collapsed = (await row.innerText()).replace(/\s+/g, ' ').trim();
  expect(collapsed, 'a family the table names reads its own sentence').toContain(
    'Searched the web for "letibot harness"',
  );
  expect(collapsed, 'the fence’s wording does not replace the table').not.toContain(ownWords);
  expect(collapsed, 'the raw id is not the label').not.toContain(RAW_ID);
  expect(collapsed, 'the label is not the humanized id either').not.toContain('Brave Web Search');

  await expectAlive(alex);
  await close(alex);
});
