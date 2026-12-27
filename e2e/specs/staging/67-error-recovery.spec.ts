import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { close, expectAlive, messageBodies, open } from './helpers';
import { failOn } from './flaky';

/**
 * A provider that fails in flight (the mock's Flaky endpoint): every failure reads for a person,
 * offers its fix as a button, and a cut, empty, stalled or stopped reply is never saved as a whole
 * answer. A kid gets the sentence alone; an administrator also gets the provider's words, never
 * its HTML.
 */

const SHOTS = process.env.E2E_SHOTS_DIR ?? '';

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`error-recovery/${name}.png`);
  await page.screenshot({ path: file });
  if (SHOTS) {
    fs.mkdirSync(path.join(SHOTS, 'error-recovery'), { recursive: true });
    fs.copyFileSync(file, path.join(SHOTS, 'error-recovery', `${name}.png`));
  }
}

const reply = (page: Page) => messageBodies(page).last();
/** A native failure is stated in the error card; letibot failures keep the Notice. */
const card = (page: Page) => reply(page).getByRole('alert').last();

test('a cut, an empty answer, an overflow and an HTML page each fail with their fix', async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex');
  try {
    await failOn(alex, 'flaky-cut', 'Plan a picnic');
    await expect(card(alex.page)).toContainText('The answer was cut off before it finished', {
      timeout: 30_000,
    });
    await expect(reply(alex.page)).toContainText('Saturday picnic');
    await expect(card(alex.page).getByRole('button', { name: 'Try again' })).toBeVisible();
    /* One labelled retry on the card: no rerun icon, no rating, no grey copy under it. */
    await expect(alex.page.getByTestId('regenerate-generation-button')).toHaveCount(0);
    await expect(
      alex.page.getByRole('button', { name: /Love this|Needs improvement/ }),
    ).toHaveCount(0);
    await shot(alex.page, testInfo, 'cut');
    /* Saved as a failure: a reload shows the same card. */
    await alex.page.reload();
    await expect(card(alex.page)).toContainText('cut off', { timeout: 30_000 });

    await failOn(alex, 'flaky-empty', 'Say something');
    await expect(card(alex.page)).toContainText('The model sent back an empty answer', {
      timeout: 30_000,
    });
    await shot(alex.page, testInfo, 'empty');

    await failOn(alex, 'flaky-context', 'A very long chat');
    await expect(card(alex.page)).toContainText('This chat is too long for the model', {
      timeout: 30_000,
    });
    await expect(card(alex.page).getByRole('button', { name: 'New chat' })).toBeVisible();
    await expect(card(alex.page).getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await shot(alex.page, testInfo, 'context');

    await failOn(alex, 'flaky-502-html', 'Plan a picnic');
    await expect(card(alex.page)).toContainText('Flaky is having trouble right now', {
      timeout: 30_000,
    });
    /* The administrator reads the page's title, never its markup. */
    await expect(card(alex.page)).toContainText('502 Bad Gateway');
    await expect(card(alex.page)).not.toContainText('<html');
    await expect(card(alex.page)).not.toContainText('nginx');
    await shot(alex.page, testInfo, 'html-admin');

    /* Pick another model opens the picker. */
    await card(alex.page).getByRole('button', { name: 'Pick another model' }).click();
    await expect(alex.page.locator('#model-search')).toBeVisible();
    await alex.page.keyboard.press('Escape');
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});

test('a kid on a phone gets plain words and buttons, no status or provider text', async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const kid = await open(browser, 'kid', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    for (const model of ['flaky-504', 'flaky-502-html']) {
      await failOn(kid, model, 'Tell me a joke about dinosaurs');
      await expect(card(kid.page)).toContainText('Flaky is having trouble right now', {
        timeout: 30_000,
      });
      const words = (await card(kid.page).textContent()) ?? '';
      expect(words).not.toMatch(/\b50[24]\b|deadline|Bad Gateway|<html|status/i);
      await expect(card(kid.page).getByRole('button', { name: 'Try again' })).toBeVisible();
      await expect(
        card(kid.page).getByRole('button', { name: 'Pick another model' }),
      ).toBeVisible();
      await shot(kid.page, testInfo, `kid-${model}`);
    }
    /* Try again makes a new version of the failed reply beside the old one. */
    await card(kid.page).getByRole('button', { name: 'Try again' }).click();
    await expect(kid.page.getByText('2 / 2')).toBeVisible({ timeout: 30_000 });
    await expectAlive(kid);
  } finally {
    await close(kid);
  }
});

test('a stalled answer says so, and a stopped one stays marked after a reload', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const alex = await open(browser, 'alex');
  try {
    await failOn(alex, 'flaky-stall', 'Write a thank-you note');
    await expect(reply(alex.page)).toContainText('Saturday picnic', { timeout: 30_000 });
    const hint = alex.page.getByTestId('stream-hint');
    await expect(hint).toHaveAttribute('data-state', 'stalled', { timeout: 45_000 });
    await expect(hint).toContainText('The model has not sent anything for');
    await shot(alex.page, testInfo, 'stalled');
    await hint.getByRole('button', { name: 'Stop' }).click();
    await expect(alex.page.getByTestId('stopped-notice')).toBeVisible({ timeout: 30_000 });
    await expect(alex.page.getByTestId('stopped-notice')).toContainText(
      'You stopped this answer before it finished.',
    );
    await alex.page.reload();
    await expect(alex.page.getByTestId('stopped-notice')).toBeVisible({ timeout: 30_000 });
    await expect(reply(alex.page)).toContainText('Saturday picnic');
    await shot(alex.page, testInfo, 'stopped');
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});

test('a provider that never answers is waited on in words, then offered a way out', async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const alex = await open(browser, 'alex');
  try {
    await failOn(alex, 'flaky-hang', 'Help me write a birthday card');
    const hint = alex.page.getByTestId('stream-hint');
    await expect(hint).toContainText('Waiting for the model', { timeout: 15_000 });
    await shot(alex.page, testInfo, 'waiting');
    await expect(hint).toHaveAttribute('data-state', 'not_started', { timeout: 60_000 });
    await expect(hint.getByRole('button', { name: 'Pick another model' })).toBeVisible();
    await shot(alex.page, testInfo, 'not-started');
    await hint.getByRole('button', { name: 'Stop' }).click();
    await expect(alex.page.getByTestId('stopped-notice')).toBeVisible({ timeout: 30_000 });
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});
