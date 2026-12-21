import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  befriend,
  close,
  expectAlive,
  expectMessage,
  open,
  startChat,
  typeAndSend,
} from './helpers';
import type { Session } from './helpers';

async function inviteSamFromDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Invite to chat' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Invite Sam' }).click();
  await expect(dialog.getByRole('list', { name: 'Members' })).toContainText('Sam');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

/** A shared chat is one row of Sam's own Chats, marked as shared, and nowhere else. */
async function samSeesSharedChat(sam: Session, id: string, alexText: string) {
  await sam.page.goto('/c/new');
  const row = sam.page.locator(`[data-testid="convo-item"][data-conversation-id="${id}"]`);
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row.getByTestId('convo-social-marker')).toBeVisible();
  await expect(sam.page.getByRole('region', { name: 'Shared with me' })).toHaveCount(0);
  await row.locator('[data-conversation-link]').click();
  await expectMessage(sam.page, alexText);
}

/** The owner keeps a working chat after the second member arrives: no crash, still sends. */
async function ownerStillWorks(alex: Session, text: string) {
  await alex.page.waitForTimeout(2_000);
  await expectAlive(alex);
  await typeAndSend(alex.page, text);
  await expectMessage(alex.page, text);
  await expectAlive(alex);
}

test('invite from the sidebar row menu', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  await befriend(alex, sam);
  const id = await startChat(alex, 'row menu invite e2e-inv-row');
  await expectMessage(alex.page, 'Mock reply:');

  const menuButton = alex.page.locator(`[id="conversation-menu-${id}"]`);
  const row = alex.page.getByTestId('convo-item').filter({ has: menuButton });
  await row.hover();
  await menuButton.click();
  await alex.page.getByRole('menuitem', { name: 'Invite people' }).click();
  await inviteSamFromDialog(alex.page);

  await ownerStillWorks(alex, 'after invite e2e-inv-row-2');
  await samSeesSharedChat(sam, id, 'row menu invite e2e-inv-row');
  await expectAlive(sam);
  await close(alex, sam);
});

test('invite from the chat header menu', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  await befriend(alex, sam);
  const id = await startChat(alex, 'header menu invite e2e-inv-head');
  await expectMessage(alex.page, 'Mock reply:');

  await alex.page
    .getByRole('button', { name: /^(Chat options|More options)/ })
    .first()
    .click();
  await alex.page.getByRole('menuitem', { name: 'Invite people' }).click();
  await inviteSamFromDialog(alex.page);

  await ownerStillWorks(alex, 'after invite e2e-inv-head-2');
  await samSeesSharedChat(sam, id, 'header menu invite e2e-inv-head');
  await expectAlive(sam);
  await close(alex, sam);
});
