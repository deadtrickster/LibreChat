import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Session } from './helpers';
import { conversationId, send } from './helpers';

/** Picks a Flaky model through the picker's search. */
export async function pickFlaky(page: Page, model: string) {
  await page.getByTestId('model-selector-button').first().click();
  await page.getByRole('dialog', { name: 'Select a model' }).waitFor();
  /* The search reaches a model at any viewport, where a phone's submenu may not show it. */
  await page.locator('#model-search').fill(model);
  /* A search result row is named by the model and its Pin action. */
  const option = page.getByRole('option', { name: new RegExp(`^${model}(\\s|$)`) }).last();
  await expect(option).toBeVisible({ timeout: 10_000 });
  await option.click();
  await expect(page.getByTestId('model-selector-button').first()).toContainText(model);
}

/** A new chat on `model` with one prompt; the conversation id once the server named it. */
export async function failOn(s: Session, model: string, prompt: string): Promise<string> {
  await s.page.goto('/c/new');
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await pickFlaky(s.page, model);
  await send(s.page, prompt);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  return conversationId(s.page);
}
