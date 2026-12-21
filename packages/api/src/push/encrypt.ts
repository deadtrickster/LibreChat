import crypto from 'node:crypto';

/**
 * Web Push payload encryption (RFC 8291, `aes128gcm` as specified by RFC 8188) with Node's own
 * crypto: one record per message, which is what a notification is. A push service only relays
 * these bytes, so nothing here needs a browser to be checked — see `encrypt.spec.ts`, which opens
 * the body with a key pair generated the way a browser generates one.
 */

/** A subscription's public keys, base64url as the browser hands them over. */
export interface PushKeys {
  p256dh: string;
  auth: string;
}

/** Largest plaintext one 4096-byte record holds: the delimiter and the GCM tag come out of it. */
export const MAX_PUSH_PAYLOAD_BYTES = 3000;

export const RECORD_SIZE = 4096;

const HEADER_BYTES = 16 + 4 + 1;

export function toBase64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Accepts base64url or plain base64 (some clients post the padded form); null when it is neither. */
export function decodeKey(value: unknown): Buffer | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) {
    return null;
  }
  return Buffer.from(trimmed.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** The browser's public key must be an uncompressed P-256 point; `computeSecret` proves it is. */
function parseKeys(keys: PushKeys): { uaPublic: Buffer; authSecret: Buffer } {
  const uaPublic = decodeKey(keys?.p256dh);
  if (!uaPublic || uaPublic.length !== 65 || uaPublic[0] !== 0x04) {
    throw new Error('push subscription p256dh key is not an uncompressed P-256 point');
  }
  const authSecret = decodeKey(keys?.auth);
  if (!authSecret || authSecret.length !== 16) {
    throw new Error('push subscription auth secret must be 16 bytes');
  }
  return { uaPublic, authSecret };
}

/**
 * Encrypts one payload for one subscription. The sender's ephemeral key, the salt and the record
 * size travel in the header; the shared secrets are derived exactly as RFC 8291 §3.3-3.4 says.
 */
export function encryptPushPayload(payload: string | Buffer, keys: PushKeys): Buffer {
  const plaintext = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  if (plaintext.length > MAX_PUSH_PAYLOAD_BYTES) {
    throw new RangeError(
      `push payload is ${plaintext.length} bytes; one record holds ${MAX_PUSH_PAYLOAD_BYTES}`,
    );
  }
  const { uaPublic, authSecret } = parseKeys(keys);

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  let shared: Buffer;
  try {
    shared = ecdh.computeSecret(uaPublic);
  } catch {
    throw new Error('push subscription p256dh key is not a P-256 point');
  }

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12),
  );

  const header = Buffer.alloc(HEADER_BYTES + asPublic.length);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  asPublic.copy(header, 21);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);
  return Buffer.concat([header, ciphertext]);
}
