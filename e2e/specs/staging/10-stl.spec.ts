import { expect, test } from '@playwright/test';
import { agentId, close, distinctColours, expectAlive, open, startChat } from './helpers';

test('a CAD tool result shows the 3D viewer and downloads for .stl and .scad', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const cad = await agentId(alex, 'CAD designer');

  await page.goto(`/c/new?agent_id=${cad}`);
  await expect
    .soft(page.getByRole('button', { name: 'Select a model' }).first(), 'selector names the agent')
    .toContainText('CAD designer');
  await startChat(alex, 'e2e-cad make a 20 mm cube', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });

  // Download entries for both files (they may sit behind a "N files" toggle).
  const toggle = page.getByRole('button', { name: /^Show \d+ files$/ });
  if (await toggle.count()) {
    await toggle.first().click();
  }
  await expect
    .soft(page.getByRole('button', { name: /e2e-cube\.scad/ }).first(), '.scad download')
    .toBeVisible();
  await expect
    .soft(page.getByRole('button', { name: /e2e-cube\.stl/ }).first(), '.stl download')
    .toBeVisible();

  const stl = page.getByTestId('stl-card').first();
  await expect(stl, 'STL card in the message').toBeVisible();
  const viewer = stl.getByTestId('stl-viewer');
  await viewer.scrollIntoViewIfNeeded();
  const canvas = viewer.locator('canvas');
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
  const colours = await distinctColours(page, await canvas.screenshot());
  expect(colours, 'the viewer drew a model, not a blank canvas').toBeGreaterThan(3);
  await expect.soft(stl.getByTestId('stl-reset-view'), 'reset view button').toBeVisible();

  await expectAlive(alex);
  await close(alex);
});
