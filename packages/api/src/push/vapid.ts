import crypto from 'node:crypto';
import { decodeKey, toBase64Url } from './encrypt';

/**
 * Voluntary Application Server Identification (RFC 8292) in the shape every push service takes:
 * an ES256 JWT over the endpoint's own origin, sent as `Authorization: vapid t=…, k=…`.
 * The private key never leaves this module; only the public half is given to browsers.
 */

export interface VapidConfig {
  /** Uncompressed P-256 point, base64url: `applicationServerKey` for `pushManager.subscribe`. */
  publicKey: string;
  /** 32-byte P-256 scalar, base64url. Never logged, never sent to a browser. */
  privateKey: string;
  /** `mailto:` or `https:` contact for the push service. */
  subject: string;
}

export type VapidResult = { ok: true; config: VapidConfig } | { ok: false; reason: string };

const TOKEN_TTL_SECONDS = 12 * 60 * 60;
const SUBJECT_RE = /^(?:mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/i;

function signingKey(config: VapidConfig): crypto.KeyObject {
  const privateBytes = decodeKey(config.privateKey);
  const publicBytes = decodeKey(config.publicKey);
  if (!privateBytes || !publicBytes) {
    throw new Error('VAPID keys are not readable');
  }
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: toBase64Url(privateBytes),
      x: toBase64Url(publicBytes.subarray(1, 33)),
      y: toBase64Url(publicBytes.subarray(33, 65)),
    },
    format: 'jwk',
  });
}

/** Reads the key pair from the environment, or says why the feature stays off. */
export function readVapid(env: NodeJS.ProcessEnv = process.env): VapidResult {
  const publicKey = (env.VAPID_PUBLIC_KEY ?? '').trim();
  const privateKey = (env.VAPID_PRIVATE_KEY ?? '').trim();
  const subject = (env.VAPID_SUBJECT ?? '').trim();
  if (!publicKey || !privateKey) {
    return { ok: false, reason: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not set' };
  }
  if (!SUBJECT_RE.test(subject)) {
    return { ok: false, reason: 'VAPID_SUBJECT must be a mailto: or https: address' };
  }
  const publicBytes = decodeKey(publicKey);
  if (!publicBytes || publicBytes.length !== 65 || publicBytes[0] !== 0x04) {
    return { ok: false, reason: 'VAPID_PUBLIC_KEY is not an uncompressed P-256 point' };
  }
  let privateBytes = decodeKey(privateKey);
  if (!privateBytes || privateBytes.length === 0 || privateBytes.length > 32) {
    return { ok: false, reason: 'VAPID_PRIVATE_KEY is not a P-256 scalar' };
  }
  /* Node's `ECDH#getPrivateKey()` (and so `web-push generate-vapid-keys`) prints the scalar
     without its leading zero bytes about once in 200 keys; the number is the same, so it is
     padded back to the 32 bytes a JWK needs rather than turning the feature off. */
  if (privateBytes.length < 32) {
    privateBytes = Buffer.concat([Buffer.alloc(32 - privateBytes.length), privateBytes]);
  }
  try {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(privateBytes);
    if (!ecdh.getPublicKey().equals(publicBytes)) {
      return { ok: false, reason: 'VAPID_PUBLIC_KEY does not match VAPID_PRIVATE_KEY' };
    }
  } catch {
    return { ok: false, reason: 'VAPID_PRIVATE_KEY is not a valid P-256 scalar' };
  }
  return {
    ok: true,
    config: {
      publicKey: toBase64Url(publicBytes),
      privateKey: toBase64Url(privateBytes),
      subject,
    },
  };
}

/** The `Authorization` value for one push: a fresh short-lived JWT per request, as RFC 8292 asks. */
export function vapidAuthorization({
  endpoint,
  config,
  now = Date.now(),
}: {
  endpoint: string;
  config: VapidConfig;
  now?: number;
}): string {
  const audience = new URL(endpoint).origin;
  const header = toBase64Url(
    Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' }), 'utf8'),
  ).toString();
  const claims = toBase64Url(
    Buffer.from(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(now / 1000) + TOKEN_TTL_SECONDS,
        sub: config.subject,
      }),
      'utf8',
    ),
  ).toString();
  const signingInput = `${header}.${claims}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput, 'utf8'), {
    key: signingKey(config),
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${signingInput}.${toBase64Url(signature)}, k=${config.publicKey}`;
}
