import crypto from 'node:crypto';
import { readVapid, vapidAuthorization } from './vapid';

/** The shape `npx web-push generate-vapid-keys` prints: base64url private scalar and point. */
function vapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: padScalar(ecdh.getPrivateKey()).toString('base64url'),
  };
}

/** `ECDH#getPrivateKey()` drops leading zero bytes (about once in 200 keys); a JWK needs all 32. */
function padScalar(scalar: Buffer): Buffer {
  return scalar.length === 32 ? scalar : Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
}

const ENV = { VAPID_SUBJECT: 'mailto:ops@example.test' };

describe('readVapid', () => {
  it('is off when the keys are unset', () => {
    const result = readVapid({});

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/VAPID/);
    }
  });

  it('reads a key pair from the environment', () => {
    const keys = vapidKeys();
    const result = readVapid({
      ...ENV,
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
    });

    expect(result).toEqual({
      ok: true,
      config: {
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
        subject: 'mailto:ops@example.test',
      },
    });
  });

  it('refuses a public key that does not match the private one', () => {
    const a = vapidKeys();
    const b = vapidKeys();
    const result = readVapid({
      ...ENV,
      VAPID_PUBLIC_KEY: a.publicKey,
      VAPID_PRIVATE_KEY: b.privateKey,
    });

    expect(result.ok).toBe(false);
  });

  it('accepts a private key printed without its leading zero bytes, padded back to 32', () => {
    /* One scalar in ~200 starts with a zero byte, and Node's ECDH (so web-push too) prints it
       short. Built by hand so the case is always exercised. */
    const scalar = Buffer.concat([Buffer.from([0]), crypto.randomBytes(31)]);
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(scalar);
    const result = readVapid({
      ...ENV,
      VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString('base64url'),
      VAPID_PRIVATE_KEY: scalar.subarray(1).toString('base64url'),
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Buffer.from(result.config.privateKey, 'base64url').equals(scalar)).toBe(true);
    }
  });

  it('refuses a private key longer than a P-256 scalar', () => {
    const keys = vapidKeys();
    const result = readVapid({
      ...ENV,
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: Buffer.concat([
        Buffer.alloc(1),
        Buffer.from(keys.privateKey, 'base64url'),
      ]).toString('base64url'),
    });

    expect(result.ok).toBe(false);
  });

  it('refuses a public key that is not an uncompressed P-256 point', () => {
    const keys = vapidKeys();
    const result = readVapid({
      ...ENV,
      VAPID_PUBLIC_KEY: Buffer.alloc(65).toString('base64url'),
      VAPID_PRIVATE_KEY: keys.privateKey,
    });

    expect(result.ok).toBe(false);
  });

  it('needs a subject to identify the sender to the push service', () => {
    const keys = vapidKeys();
    const result = readVapid({
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
    });

    expect(result.ok).toBe(false);
  });

  it('accepts an https subject as well as mailto:', () => {
    const keys = vapidKeys();
    const result = readVapid({
      VAPID_SUBJECT: 'https://chat.example.test',
      VAPID_PUBLIC_KEY: keys.publicKey,
      VAPID_PRIVATE_KEY: keys.privateKey,
    });

    expect(result.ok).toBe(true);
  });
});

describe('vapidAuthorization', () => {
  it('signs an ES256 JWT for the push service origin', () => {
    const keys = vapidKeys();
    const config = { ...keys, subject: 'mailto:ops@example.test' };
    const now = 1_700_000_000_000;

    const header = vapidAuthorization({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc:def',
      config,
      now,
    });

    const match = /^vapid t=([^,]+), k=(.+)$/.exec(header);
    expect(match).not.toBeNull();
    expect(match?.[2]).toBe(config.publicKey);

    const [head, claims, signature] = String(match?.[1]).split('.');
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({
      typ: 'JWT',
      alg: 'ES256',
    });
    const payload = JSON.parse(Buffer.from(claims, 'base64url').toString());
    expect(payload.aud).toBe('https://fcm.googleapis.com');
    expect(payload.sub).toBe('mailto:ops@example.test');
    expect(payload.exp).toBeGreaterThan(now / 1000);
    expect(payload.exp).toBeLessThanOrEqual(now / 1000 + 24 * 60 * 60);

    /* The signature is a raw r||s JOSE pair over the public key, verifiable with it. */
    const raw = Buffer.from(config.publicKey, 'base64url');
    const key = crypto.createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: raw.subarray(1, 33).toString('base64url'),
        y: raw.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    });
    const signed = Buffer.from(`${head}.${claims}`);
    const isSigned = crypto.verify(
      'sha256',
      signed,
      { key, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    );
    expect(isSigned).toBe(true);
  });
});
