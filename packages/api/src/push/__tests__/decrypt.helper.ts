import crypto from 'node:crypto';

/**
 * A test-side reader for RFC 8291 `aes128gcm` push bodies, written from the spec rather than
 * from the module it checks: a subscription key pair generated here stands in for the browser,
 * so a body this module produces has to open under the browser's private key.
 */

export interface ClientKeys {
  /** Uncompressed P-256 point, base64url: what the browser hands the server as `p256dh`. */
  p256dh: string;
  /** 16-byte shared auth secret, base64url. */
  auth: string;
  privateKey: Buffer;
  publicKey: Buffer;
  authSecret: Buffer;
}

export function clientKeys(): ClientKeys {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const publicKey = ecdh.getPublicKey();
  const privateKey = ecdh.getPrivateKey();
  const authSecret = crypto.randomBytes(16);
  return {
    p256dh: toBase64Url(publicKey),
    auth: toBase64Url(authSecret),
    privateKey,
    publicKey,
    authSecret,
  };
}

export function toBase64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** Decrypts one aes128gcm body (single record, as a push payload is) for the given client. */
export function decryptPushBody(body: Buffer, keys: ClientKeys): string {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idLength = body[20];
  const senderPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  if (rs !== 4096) {
    throw new Error(`unexpected record size ${rs}`);
  }
  if (senderPublic.length !== 65 || senderPublic[0] !== 0x04) {
    throw new Error('sender key is not an uncompressed P-256 point');
  }

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(keys.privateKey);
  const secret = ecdh.computeSecret(senderPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), keys.publicKey, senderPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', secret, keys.authSecret, keyInfo, 32));
  const contentInfo = Buffer.from('Content-Encoding: aes128gcm\0');
  const nonceInfo = Buffer.from('Content-Encoding: nonce\0');
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, contentInfo, 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, nonceInfo, 12));

  const tag = ciphertext.subarray(ciphertext.length - 16);
  const data = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([decipher.update(data), decipher.final()]);
  const delimiter = padded.lastIndexOf(0x02);
  if (delimiter < 0) {
    throw new Error('no last-record delimiter in the decrypted record');
  }
  return padded.subarray(0, delimiter).toString('utf8');
}
