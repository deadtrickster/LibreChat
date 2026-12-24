import { apiBaseUrl, request } from 'librechat-data-provider';

/** What `/api/auth/device/code` answers (RFC 8628 field names). */
export type DeviceCode = {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
};

export type DevicePoll =
  | { kind: 'signed_in' }
  | { kind: 'pending'; interval?: number }
  | { kind: 'slow_down'; interval: number }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'failed'; status: number };

export type DeviceView = {
  id: string;
  name: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
};

export type DeviceAccount = {
  id: string;
  name: string;
  email: string | null;
  role: string;
  kind: 'self' | 'device' | 'person';
};

export type DeviceLookup = {
  device: DeviceView;
  account: DeviceAccount;
  canChoose: boolean;
  accounts?: DeviceAccount[];
  /** Admins only: the roles a new device account may get, and the one it gets by default. */
  roles?: string[];
  defaultRole?: string;
};

const url = (path: string) => `${apiBaseUrl()}/api/auth/device/${path}`;

/** The device side runs signed out, so it uses fetch with the session cookie, not the axios client. */
export async function requestDeviceCode(
  body: { name?: string; expires_in?: number } = {},
): Promise<DeviceCode> {
  const res = await fetch(url('code'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`device code ${res.status}`);
  }
  return res.json();
}

export async function pollDeviceToken(deviceCode: string): Promise<DevicePoll> {
  const res = await fetch(url('token'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      device_code: deviceCode,
    }),
  });
  if (res.ok) {
    return { kind: 'signed_in' };
  }
  const body = await res.json().catch(() => ({}));
  switch (body?.error) {
    case 'authorization_pending':
      return { kind: 'pending', interval: body.interval };
    case 'slow_down':
      return { kind: 'slow_down', interval: body.interval };
    case 'access_denied':
      return { kind: 'denied' };
    case 'expired_token':
    case 'invalid_grant':
      return { kind: 'expired' };
    default:
      return { kind: 'failed', status: res.status };
  }
}

/** The approving side is signed in: the axios client carries its bearer token. */
export const lookupDevice = (userCode: string): Promise<DeviceLookup> =>
  request.post(url('lookup'), { user_code: userCode });

export const approveDevice = (
  userCode: string,
  accountId?: string,
): Promise<{ ok: true; account: DeviceAccount }> =>
  request.post(url('approve'), { user_code: userCode, account_id: accountId });

export const denyDevice = (userCode: string): Promise<{ ok: true }> =>
  request.post(url('deny'), { user_code: userCode });

export const createDeviceAccount = (
  name: string,
  role?: string,
): Promise<{ account: DeviceAccount }> => request.post(url('accounts'), { name, role });

/** The HTTP status and the route's error word of a failed axios call. */
export function failureOf(err: unknown): { status: number; error?: string } {
  const response = (err as { response?: { status?: number; data?: { error?: string } } })?.response;
  return { status: response?.status ?? 0, error: response?.data?.error };
}
