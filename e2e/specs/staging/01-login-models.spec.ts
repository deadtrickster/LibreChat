import { expect, test } from '@playwright/test';
import { close, expectAlive, open } from './helpers';

test('login lands in a new chat', async ({ browser }) => {
  const sam = await open(browser, 'sam');
  await expect(sam.page).toHaveURL(/\/c\/new/);
  await expectAlive(sam);
  await close(sam);
});

/** Production serves the seeded specs plus the agents endpoint (`modelSpecs.addedEndpoints`). */
test('model menu offers the model specs and the agents group with the CAD designer', async ({
  browser,
}) => {
  const sam = await open(browser, 'sam');
  const { page } = sam;
  await page.getByRole('button', { name: 'Select a model' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Select a model' });
  await expect(dialog).toBeVisible();
  // The top level is a tree: specs and endpoints are its items, an endpoint opens its own list.
  await expect(dialog.getByRole('treeitem', { name: /Mock Assistant/ })).toBeVisible();
  await expect(dialog.getByRole('treeitem', { name: /Mock Helper/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('model-menu.png') });

  const options = dialog.getByRole('treeitem');
  const names = await options.allInnerTexts();
  test.info().annotations.push({ type: 'menu options', description: names.join(' | ') });

  // The agents endpoint is a submenu of the selector; the public agent sits in it, which
  // opens as its own popover outside the outer dialog.
  const agentsGroup = dialog.getByRole('treeitem', { name: /My Agents|Agents/ }).first();
  await expect.soft(agentsGroup, 'agents group in the menu').toBeVisible();
  await agentsGroup.click();
  await expect
    .soft(page.getByRole('option', { name: /CAD designer/ }).first(), 'CAD designer in the menu')
    .toBeVisible();
  await page.screenshot({ path: test.info().outputPath('model-menu-agents.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Searching is the other way a user finds an agent.
  await page.getByRole('button', { name: 'Select a model' }).first().click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox').fill('CAD');
  await expect
    .soft(dialog.getByRole('option', { name: /CAD designer/ }), 'search finds CAD designer')
    .toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('model-menu-search.png') });
  await expectAlive(sam);
  await close(sam);
});
