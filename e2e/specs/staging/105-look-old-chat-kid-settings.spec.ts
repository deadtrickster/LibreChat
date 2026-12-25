import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  OLD_LETIBOT,
  apiAs,
  close,
  expectAlive,
  landingSettled,
  open,
  openChat,
  letibotKeyFor,
  primeOldLetibotMedia,
} from './helpers';

/**
 * Look shots: an old letibot chat read back as parts (files, a card, a folded run of notes, a
 * picture) and a guardian's settings for a kid, whose safe search is no longer a choice. Phone,
 * tablet and desktop, light and dark, into E2E_SHOTS_DIR.
 */
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');

const VIEWPORTS = [
  { width: 390, height: 844, phone: true },
  { width: 900, height: 1000, phone: false },
  { width: 1440, height: 900, phone: false },
];
const THEMES = ['light', 'dark'] as const;

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await landingSettled(page);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await primeOldLetibotMedia();
  const { api: admin, userId: alexId } = await apiAs('alex');
  const { userId: kidId } = await apiAs('kid');
  const res = await admin.put(`/api/assistant/family/${kidId}/guardianship`, {
    data: { guardians: [alexId], ageBand: 'child8' },
  });
  expect(res.ok(), `guardianship ${res.status()}`).toBeTruthy();
  await admin.dispose();
});

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    const tag = `${viewport.width}x${viewport.height}-${theme}`;

    test(`old letibot chat read as parts ${tag}`, async ({ browser }) => {
      const s = await open(browser, 'alex', {
        viewport: { width: viewport.width, height: viewport.height },
        ...(viewport.phone ? { hasTouch: true, isMobile: true } : {}),
      });
      const { page } = s;
      await page.context().addInitScript((chosen) => {
        localStorage.setItem('color-theme', chosen);
      }, theme);
      await letibotKeyFor(s.api);
      await openChat(s, OLD_LETIBOT.notes);
      const group = page.getByTestId('background-group');
      await expect(group).toBeVisible();
      const picture = page.getByTestId('letibot-tool-media').locator('img').first();
      await expect
        .poll(() => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth))
        .toBeGreaterThan(0);
      await group.scrollIntoViewIfNeeded();
      await shot(page, `old-chat-folded-${tag}`);
      await group.getByTestId('background-summary').click();
      await expect(group.getByTestId('background-note')).toHaveCount(3);
      await group.scrollIntoViewIfNeeded();
      await shot(page, `old-chat-open-${tag}`);
      await page.getByTestId('file-changes').scrollIntoViewIfNeeded();
      await shot(page, `old-chat-files-card-${tag}`);
      await picture.scrollIntoViewIfNeeded();
      await shot(page, `old-chat-picture-${tag}`);

      await openChat(s, OLD_LETIBOT.parts);
      await expect(page.getByTestId('file-changes')).toBeVisible();
      await page.getByTestId('file-changes').scrollIntoViewIfNeeded();
      await shot(page, `old-parts-${tag}`);
      await expectAlive(s);
      await close(s);
    });

    test(`kid assistant settings ${tag}`, async ({ browser }) => {
      const { userId: kidId } = await apiAs('kid');
      const s = await open(browser, 'alex', {
        viewport: { width: viewport.width, height: viewport.height },
        ...(viewport.phone ? { hasTouch: true, isMobile: true } : {}),
      });
      const { page } = s;
      await page.context().addInitScript((chosen) => {
        localStorage.setItem('color-theme', chosen);
      }, theme);
      await page.goto('/c/new?settings=account');
      const kid = page.getByTestId(`assistant-kid-${kidId}`);
      await expect(kid).toBeVisible({ timeout: 15_000 });
      await kid.scrollIntoViewIfNeeded();
      // Safe search is strict for every kid: the settings offer no choice of it.
      await expect(kid.getByText('Safe search', { exact: true })).toHaveCount(0);
      await shot(page, `kid-settings-${tag}`);
      await expectAlive(s);
      await close(s);
    });
  }
}
