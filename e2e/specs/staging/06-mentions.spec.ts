import { expect, test } from '@playwright/test';
import {
  answerOnScreen,
  close,
  expectAlive,
  expectMessage,
  messageBodies,
  open,
  openChat,
  sharedChat,
  typeAndSend,
  typeText,
} from './helpers';

test('in a shared chat the AI answers only when mentioned', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const sam = await open(browser, 'sam');
  const id = await sharedChat(alex, sam, 'mentions e2e-men-0');
  await openChat(alex, id, true);
  await openChat(sam, id, true);
  const answers = (marker: string) =>
    messageBodies(alex.page).filter({ hasText: 'Mock reply:' }).filter({ hasText: marker });

  // The @ popover lists the people in the chat.
  await typeText(alex.page, '@');
  const popover = alex.page.getByTestId('chat-mention-popover');
  await expect(popover).toBeVisible();
  await expect(popover.getByRole('option', { name: /@Sam/ })).toBeVisible();
  await alex.page.keyboard.press('Escape');

  // A plain post goes to the room: Sam sees it, no AI answers.
  await typeAndSend(alex.page, 'plain post e2e-men-1');
  await expectMessage(sam.page, 'plain post e2e-men-1');
  await alex.page.waitForTimeout(6_000);
  await expect(answers('e2e-men-1')).toHaveCount(0);

  // @bot takes a model turn, and Sam sees the answer.
  await typeAndSend(alex.page, '@bot answer me e2e-men-2');
  await answerOnScreen(alex, id, 'e2e-men-2');
  await expect(answers('e2e-men-2')).toHaveCount(1);
  await expect(
    messageBodies(sam.page).filter({ hasText: 'Mock reply:' }).filter({ hasText: 'e2e-men-2' }),
    'Sam sees the answer live',
  ).toHaveCount(1, { timeout: 30_000 });

  // @Sam is for the human only.
  await typeAndSend(alex.page, '@Sam only you e2e-men-3');
  await expectMessage(sam.page, 'only you e2e-men-3');
  await alex.page.waitForTimeout(6_000);
  await expect(answers('e2e-men-3')).toHaveCount(0);

  await expectAlive(alex);
  await expectAlive(sam);
  await close(alex, sam);
});
