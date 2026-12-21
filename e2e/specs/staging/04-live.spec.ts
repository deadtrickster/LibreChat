import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  close,
  expectAlive,
  expectMessage,
  open,
  openChat,
  sharedChat,
  typeAndSend,
  typeText,
} from './helpers';

/** Type for a while, like a person composing, until the other side shows the indicator. */
async function typingShows(typist: Page, viewer: Page, name: string) {
  await typeText(typist, `${name} is typing e2e`);
  const indicator = viewer.getByTestId('collab-typing');
  for (let i = 0; i < 5 && !(await indicator.isVisible()); i++) {
    await typist.keyboard.type(' more', { delay: 40 });
    await viewer.waitForTimeout(2_000);
  }
  await expect(indicator).toContainText(`${name} typing`);
  await typist.getByTestId('text-input').fill('');
}

test('posts and typing reach the other participant without a reload', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  const id = await sharedChat(alex, sam, 'live chat e2e-live-0');
  await openChat(alex, id, true);
  await openChat(sam, id, true);

  await typingShows(sam.page, alex.page, 'Sam');
  await typeAndSend(sam.page, 'hello from Sam e2e-live-1');
  await expectMessage(alex.page, 'hello from Sam e2e-live-1');

  await typingShows(alex.page, sam.page, 'Alex');
  await typeAndSend(alex.page, 'hello from Alex e2e-live-2');
  await expectMessage(sam.page, 'hello from Alex e2e-live-2');

  // Both posts are stored, not only shown.
  await alex.page.reload();
  await expectMessage(alex.page, 'hello from Sam e2e-live-1');
  await expectMessage(alex.page, 'hello from Alex e2e-live-2');
  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
});
