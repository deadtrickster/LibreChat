import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Session } from './helpers';
import { atLoud, befriend, close, expectAlive, open, openChat, startChat } from './helpers';

const selector = (page: Page) => page.getByRole('button', { name: 'Select a model' }).first();
const systemLine = (page: Page) =>
  page.locator('[data-system-turn="true"]').filter({ hasText: 'switched the model:' });

async function inviteSamInOpenChat(alex: Session) {
  await alex.page
    .getByRole('button', { name: /^(Chat options|More options)/ })
    .first()
    .click();
  await alex.page.getByRole('menuitem', { name: 'Invite people' }).click();
  const dialog = alex.page.getByRole('dialog', { name: 'Invite to chat' });
  await dialog.getByRole('button', { name: 'Invite Sam' }).click();
  await expect(dialog.getByRole('list', { name: 'Members' })).toContainText('Sam');
  await alex.page.keyboard.press('Escape');
}

async function switchAndFollow(alex: Session, sam: Session) {
  await expect(selector(sam.page)).toContainText('Mock Assistant');
  await selector(alex.page).click();
  await alex.page
    .getByRole('dialog', { name: 'Select a model' })
    .getByRole('option', { name: /Mock Helper/ })
    .click();
  await expect(selector(alex.page)).toContainText('Mock Helper');

  await expect(selector(sam.page), "Sam's selector follows").toContainText('Mock Helper', {
    timeout: 20_000,
  });
  // Alex's own change is his act, drawn at every rung; on Sam's page it is a `system` row, drawn
  // at loud only.
  await expect(systemLine(alex.page)).toHaveCount(1);
  await expect(systemLine(sam.page)).toHaveCount(0);
  await atLoud(sam);
  await sam.page.reload();
  await expect(systemLine(sam.page)).toHaveCount(1);
  await expect(systemLine(sam.page)).toContainText(
    'Alex switched the model: Mock Assistant → Mock Helper',
  );
  // Stored once, not once per participant.
  await sam.page.reload();
  await expect(systemLine(sam.page)).toHaveCount(1);
}

test('owner invites in the open chat and switches the model at once: member follows', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  await befriend(alex, sam);
  const id = await startChat(alex, 'shared model e2e-model-0');
  await inviteSamInOpenChat(alex);
  await openChat(sam, id, true);
  await switchAndFollow(alex, sam);
  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
});

test('owner switches the model in an already shared chat: member follows', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  await befriend(alex, sam);
  const id = await startChat(alex, 'shared model e2e-model-1');
  await inviteSamInOpenChat(alex);
  await openChat(alex, id, true);
  await openChat(sam, id, true);
  await switchAndFollow(alex, sam);
  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
});
