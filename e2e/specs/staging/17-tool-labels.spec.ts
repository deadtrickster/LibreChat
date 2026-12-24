import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { agentId, close, expectAlive, open, startChat } from './helpers';

/** Where the shots go: E2E_SHOTS_DIR (the run's own folder), else the report's screens/. */
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');

const LABEL = 'Render CAD model';
const RAW_ID = 'render_scad_mcp_cad';
const VIEWPORTS = [
  { name: '1440x900', width: 1440, height: 900 },
  { name: '390x844', width: 390, height: 844 },
];
const THEMES = ['light', 'dark'];

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test('a tool row names the tool in words and keeps the raw id in the detail', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const cad = await agentId(alex, 'CAD designer');
  await startChat(alex, 'e2e-cad make a 20 mm cube', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });

  const row = page.getByTestId('tool-call').filter({ hasText: LABEL }).first();
  await expect(row, 'the collapsed row shows the title the server gave the tool').toBeVisible();
  const collapsed = (await row.innerText()).replace(/\s+/g, ' ').trim();
  expect(collapsed, 'collapsed row reads as the sentence of what the call did').toContain(
    `Used ${LABEL}`,
  );
  expect(collapsed, 'the row says what happened, not which server it went through').not.toContain(
    'in CAD',
  );
  expect(collapsed, 'collapsed row shows no raw tool or server id').not.toMatch(
    /render_scad|_mcp_|\bcad\b/,
  );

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
      await shot(page, `tool-done-collapsed-${viewport.name}-${theme}`);

      await button.click();
      const header = page.getByTestId('tool-call-detail-header').first();
      await expect(header, 'the expanded panel heads itself with the label').toBeVisible();
      await expect(header, 'expanded header shows the label').toContainText(LABEL);
      await expect(header.locator('code'), 'raw id as secondary text').toHaveText(RAW_ID);
      await expect(header.locator('code'), 'raw id is muted').toHaveClass(/text-text-tertiary/);
      await header.scrollIntoViewIfNeeded();
      await shot(page, `tool-done-expanded-${viewport.name}-${theme}`);
    }
  }

  await expectAlive(alex);
  await close(alex);
});
