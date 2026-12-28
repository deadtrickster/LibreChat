import { expect, test } from '@playwright/test';
import { close, open } from './helpers';
import { shoot } from './reflow';

/** The chat `seed-summary.sh` writes for Alex: a reply that opens with a long markdown summary. */
const CHAT = '6f1d3e1a-5c3b-4a51-9a3e-0000000000b1';

for (const theme of ['light', 'dark'] as const) {
  test(`a conversation summary reads as markdown, ${theme}`, async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    const s = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
    try {
      await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await s.page.goto(`/c/${CHAT}`);
      await s.page
        .getByRole('button', { name: /summarized|compacted/i })
        .first()
        .click();
      const body = s.page.getByTestId('summary-markdown');
      await expect(body.getByRole('heading', { name: 'Constraints & Preferences' })).toBeVisible();
      await expect(body.locator('strong', { hasText: 'Viewer identity' })).toBeVisible();
      await expect(body.locator('code', { hasText: 'ik/data-viewer-session' })).toBeVisible();
      await expect(body).not.toContainText('## Progress');
      await expect(body).not.toContainText('**');
      for (const [width, height] of [
        [390, 844],
        [1440, 900],
      ] as const) {
        await s.page.setViewportSize({ width, height });
        await body.scrollIntoViewIfNeeded();
        await shoot(s.page, 'summary-markdown', 'expanded', testInfo);
      }
    } finally {
      await close(s);
    }
  });
}
