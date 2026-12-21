import { expect, test } from '@playwright/test';
import { close, expectAlive, open, USERS } from './helpers';

test('Alex sends Sam a contact request, Sam accepts, Alex puts Sam in a family group', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');

  // Start from strangers so the spec can run again on the same stack.
  await alex.api.delete(`/api/social/contacts/${sam.userId}`);
  const groups = await (await alex.api.get('/api/social/groups')).json();
  for (const g of Array.isArray(groups) ? groups : []) {
    if (g.name === 'family') {
      await alex.api.delete(`/api/social/groups/${g.groupId}`);
    }
  }

  // Contacts is reached from the account menu.
  await alex.page.getByTestId('nav-user').click();
  await alex.page.getByTestId('nav-contacts').click();
  await expect(alex.page).toHaveURL(/\/contacts/);
  await expect(alex.page.getByRole('heading', { level: 1, name: 'Contacts' })).toBeVisible();

  await alex.page.getByLabel('Email or username').fill(USERS.sam.username);
  await alex.page.getByLabel('Relation').selectOption('family');
  await alex.page.getByRole('button', { name: 'Send request' }).click();
  await expect(alex.page.getByRole('status').filter({ hasText: 'Request sent.' })).toBeVisible();

  await sam.page.goto('/contacts');
  await sam.page.getByRole('button', { name: 'Accept Alex' }).click();
  await expect(sam.page.getByRole('button', { name: 'Accept Alex' })).toHaveCount(0);
  await expect(sam.page.getByRole('button', { name: 'Remove contact Alex' })).toBeVisible();

  await alex.page.reload();
  await expect(alex.page.getByRole('button', { name: 'Remove contact Sam' })).toBeVisible();

  await alex.page.getByLabel('New group name').fill('family');
  await alex.page.getByRole('button', { name: 'Create group' }).click();
  const add = alex.page.getByLabel('Add a contact to family');
  await expect(add).toBeVisible();
  await add.selectOption({ label: 'Sam' });
  const card = alex.page.locator('li').filter({ has: add });
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(alex.page.getByRole('button', { name: 'Remove Sam from family' })).toBeVisible();

  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
});
