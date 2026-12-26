import { httpError, userOf } from './api';
import type { TvUser } from './api';

/*
 * Device sign-in (RFC 8628 shape) at /api/auth/device: `code` issues a code, `token` is polled
 * until a signed-in phone approves it. A server without the routes answers 404, which the TV
 * shows as "not available yet" instead of failing.
 */

export type DeviceCode = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
};

export type PollResult =
  | { status: 'pending' }
  | { status: 'slow_down'; interval: number }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'ok'; token: string; user: TvUser | null };

const BASE = '/api/auth/device';

async function post(path: string, body: unknown): Promise<{ status: number; data: unknown }> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      credentials: 'include',
    });
  } catch {
    throw httpError(0, null);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

export async function requestCode(name: string): Promise<DeviceCode> {
  const { status, data } = await post('/code', { name });
  const code = data as DeviceCode | null;
  if (status !== 200 || !code || !code.device_code || !code.user_code) {
    throw httpError(status, data);
  }
  return code;
}

export async function pollToken(deviceCode: string): Promise<PollResult> {
  const { status, data } = await post('/token', { device_code: deviceCode });
  const body = (data || {}) as Record<string, unknown>;
  if (status === 200 && typeof body.token === 'string') {
    return { status: 'ok', token: body.token, user: userOf(body.user) };
  }
  switch (body.error) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down', interval: Number(body.interval) || 0 };
    case 'expired_token':
    case 'invalid_grant':
      return { status: 'expired' };
    case 'access_denied':
      return { status: 'denied' };
    default:
      throw httpError(status, data);
  }
}

/** The QR and the words both need an absolute address the phone can open. */
export function absoluteUri(uri: string, origin: string): string {
  if (/^https?:\/\//i.test(uri)) {
    return uri;
  }
  return origin.replace(/\/+$/, '') + (uri.charAt(0) === '/' ? uri : `/${uri}`);
}

/** "9:05" from seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const rest = s % 60;
  return `${Math.floor(s / 60)}:${rest < 10 ? '0' : ''}${rest}`;
}
