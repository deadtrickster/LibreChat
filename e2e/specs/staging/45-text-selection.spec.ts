import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { close, expectAlive, MOCK_URL, open, startChat, typeAndSend } from './helpers';
import type { Session } from './helpers';

/**
 * Text selected with the browser's own selection (S6): a span of a reply or of a markdown
 * artifact goes with the prompt as source lines; copy still copies; a phone gets the action
 * below the selection, clear of the native handles; and when the artifact changes under the
 * selection the chip reads "README changed - reselect?". The mock answers `e2e-readme` with a
 * paragraph and a README artifact.
 */

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content.map((part) => (part as { text?: string }).text ?? '').join('\n');
}

async function receivedPrompt(marker: string): Promise<string> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log: Logged[] = await (await mock.get('/_log')).json();
    const prompts = log
      .filter((entry) => entry.method === 'POST' && entry.path.endsWith('/chat/completions'))
      .map((entry) => {
        const users = (entry.body?.messages ?? []).filter((m) => m.role === 'user');
        return textOf(users[users.length - 1]?.content);
      })
      .filter((text) => text.includes(marker));
    return prompts[prompts.length - 1] ?? '';
  } finally {
    await mock.dispose();
  }
}

const REPLY = 'The draft keeps the install steps short';

async function readmeChat(s: Session): Promise<string> {
  return startChat(s, 'write the readme e2e-readme', { until: REPLY });
}

/** Drags the mouse across `words` inside `scope`, the way a person selects them. */
async function dragSelect(page: Page, scope: Locator, from: string, to = from) {
  const box = await scope.evaluate(
    (root, [start, end]) => {
      const rectOf = (text: string) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const at = node.textContent?.indexOf(text) ?? -1;
          if (at >= 0) {
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + text.length);
            return Array.from(range.getClientRects());
          }
        }
        return null;
      };
      const a = rectOf(start);
      const b = rectOf(end);
      if (!a?.length || !b?.length) {
        return null;
      }
      const first = a[0];
      const last = b[b.length - 1];
      return {
        x0: first.left - 1, // left of the first glyph, so its first letter is in
        y0: first.top + first.height / 2,
        x1: last.right - 1,
        y1: last.top + last.height / 2,
      };
    },
    [from, to],
  );
  if (!box) {
    throw new Error(`no "${from}" .. "${to}" on the page`);
  }
  await page.mouse.move(box.x0, box.y0);
  await page.mouse.down();
  await page.mouse.move((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, { steps: 4 });
  await page.mouse.move(box.x1, box.y1, { steps: 4 });
  await page.mouse.up();
}

const reply = (page: Page) =>
  page.getByTestId('text-select-surface').filter({ hasText: REPLY }).last();

test('S6: a span of a reply goes with the prompt, and copy still copies', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await readmeChat(alex);

  await dragSelect(page, reply(page), 'install steps short');
  const add = page.getByTestId('text-selection-add');
  await expect(add).toBeVisible();
  /* The selection is the browser's: copying it copies the words. */
  await page.keyboard.press('Control+C');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('install steps short');

  await add.click();
  await expect(page.getByTestId('selection-chip')).toContainText('line 1 - reply');
  await expect(page.getByTestId('selection-attached')).toContainText('1 span');
  await typeAndSend(page, 'say more here sel-e2e-span');
  await expect
    .poll(() => receivedPrompt('sel-e2e-span'), { timeout: 30_000 })
    .toContain('```selection');
  const prompt = await receivedPrompt('sel-e2e-span');
  expect(prompt).toContain('selected: 1 span in text "reply" v1');
  expect(prompt).toContain('- span/L1-L1 "install steps short," (line 1)');
  expect(prompt).toContain(`source:\n1: ${REPLY}, and the second paragraph says what it is for.`);
  await page.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});

test('S6: a paragraph of the README artifact, and "changed - reselect?" after an edit', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await readmeChat(alex);
  await page
    .getByRole('button', { name: /README/ })
    .first()
    .click();
  const preview = page.getByTestId('artifact-text-preview');
  await expect(preview).toContainText('Atlas is a chat app', { timeout: 30_000 });

  /* The whole paragraph, both of its lines: a pre-wrap paragraph's triple click takes one. */
  await preview
    .locator('p')
    .filter({ hasText: 'Atlas is a chat app' })
    .first()
    .evaluate((p) => {
      const range = document.createRange();
      range.selectNodeContents(p);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    });
  await page.getByTestId('text-selection-add').click();
  await expect(page.getByTestId('selection-chip')).toContainText('lines 3-4 - README');
  await typeAndSend(page, 'shorter, no marketing sel-ask-md');
  await expect
    .poll(() => receivedPrompt('sel-ask-md'), { timeout: 30_000 })
    .toContain('```selection');
  const prompt = await receivedPrompt('sel-ask-md');
  expect(prompt).toContain('selected: 1 span in text "README" v1');
  expect(prompt).toContain('- span/L3-L4 "Atlas is a chat app');
  expect(prompt).toContain(
    '3: Atlas is a chat app that runs on your own machines.\n4: It talks to local models and to hosted ones.',
  );

  /* The artifact moves on under the selection: edited in its code tab. */
  await page.getByRole('radio', { name: 'Code' }).click();
  const editor = page.locator('.monaco-editor').first();
  await expect(editor).toBeVisible({ timeout: 30_000 });
  /* Monaco takes keys only once it holds the text: click the end of the line, then type. */
  const line = editor.locator('.view-line').filter({ hasText: 'own machines' }).first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    await line.click({ position: { x: (await line.boundingBox())!.width - 2, y: 5 } });
    await page.keyboard.press('End');
    await page.keyboard.type(' Fast.');
    await expect(editor).toContainText('machines. Fast.', { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole('radio', { name: 'Preview' }).click();
  await expect(preview).toContainText('Fast.');
  const chip = page.getByTestId('selection-chip');
  await expect(chip).toContainText('README changed - reselect?');
  await expect(chip).toHaveAttribute('data-stale', 'true');
  await expect(page.getByTestId('selection-chip-add')).toHaveCount(0);
  await chip.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});

test('S6, S10: on a phone the action sits below the selection, clear of the handles', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', {
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const { page } = alex;
  await readmeChat(alex);
  /* A touch selection is the platform's; set one where a long-press would have put it. */
  const rect = await reply(page).evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(text) ?? -1;
      if (at >= 0) {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + text.length);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const box = range.getBoundingClientRect();
        return { bottom: box.bottom, top: box.top };
      }
    }
    return null;
  }, 'install steps short');
  expect(rect).not.toBeNull();
  const add = page.getByTestId('text-selection-add');
  await expect(add).toBeVisible();
  const box = (await add.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(rect!.bottom + 24);
  expect(box.height).toBeGreaterThanOrEqual(40);
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe(
    'install steps short',
  );
  await add.tap();
  await expect(page.getByTestId('selection-chip')).toContainText('line 1 - reply');
  await page.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});
