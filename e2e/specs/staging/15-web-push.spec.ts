import crypto from 'crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import {
  close,
  expectAlive,
  expectMessage,
  open,
  openChat,
  sharedChat,
  typeAndSend,
} from './helpers';
import type { Page } from '@playwright/test';

/**
 * Web push end to end: a device subscribes from Settings, another person mentions it in a shared
 * chat, and the push service receives an encrypted payload with a VAPID authorization.
 *
 * The browser's push service is the staging mock (the subscription endpoint points at it), so no
 * real push service is involved and nothing is displayed — the assertion is the encrypted POST.
 * The subscription keys are a real P-256 pair minted here, so the server encrypts a payload it
 * believes a browser can open.
 */
const MOCK_URL = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
/** What the api container can reach inside the compose network. */
const MOCK_PUSH_TARGET = 'mock:8000';

function pushKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

/** Stands in for the browser's push service: a subscribe hands back the mock endpoint, and the
 * subscription exists only from then on, as in a real browser. */
function fakePushSubscription({
  endpoint,
  keys,
}: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}) {
  const bytes = (value: string) =>
    Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  let current: ReturnType<typeof subscription> | null = null;
  const subscription = () => ({
    endpoint,
    expirationTime: null,
    options: { userVisibleOnly: true, applicationServerKey: null },
    getKey: (name: string) =>
      name === 'p256dh' ? bytes(keys.p256dh).buffer : bytes(keys.auth).buffer,
    toJSON: () => ({ endpoint, expirationTime: null, keys }),
    unsubscribe: async () => {
      current = null;
      return true;
    },
  });
  class FakePushManager {
    async subscribe() {
      current = subscription();
      return current;
    }
    async getSubscription() {
      return current;
    }
  }
  Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {
    configurable: true,
    get() {
      return new FakePushManager();
    },
  });
}

/**
 * Headless Chromium's shell answers `Notification.permission` with "denied" even for a context
 * granted the permission (measured: `requestPermission()` and `navigator.permissions` both say
 * "granted"), so the app would show its blocked message. The context is granted the permission
 * for real; this pins the legacy property to match.
 */
function grantedNotifications() {
  try {
    Object.defineProperty(Notification, 'permission', {
      configurable: true,
      get: () => 'granted',
    });
  } catch {
    /* a browser that will not let the property be pinned keeps its own answer */
  }
}

async function mockLog(): Promise<
  Array<{ method: string; path: string; headers?: Record<string, string>; body?: unknown }>
> {
  const api = await pwRequest.newContext();
  try {
    const res = await api.get(`${MOCK_URL}/_log`);
    return res.ok() ? ((await res.json()) as never) : [];
  } finally {
    await api.dispose();
  }
}

const pushesTo = async (path: string) =>
  (await mockLog()).filter((entry) => entry.method === 'POST' && entry.path === path);

async function openSettings(page: Page) {
  await page.getByTestId('nav-user').click();
  await page.getByTestId('nav-settings').click();
  await expect(page.getByTestId('push-enable').or(page.getByTestId('push-enabled'))).toBeVisible({
    timeout: 15_000,
  });
}

test.describe('web push', () => {
  test('a mention reaches a device subscribed from Settings, encrypted, through the push service', async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex');
    const sam = await open(browser, 'sam', { permissions: ['notifications'] });
    const keys = pushKeys();
    const path = '/push/e2e-sam';
    await sam.context.addInitScript(fakePushSubscription, {
      endpoint: `http://${MOCK_PUSH_TARGET}${path}`,
      keys,
    });
    await sam.context.addInitScript(grantedNotifications);
    await sam.page.reload();
    await expect(sam.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await sam.page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    // Turning notifications on is the one click that asks for permission.
    await openSettings(sam.page);
    await sam.page.getByTestId('push-enable').click();
    await expect(sam.page.getByTestId('push-enabled')).toBeVisible({ timeout: 15_000 });
    await sam.page.keyboard.press('Escape');

    // Sam is looking at an empty chat, not at the shared one.
    const id = await sharedChat(alex, sam, 'push e2e-push-0');
    await sam.page.goto('/c/new');
    await expect(sam.page.getByTestId('text-input')).toBeVisible();

    const before = (await pushesTo(path)).length;
    await openChat(alex, id, true);
    await typeAndSend(alex.page, '@Sam please look at this e2e-push-1');
    await expectMessage(alex.page, 'e2e-push-1');

    await expect
      .poll(async () => (await pushesTo(path)).length, {
        timeout: 30_000,
        message: 'the push service should receive a notification for Sam',
      })
      .toBeGreaterThan(before);

    const pushes = await pushesTo(path);
    const payload = pushes[pushes.length - 1];
    expect(payload.headers?.['content-encoding']).toBe('aes128gcm');
    expect(payload.headers?.['content-type']).toBe('application/octet-stream');
    expect(payload.headers?.authorization).toMatch(/^vapid t=[^,]+, k=/);
    /* The body is the encrypted record: an 86-byte header plus ciphertext and its tag. */
    expect((payload.body as { bytes?: number })?.bytes ?? 0).toBeGreaterThan(100);

    await expectAlive(alex);
    await expectAlive(sam);
    await close(alex, sam);
  });

  test('a kind turned off in Settings stops its notifications', async ({ browser }) => {
    const alex = await open(browser, 'alex');
    const sam = await open(browser, 'sam', { permissions: ['notifications'] });
    const keys = pushKeys();
    const path = '/push/e2e-sam-quiet';
    await sam.context.addInitScript(fakePushSubscription, {
      endpoint: `http://${MOCK_PUSH_TARGET}${path}`,
      keys,
    });
    await sam.context.addInitScript(grantedNotifications);
    await sam.page.reload();
    await expect(sam.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await sam.page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    await openSettings(sam.page);
    await sam.page.getByTestId('push-enable').click();
    await expect(sam.page.getByTestId('push-enabled')).toBeVisible({ timeout: 15_000 });

    // Mentions off: the toggle writes the preference straight to the server.
    const mentions = sam.page.getByTestId('push-kind-mentions');
    await expect(mentions).toHaveAttribute('aria-checked', 'true');
    await mentions.click();
    await expect(mentions).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 });
    await sam.page.keyboard.press('Escape');

    const id = await sharedChat(alex, sam, 'push e2e-push-quiet-0');
    await sam.page.goto('/c/new');
    await expect(sam.page.getByTestId('text-input')).toBeVisible();

    const before = (await pushesTo(path)).length;
    await openChat(alex, id, true);
    await typeAndSend(alex.page, '@Sam this mention is muted e2e-push-quiet-1');
    await expectMessage(alex.page, 'e2e-push-quiet-1');
    await alex.page.waitForTimeout(6_000);

    expect((await pushesTo(path)).length, 'a muted kind sends no notification').toBe(before);

    await expectAlive(alex);
    await expectAlive(sam);
    await close(alex, sam);
  });
});
