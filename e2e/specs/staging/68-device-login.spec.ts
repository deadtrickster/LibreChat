import { expect, test } from '@playwright/test';
import type { Browser, Page } from '@playwright/test';
import { apiAs, close, open, PASSWORD, USERS } from './helpers';

/**
 * Sign-in by code: a signed-out TV shows a code and a QR, a signed-in phone approves it, and the
 * TV lands in the app with that account. Deny and expiry reach the TV, a kid approves only for
 * their own account, an admin can sign the TV in as a device account, and a phone that is signed
 * out goes through the login page and back to the confirm step.
 */

const TV = { width: 1920, height: 1080 };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

async function tvPage(browser: Browser, query = 'name=Living%20room') {
  const context = await browser.newContext({ viewport: TV });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(`/device-login?${query}`);
  const code = page.getByTestId('device-login-code');
  await expect(code).toHaveText(/^[A-Z]{4}-[A-Z]{4}$/, { timeout: 30_000 });
  return { context, page, errors, userCode: (await code.textContent()) as string };
}

async function expectTvSignedIn(page: Page) {
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
}

test('the TV shows a big code and a QR, and the remote moves focus', async ({ browser }) => {
  const tv = await tvPage(browser);
  try {
    const qr = tv.page.getByTestId('device-login-qr');
    await expect(qr).toBeVisible();
    const box = await qr.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(300);
    const codeBox = await tv.page.getByTestId('device-login-code').boundingBox();
    /* About 110 px tall letters on a 1080p screen: readable from three metres. */
    expect(codeBox!.height).toBeGreaterThanOrEqual(90);
    await expect(qr.locator('svg title')).toHaveText(/QR code/);
    await expect(tv.page.getByTestId('device-login-status')).toContainText('Code expires in');

    await expect(tv.page.getByTestId('device-login-password')).toBeFocused();
    await tv.page.keyboard.press('ArrowDown');
    await expect(tv.page.getByTestId('device-login-password')).toBeFocused();
    const ring = await tv.page
      .getByTestId('device-login-password')
      .evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(ring).not.toBe('none');
    expect(tv.errors).toEqual([]);
  } finally {
    await tv.context.close();
  }
});

test('a kid approves the TV from their own phone and the TV signs in as the kid', async ({
  browser,
}) => {
  const tv = await tvPage(browser);
  const phone = await open(browser, 'kid', PHONE);
  try {
    await phone.page.goto(`/activate?code=${tv.userCode}`);
    const device = phone.page.getByTestId('activate-device');
    await expect(device).toContainText('Living room');
    await expect(device).toContainText(/Chrome/);
    await expect(phone.page.getByTestId('activate-code')).toHaveText(tv.userCode);
    await expect(phone.page.getByTestId('activate-as')).toContainText(USERS.kid.email);
    await expect(phone.page.getByTestId('activate-accounts')).toHaveCount(0);
    await phone.page.getByTestId('activate-approve').click();
    await expect(phone.page.getByTestId('activate-done')).toContainText('Kid');

    await expectTvSignedIn(tv.page);
    const me = await tv.page.evaluate(async () => {
      const refresh = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
      return (await refresh.json()).user?.email;
    });
    expect(me).toBe(USERS.kid.email);

    // The code is spent: a second look finds nothing to approve.
    await phone.page.goto(`/activate?code=${tv.userCode}`);
    await expect(phone.page.getByTestId('activate-error')).toBeVisible();
  } finally {
    await tv.context.close();
    await close(phone);
  }
});

test('a code typed on a phone and denied leaves the TV signed out with a new-code button', async ({
  browser,
}) => {
  const tv = await tvPage(browser);
  const phone = await open(browser, 'sam', PHONE);
  try {
    await phone.page.goto('/activate');
    await phone.page
      .getByTestId('activate-code-input')
      .fill(tv.userCode.replace('-', '').toLowerCase());
    await expect(phone.page.getByTestId('activate-code-input')).toHaveValue(tv.userCode);
    await phone.page.getByTestId('activate-continue').click();
    await expect(phone.page.getByTestId('activate-device')).toBeVisible();
    await phone.page.getByTestId('activate-deny').click();
    await expect(phone.page.getByTestId('activate-done')).toContainText('Denied');

    await expect(tv.page.getByTestId('device-login-status')).toContainText('denied', {
      timeout: 20_000,
    });
    const again = tv.page.getByTestId('device-login-new-code');
    await expect(again).toBeFocused();
    await tv.page.keyboard.press('Enter');
    await expect(tv.page.getByTestId('device-login-code')).not.toHaveText(tv.userCode, {
      timeout: 15_000,
    });
    expect(tv.page.url()).toContain('/device-login');
  } finally {
    await tv.context.close();
    await close(phone);
  }
});

