import type { TPushSubscriptionBody } from 'librechat-data-provider';
import { pushSupport } from './support';

/**
 * Subscribing this device: the browser holds the push credential (an endpoint and a key pair),
 * the server only ever stores what the browser hands it. Asking for permission happens inside
 * `enablePush`, which the settings button calls from its click handler — browsers deny a
 * permission prompt that no gesture opened.
 */

export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = window.atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return bytes;
}

function bufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer || buffer.byteLength === 0) {
    return '';
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function subscriptionToBody(subscription: PushSubscription): TPushSubscriptionBody {
  const json =
    typeof subscription.toJSON === 'function'
      ? (subscription.toJSON() as { keys?: { p256dh?: string; auth?: string } } | null)
      : null;
  const p256dh = json?.keys?.p256dh ?? bufferToBase64Url(subscription.getKey('p256dh'));
  const auth = json?.keys?.auth ?? bufferToBase64Url(subscription.getKey('auth'));
  return {
    endpoint: subscription.endpoint,
    keys: { p256dh, auth },
    ua: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
  };
}

async function currentSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration?.pushManager) {
    return null;
  }
  return (await registration.pushManager.getSubscription()) ?? null;
}

export async function currentSubscriptionEndpoint(): Promise<string | null> {
  if (pushSupport() !== 'supported') {
    return null;
  }
  try {
    return (await currentSubscription())?.endpoint ?? null;
  } catch {
    return null;
  }
}

export type EnablePushError = { code: 'denied' | 'dismissed' | 'unsupported' | 'failed' };

/**
 * Asks for permission and subscribes this device. Must be called from a user gesture.
 * @throws {{ code: EnablePushError['code'] }} when the person declines or the browser refuses.
 */
export async function enablePush(vapidPublicKey: string): Promise<TPushSubscriptionBody> {
  if (pushSupport() !== 'supported') {
    throw { code: 'unsupported' } satisfies EnablePushError;
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw { code: permission === 'denied' ? 'denied' : 'dismissed' } satisfies EnablePushError;
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      }));
    return subscriptionToBody(subscription);
  } catch {
    throw { code: 'failed' } satisfies EnablePushError;
  }
}

/** Ends this device's subscription with the push service; the caller also forgets it server-side. */
export async function disablePush(): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  try {
    const subscription = await currentSubscription();
    await subscription?.unsubscribe();
  } catch {
    /* Already gone at the push service: forgetting it here is all that is left to do. */
  }
}
