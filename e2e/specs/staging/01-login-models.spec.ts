import { expect, test } from '@playwright/test';
import { close, expectAlive, open } from './helpers';

test('login lands in a new chat', async ({ browser }) => {
  const sam = await open(browser, 'sam');
  await expect(sam.page).toHaveURL(/\/c\/new/);
  await expectAlive(sam);
  await close(sam);
});

test('model menu offers the endpoints and the public CAD designer agent', async ({ browser }) => {
  const sam = await open(browser, 'sam');
  const { page } = sam;
  await page.getByRole('button', { name: 'Select a model' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Select a model' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('option', { name: /Mock Assistant/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('model-menu.png') });

  const options = dialog.getByRole('option');
  const names = await options.allInnerTexts();
  test.info().annotations.push({ type: 'menu options', description: names.join(' | ') });

  // Each is a soft check, so one run reports every missing entry.
  expect
    .soft(
      names.some((n) => /CAD designer/.test(n)),
      'CAD designer in the menu',
    )
    .toBe(true);
  expect
    .soft(
      names.some((n) => /letibot/i.test(n)),
      'letibot endpoint in the menu',
    )
    .toBe(true);
  expect
    .soft(
      names.some((n) => /^Mock\b(?! (Assistant|Helper))/.test(n)),
      'Mock endpoint',
    )
    .toBe(true);

  // Searching is the other way a user finds an agent.
  await dialog.getByRole('combobox').fill('CAD');
  await expect
    .soft(dialog.getByRole('option', { name: /CAD designer/ }), 'search finds CAD designer')
    .toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('model-menu-search.png') });
  await expectAlive(sam);
  await close(sam);
});
