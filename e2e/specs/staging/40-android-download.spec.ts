import crypto from 'node:crypto';
import fs from 'node:fs';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { BASE_URL, close, expectAlive, open } from './helpers';

/**
 * The Android app download: up.sh puts a fixture APK and its version.json in the directory
 * ANDROID_APK_DIR names. Both files are fetched with no login (a fresh device and the app's own
 * update check have none), the APK's hash matches what version.json says, and Settings > About
 * links to the download page, whose link hands over the same bytes.
 */
type Version = {
  versionCode: number;
  versionName: string;
  sha256: string;
  apk: string;
  minSdk: number;
};

/** Settings at its About tab, on any screen size. */
async function openAbout(page: Page) {
  const account = page.getByTestId('nav-user');
  const drawer = page.getByTestId('header-open-sidebar-button');
  // Below the drawer breakpoint the account button lives in the closed sidebar.
  await expect(account.or(drawer).filter({ visible: true }).first()).toBeVisible();
  if (!(await account.isVisible())) {
    await drawer.click();
  }
  await account.click();
  await page.getByTestId('nav-settings').click();
  await page.getByRole('tab', { name: 'About' }).click();
}

const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

test('the APK and its version file download without a login, and the hash matches', async () => {
  const anon = await pwRequest.newContext({ baseURL: BASE_URL });
  try {
    const versionRes = await anon.get('/download/android/version.json');
    expect(versionRes.status()).toBe(200);
    expect(versionRes.headers()['content-type']).toMatch(/^application\/json/);
    expect(versionRes.headers()['cache-control']).toBe('no-cache');
    const version = (await versionRes.json()) as Version;
    expect(version.apk).toBe('letichat.apk');
    expect(version.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Number.isInteger(version.versionCode)).toBe(true);

    const apkRes = await anon.get('/download/android/letichat.apk');
    expect(apkRes.status()).toBe(200);
    expect(apkRes.headers()['content-type']).toBe('application/vnd.android.package-archive');
    expect(apkRes.headers()['content-disposition']).toBe('attachment; filename="letichat.apk"');
    expect(sha256(await apkRes.body())).toBe(version.sha256);

    const pageRes = await anon.get('/download/android');
    expect(pageRes.status()).toBe(200);
    expect(await pageRes.text()).toContain(version.sha256);

    // Another name is refused here, not answered by the app's own page.
    const other = await anon.get('/download/android/other.apk');
    expect(other.status()).toBe(404);
    expect(await other.text()).not.toContain('<div id="root"');
  } finally {
    await anon.dispose();
  }
});

test('Settings > About links to the download page, and its link hands over the APK', async ({
  browser,
}) => {
  const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  try {
    const config = await s.api.get('/api/config');
    expect((await config.json()).androidApp).toBe(true);

    await openAbout(s.page);
    const link = s.page.getByTestId('about-android-app');
    await expect(link).toBeVisible();
    await expect(link).toHaveText('Get the Android app');
    await expect(link).toHaveAttribute('href', '/download/android');

    await link.click();
    await s.page.waitForURL(/\/download\/android$/);
    const version = (await (await s.api.get('/download/android/version.json')).json()) as Version;
    await expect(s.page.getByText(version.sha256)).toBeVisible();

    const [download] = await Promise.all([
      s.page.waitForEvent('download'),
      s.page.getByRole('link', { name: 'Download letichat.apk' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('letichat.apk');
    const saved = await download.path();
    expect(sha256(fs.readFileSync(saved))).toBe(version.sha256);
  } finally {
    await close(s);
  }
});

test('a person on a phone sees the link in About too', async ({ browser }) => {
  const s = await open(browser, 'kid', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    await openAbout(s.page);
    await expect(s.page.getByTestId('about-android-app')).toBeVisible();
    await expectAlive(s);
  } finally {
    await close(s);
  }
});
