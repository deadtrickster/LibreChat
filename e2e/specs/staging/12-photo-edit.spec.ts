import crypto from 'crypto';
import { expect, test } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  expectMessage,
  open,
  testPng,
  typeAndSend,
  waitForAnswer,
} from './helpers';

test('a photo attached in chat reaches an image tool as a data URL and its id survives the turn', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;

  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  const uploaded = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'e2e-photo.png', mimeType: 'image/png', buffer: testPng() });
  expect((await uploaded).ok(), 'photo upload').toBeTruthy();

  await typeAndSend(page, 'e2e-photo make the fur pink');
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);

  // image_upload gets the attachment handle, and answers with the id image_edit targets.
  await waitForAnswer(alex, id, 'img-e2e-edit1');
  await expectMessage(page, 'img-e2e-edit1');

  const messages = await (await alex.api.get(`/api/messages/${id}`)).json();
  const userMessage = messages.find((m: { isCreatedByUser?: boolean }) => m.isCreatedByUser);
  const assistant = messages.find(
    (m: { isCreatedByUser?: boolean; unfinished?: boolean }) => !m.isCreatedByUser && !m.unfinished,
  );
  const photo = userMessage.files?.[0];
  expect(photo?.file_id, 'uploaded photo is attached to the user turn').toBeTruthy();

  // The model was handed the attachment's handle and passed it back to the tool.
  expect(JSON.stringify(assistant)).toContain(`attachment:${photo.file_id}`);

  // The bytes the tool received are the stored attachment, not a re-encoded copy.
  const received = JSON.stringify(assistant).match(/sha256 ([0-9a-f]{64})/);
  expect(received, 'image_upload reported the bytes it decoded').toBeTruthy();
  const download = await alex.api.get(`/api/files/download/${alex.userId}/${photo.file_id}`);
  expect(download.ok(), 'download the stored attachment').toBeTruthy();
  const stored = await download.body();
  expect(crypto.createHash('sha256').update(stored).digest('hex')).toBe(received?.[1]);

  // The edited image comes back to the chat as an attachment beside the photo.
  await expect(page.getByRole('button', { name: /^View .* in dialog$/ })).toHaveCount(2, {
    timeout: 30_000,
  });

  // A later turn still sees the image id the edit returned.
  await typeAndSend(page, 'e2e-photo-later which ids do you see');
  await waitForAnswer(alex, id, 'Earlier ids:');
  const after = await (await alex.api.get(`/api/messages/${id}`)).json();
  const later = after.find((m: { text?: string; content?: unknown }) =>
    JSON.stringify([m.text ?? '', m.content ?? '']).includes('Earlier ids:'),
  );
  expect(JSON.stringify(later ?? {}), 'the edit result is still in context').toContain(
    'img-e2e-edit1',
  );

  await expectAlive(alex);
  await close(alex);
});
