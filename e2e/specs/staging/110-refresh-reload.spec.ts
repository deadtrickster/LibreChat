import { expect, request as pwRequest, test } from '@playwright/test';
import { BASE_URL, close, open } from './helpers';

/**
 * A reload that lands inside a session refresh keeps the person signed in. The server rotates the
 * refresh cookie, but the aborted response never reaches the browser, so the next load refreshes
 * with the token the rotation replaced.
 */
test('a reload during a session refresh keeps the user signed in', async ({ browser }) => {
  const s = await open(browser, 'alex');
  /* Its own cookie jar: the rotated cookie must not reach the browser's. */
  const relay = await pwRequest.newContext({ baseURL: BASE_URL });
  try {
    const statuses: number[] = [];
    s.page.on('response', (response) => {
      if (response.url().includes('/api/auth/refresh')) {
        statuses.push(response.status());
      }
    });
    let swallowed = 0;
    let rotated: () => void = () => undefined;
    const rotation = new Promise<void>((resolve) => {
      rotated = resolve;
    });
    await s.page.route('**/api/auth/refresh**', async (route) => {
      if (swallowed > 0) {
        return route.continue();
      }
      swallowed += 1;
      const request = route.request();
      const headers = await request.allHeaders();
      const answer = await relay.post(new URL(request.url()).pathname, { headers });
      expect(answer.status(), 'the swallowed refresh reached the server').toBe(200);
      rotated();
      /* Held open: the reload below cancels it, as a person's reload does. */
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      await route.abort('aborted').catch(() => undefined);
    });

    const url = s.page.url();
    const first = s.page.reload().catch(() => undefined);
    await rotation;
    await s.page.goto(url);
    await first;
    await expect(s.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await expect(s.page).not.toHaveURL(/\/login/);

    await s.page.unroute('**/api/auth/refresh**');
    await s.page.reload();
    await expect(s.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await expect(s.page).not.toHaveURL(/\/login/);
    expect(
      statuses.filter((status) => status === 401),
      'refresh answered 401',
    ).toEqual([]);
  } finally {
    await relay.dispose();
    await close(s);
  }
});
