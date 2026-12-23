import { expect, test, request as pwRequest } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { MOCK_URL, agentId, close, expectAlive, open, startChat } from './helpers';

/**
 * The MCP App path end to end: the agent's tool result carries a `ui://` App, the host renders it
 * in a frame the View cannot escape, and the View's +1 reaches the MCP server only through the
 * host — which asks the user first. The counter's number comes from the server, so a number that
 * steps is proof of the round trip, not of the frame's own arithmetic.
 */

/** The card the tool result leaves behind, before its View is mounted. */
const card = (page: Page) => page.locator('[data-mcp-app-view]').first();

/** The View document: the proxy frame on its own origin, and the opaque frame inside it. */
const view = (page: Page) => page.frameLocator('iframe[data-sandbox-url]').frameLocator('iframe');

/** Everything the signed-in page holds that would be a credential in the wrong hands. */
async function hostSecrets(page: Page, context: BrowserContext): Promise<string[]> {
  const stored = await page.evaluate(() =>
    Object.keys(localStorage)
      .map((key) => localStorage.getItem(key) ?? '')
      .filter((value) => value.length >= 16),
  );
  const cookies = (await context.cookies()).map((cookie) => cookie.value);
  return [...stored, ...cookies].filter((value) => value.length >= 16);
}

test('an MCP App opens, steps its counter through the host, and keeps the user out of the frame', async ({
  browser,
}) => {
  // A fresh server-side count, so the two presses read 1 and 2 on a reused stack.
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  expect((await mock.post('/_mock/counter')).ok(), 'reset the counter').toBeTruthy();
  await mock.dispose();

  const alex = await open(browser, 'alex');
  const { page } = alex;
  const agent = await agentId(alex, 'Counter demo');

  await page.goto(`/c/new?agent_id=${agent}`);
  await startChat(alex, 'e2e-counter open the counter', {
    url: `/c/new?agent_id=${agent}`,
    until: 'Tool finished',
  });

  // The tool's App arrives as a View card beside the tool call, not yet mounted.
  await expect(card(page), 'the App card the tool result carries').toBeVisible();
  await page
    .getByRole('button', { name: /^Open app/ })
    .first()
    .click();

  // The proxy document sits on the loopback IP while the page is on `localhost`: same container,
  // different origin, which is what the MCP Apps spec requires of a web host.
  const frame = page.locator('iframe[data-sandbox-url]').first();
  await expect(frame, 'the sandbox frame').toBeVisible({ timeout: 30_000 });
  const sandboxUrl = await frame.getAttribute('data-sandbox-url');
  expect(sandboxUrl, 'the frame is served from the sandbox origin').toBeTruthy();
  expect(new URL(sandboxUrl as string).origin).not.toBe(new URL(page.url()).origin);

  const counter = view(page).locator('[data-testid="counter-value"]');
  await expect(counter, 'the View shook hands and shows the server count').toHaveText('0', {
    timeout: 30_000,
  });

  // +1 in the View, approval in the host, the number back from the server. Twice.
  for (const expected of ['1', '2']) {
    await view(page).getByTestId('counter-plus').click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog, 'the host asks before the app may run a tool').toBeVisible();
    await expect(dialog.getByText('counter / step_counter')).toBeVisible();
    await dialog.getByRole('button', { name: 'Run tool' }).click();
    await expect(counter, `the counter reads ${expected}`).toHaveText(expected);
  }
  await expect(view(page).getByTestId('counter-status')).toHaveText('stepped by the server');

  // The View is an opaque origin at runtime, not only in its declaration: `location.origin` is the
  // null origin, so it holds no storage of its own and has no window onto the host's. Reading
  // `localStorage` instead would prove the same and throw a SecurityError doing it, so the origin
  // and the frame's own `sandbox` attribute are what the test reads.
  const viewOrigin = await view(page)
    .locator('body')
    .evaluate(() => window.location.origin);
  expect(viewOrigin, 'the View runs with an opaque origin').toBe('null');
  const innerSandbox = await page
    .locator('iframe[data-sandbox-url]')
    .first()
    .contentFrame()
    .locator('iframe')
    .first()
    .getAttribute('sandbox');
  expect(innerSandbox, 'the View frame is sandboxed without same-origin').toBe(
    'allow-scripts allow-forms',
  );

  // No credential the page holds appears inside the app, and the app cannot read the host's URL.
  const secrets = await hostSecrets(page, alex.context);
  expect(secrets.length, 'the signed-in page holds a token to check against').toBeGreaterThan(0);
  const inside = await view(page)
    .locator('html')
    .evaluate((html) => `${location.href}\n${html.outerHTML}`);
  for (const secret of secrets) {
    expect(inside, 'a credential reached the app frame').not.toContain(secret);
  }

  await expectAlive(alex);
  await close(alex);
});
