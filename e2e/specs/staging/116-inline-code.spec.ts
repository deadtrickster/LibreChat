import { expect, test } from '@playwright/test';
import { close, open, startChat } from './helpers';
import { shoot } from './reflow';

/* Inline code reads as text set in another face: normal weight, a touch smaller, no chip and
 * nothing that pushes lines apart. Code blocks keep their own rules. */
for (const theme of ['light', 'dark'] as const) {
  test(`inline code stays quiet in a reply, ${theme}`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const s = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
    try {
      await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await startChat(s, 'show the spans e2e-inline-code', { until: 'backups' });
      const reply = s.page.locator('.markdown.prose.message-content').last();
      const chip = reply.locator('code', { hasText: 'ik/tag-edit' });
      await expect(chip).toBeVisible({ timeout: 45_000 });
      const look = await chip.evaluate((el) => {
        const own = getComputedStyle(el);
        const text = getComputedStyle(el.parentElement as HTMLElement);
        return {
          weight: Number(own.fontWeight),
          ratio: parseFloat(own.fontSize) / parseFloat(text.fontSize),
        };
      });
      expect(look.weight).toBeLessThan(500);
      expect(look.ratio).toBeGreaterThan(0.82);
      expect(look.ratio).toBeLessThan(0.875);
      const bold = reply.locator('strong + code, li code').first();
      expect(Number(await bold.evaluate((el) => getComputedStyle(el).fontWeight))).toBeLessThan(
        500,
      );
      for (const [width, height] of [
        [390, 844],
        [1440, 900],
      ] as const) {
        await s.page.setViewportSize({ width, height });
        await reply.scrollIntoViewIfNeeded();
        await shoot(s.page, 'inline-code', 'reply', testInfo);
      }
    } finally {
      await close(s);
    }
  });
}