test('an expired code is refused on the phone and the TV offers a new one', async ({ browser }) => {
  const tv = await tvPage(browser, 'ttl=12');
  const phone = await open(browser, 'sam', PHONE);
  try {
    await expect(tv.page.getByTestId('device-login-status')).toContainText('expired', {
      timeout: 25_000,
    });
    await expect(tv.page.getByTestId('device-login-new-code')).toBeFocused();
    await expect(tv.page.getByTestId('device-login-qr')).toHaveCount(0);
    await phone.page.goto(`/activate?code=${tv.userCode}`);
    await expect(phone.page.getByTestId('activate-error')).toContainText('expired');
  } finally {
    await tv.context.close();
    await close(phone);
  }
});

test('an admin makes a device account and signs the TV in as it', async ({ browser }) => {
  const tv = await tvPage(browser);
  const phone = await open(browser, 'alex', PHONE);
  const name = `Living room TV ${Date.now() % 100000}`;
  try {
    await phone.page.goto(`/activate?code=${tv.userCode}`);
    const accounts = phone.page.getByTestId('activate-accounts');
    await expect(accounts).toBeVisible();
    await expect(accounts.getByRole('radio', { name: /^Me / })).toBeChecked();
    await expect(accounts.getByRole('radio', { name: new RegExp(USERS.kid.email) })).toBeVisible();
    await expect(phone.page.getByTestId('activate-new-account-role')).toHaveValue('USER');
    await phone.page.getByTestId('activate-new-account').fill(name);
    await phone.page.getByTestId('activate-create-account').click();
    await expect(accounts.getByRole('radio', { name: `${name} (device account)` })).toBeChecked();
    await phone.page.getByTestId('activate-approve').click();
    await expect(phone.page.getByTestId('activate-done')).toContainText(name);

    await expectTvSignedIn(tv.page);
    const listed = await (await phone.api.get('/api/admin/users?limit=200')).json();
    const row = listed.users.find((u: { name: string }) => u.name === name);
    expect(row).toEqual(
      expect.objectContaining({ provider: 'device', accountKind: 'device', role: 'USER' }),
    );
  } finally {
    await tv.context.close();
    await close(phone);
  }
});

test('a non-admin cannot approve for someone else', async () => {
  const sam = await apiAs('sam');
  const kid = await apiAs('kid');
  try {
    const code = await (await sam.api.post('/api/auth/device/code', { data: {} })).json();
    const res = await sam.api.post('/api/auth/device/approve', {
      data: { user_code: code.user_code, account_id: kid.userId },
    });
    expect(res.status()).toBe(403);
    expect(await res.json()).toEqual({ error: 'account_not_allowed' });
  } finally {
    await sam.api.dispose();
    await kid.api.dispose();
  }
});

test('a signed-out phone signs in first and comes back to the confirm step', async ({
  browser,
}) => {
  const tv = await tvPage(browser);
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  try {
    await page.goto(`/activate?code=${tv.userCode}`);
    await page.waitForURL(/\/login/, { timeout: 30_000 });
    await page.getByLabel('Email').fill(USERS.sam.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByTestId('login-button').click();
    await page.waitForURL(/\/activate\?code=/, { timeout: 30_000 });
    await expect(page.getByTestId('activate-code')).toHaveText(tv.userCode);
    await page.getByTestId('activate-approve').click();
    await expectTvSignedIn(tv.page);
  } finally {
    await tv.context.close();
    await context.close();
  }
});

test('the login page links to the device page', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('login-with-phone').click();
  await page.waitForURL(/\/device-login$/);
  await expect(page.getByTestId('device-login-code')).toHaveText(/^[A-Z]{4}-[A-Z]{4}$/, {
    timeout: 30_000,
  });
});
