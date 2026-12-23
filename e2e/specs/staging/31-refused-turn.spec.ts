import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Session } from './helpers';
import { close, expectAlive, open, openChat, sharedChat } from './helpers';

/**
 * A turn a shared chat refuses leaves a line both members read: in the live chat and after a
 * reload. The sender's page says why in the composer, and keeps the words that did not leave.
 */

const refusalRows = (page: Page) =>
  page.locator('[data-system-turn="true"]').filter({ hasText: 'message was not sent' });
const NOT_ADDRESSED = 'message was not sent: this chat answers only when the bot is mentioned';

/** Kid edits the owner's opener and asks for it to run again. */
async function editAndRerun(page: Page, text: string, next: string) {
  const turn = page.locator('.user-turn').filter({ hasText: text }).first();
  await turn.hover();
  await turn.getByRole('button', { name: 'Edit' }).click();
  await page.getByTestId('message-text-editor').fill(next);
  await page.getByRole('button', { name: 'Update & rerun' }).click();
}

test('a second member’s turn this chat refuses leaves one line both members read', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex');
  const kid = await open(browser, 'kid');
  const id = await sharedChat(alex, kid, 'refusal trace e2e');
  await openChat(alex, id, true);
  await openChat(kid, id, true);

  // A shared chat answers only when the bot is mentioned; an edit that reruns without naming
  // it is refused by the server instead of starting a generation.
  await editAndRerun(kid.page, 'refusal trace e2e', 'refusal trace e2e, edited by kid');

  for (const page of [kid.page, alex.page]) {
    await expect(refusalRows(page)).toHaveCount(1, { timeout: 30_000 });
    await expect(refusalRows(page).last()).toContainText('Kid');
    await expect(refusalRows(page).last()).toContainText(NOT_ADDRESSED);
  }
  // The sender's own page says why under the composer, and the words that never left are back in
  // the box: nothing was saved, so the page keeps no message of theirs but the chat's own line.
  await expect(kid.page.getByTestId('turn-refusal')).toContainText(
    'This chat answers only when the bot is mentioned.',
  );
  await expect(kid.page.getByTestId('text-input')).toHaveValue('refusal trace e2e, edited by kid');
  await expect(kid.page.locator('.user-turn').filter({ hasText: 'edited by kid' })).toHaveCount(0);

  // Stored once: a reload shows the same line on both pages and no error card of its own.
  for (const s of [alex, kid] as Session[]) {
    await openChat(s, id);
    await expect(refusalRows(s.page)).toHaveCount(1);
    await expect(refusalRows(s.page).last()).toContainText('Kid');
    await expect(refusalRows(s.page).last()).toContainText(NOT_ADDRESSED);
  }
  await expectAlive(alex);
  await expectAlive(kid);
  await close(alex, kid);
});

test('a room post the server refuses says so in the composer and gives the words back', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex');
  const kid = await open(browser, 'kid');
  const id = await sharedChat(alex, kid, 'room refusal e2e');
  await openChat(kid, id, true);

  await kid.page.route('**/api/social/conversations/*/messages', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        type: 'collab_busy',
        error: 'collab_busy',
        message: 'Another participant’s turn is still generating.',
      }),
    }),
  );

  const text = 'a message to the people here';
  await kid.page.getByTestId('text-input').fill(text);
  await kid.page.getByTestId('send-button').click();

  const line = kid.page.getByTestId('turn-refusal');
  await expect(line).toBeVisible();
  await expect(line).toContainText(
    "Another participant's turn is still generating. Send again when it finishes.",
  );
  await expect(kid.page.getByTestId('text-input')).toHaveValue(text);
  await expect(
    kid.page.locator('[data-testid="message-body"]').filter({ hasText: text }),
  ).toHaveCount(0);

  // Typing the next words clears the line.
  await kid.page.getByTestId('text-input').fill('next words');
  await expect(line).toHaveCount(0);
  await kid.page.unroute('**/api/social/conversations/*/messages');

  await expectAlive(alex);
  await expectAlive(kid);
  await close(alex, kid);
});
