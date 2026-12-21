import { expect, test } from '@playwright/test';
import type { Session } from './helpers';
import {
  answerOnScreen,
  close,
  expectAlive,
  expectMessage,
  open,
  startChat,
  typeAndSend,
} from './helpers';

async function deletePersona(s: Session, name: string) {
  const existing = await (await s.api.get('/api/social/personas')).json();
  for (const p of Array.isArray(existing) ? existing : []) {
    if (p.name === name) {
      await s.api.delete(`/api/social/personas/${p.personaId ?? p.id ?? p._id}`);
    }
  }
}

test('the persona dialog creates a persona with handle and aliases', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await deletePersona(alex, 'Nova');

  await page.getByTestId('nav-panel-personas').click();
  const panel = page.getByTestId('personas-panel');
  await panel.getByRole('button', { name: 'New persona' }).click();
  const form = page.getByTestId('persona-dialog');
  await form.locator('#persona-name').fill('Nova');
  await form.locator('#persona-handle').fill('nova');
  await form.locator('#persona-aliases').fill('Nova, Нова');
  await form.locator('#persona-endpoint').selectOption('Mock');
  const model = form.locator('#persona-model');
  await expect(model, 'model list for the chosen endpoint').toContainText('mock-chat');
  await model.selectOption('mock-chat');
  await form.locator('#persona-instructions').fill('You are Nova.');
  await page.locator('button[type="submit"][form="persona-form"]').click();
  await expect(form).toBeHidden();
  await expect(panel.getByRole('list', { name: 'Personas' })).toContainText('Nova');

  const saved = (await (await alex.api.get('/api/social/personas')).json()).find(
    (p: { name: string }) => p.name === 'Nova',
  );
  expect(saved.handle).toBe('nova');
  expect(saved.aliases).toEqual(expect.arrayContaining(['Nova', 'Нова']));
  await expectAlive(alex);
  await close(alex);
});

test('an addressed persona streams a reply; its question card takes a tap', async ({ browser }) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await deletePersona(alex, 'Vega');
  const created = await alex.api.post('/api/social/personas', {
    data: {
      name: 'Vega',
      handle: 'vega',
      aliases: ['Vega', 'Wega'],
      endpoint: 'Mock',
      model: 'mock-chat',
      instructions: 'You are Vega, a friendly quiz host.',
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  const id = await startChat(alex, 'persona room e2e-per-0');
  await page.getByTestId('nav-panel-personas').click();
  const inChat = page.getByTestId('conversation-personas');
  // Adding a persona makes the chat live; wait for its event stream as a person would see it.
  const live = page.waitForResponse((r) => r.url().includes(`/api/convos/${id}/events`), {
    timeout: 20_000,
  });
  await inChat.getByRole('button', { name: 'Vega' }).click();
  const connected = await live.then(() => true).catch(() => false);
  expect.soft(connected, 'chat follows live events once the persona is added').toBe(true);
  await expect(inChat.getByRole('button', { name: 'Remove Vega' })).toBeVisible();

  // No random delay or cooldown in the test.
  const floor = await alex.api.patch(`/api/social/personas/conversations/${id}/floor`, {
    data: { minDelayMs: 0, maxDelayMs: 0, cooldownMs: 0 },
  });
  expect(floor.ok()).toBeTruthy();

  await typeAndSend(page, '@vega hello there e2e-per-1');
  await answerOnScreen(alex, id, 'Vega answers: persona reply to');

  // A question card renders as buttons; a tap posts the answer and locks the card.
  await typeAndSend(page, 'Vega, quiz me e2e-card');
  const card = page.getByTestId('question-card').last();
  await answerOnScreen(alex, id, 'Vega posted the quiz');
  await expect(card).toBeVisible();
  await expect(card).toContainText('E2E quiz: which colour is the sky?');
  const choices = card.getByTestId('question-card-choice');
  await expect(choices).toHaveCount(3);
  await choices.filter({ hasText: 'Blue' }).click();
  await expectMessage(page, '→ Blue');
  await expect(choices.first()).toBeDisabled();
  await answerOnScreen(alex, id, 'Vega saw the answer');

  await expectAlive(alex);
  await close(alex);
});
