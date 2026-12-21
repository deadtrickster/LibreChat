import { decodeKey, encryptPushPayload, MAX_PUSH_PAYLOAD_BYTES } from './encrypt';
import { clientKeys, decryptPushBody } from './__tests__/decrypt.helper';

describe('encryptPushPayload', () => {
  it('writes a body the browser opens with its own private key', () => {
    const keys = clientKeys();
    const payload = JSON.stringify({ title: 'New message', body: 'hi @Sam', url: '/c/1' });

    const body = encryptPushPayload(payload, { p256dh: keys.p256dh, auth: keys.auth });

    expect(decryptPushBody(body, keys)).toBe(payload);
  });

  it('carries an aes128gcm header: 16-byte salt, record size 4096, 65-byte sender key', () => {
    const keys = clientKeys();
    const body = encryptPushPayload('{"title":"x"}', { p256dh: keys.p256dh, auth: keys.auth });

    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body[20]).toBe(65);
    expect(body[21]).toBe(0x04);
    /* one record of ciphertext plus its 16-byte tag follows the 86-byte header */
    expect(body.length).toBeGreaterThan(86 + 16);
  });

  it('uses a fresh salt and ephemeral key for every message', () => {
    const keys = clientKeys();
    const a = encryptPushPayload('{"n":1}', { p256dh: keys.p256dh, auth: keys.auth });
    const b = encryptPushPayload('{"n":1}', { p256dh: keys.p256dh, auth: keys.auth });

    expect(a.subarray(0, 16).equals(b.subarray(0, 16))).toBe(false);
    expect(a.subarray(21, 86).equals(b.subarray(21, 86))).toBe(false);
  });

  it('refuses a payload larger than one record holds', () => {
    const keys = clientKeys();
    const huge = 'x'.repeat(MAX_PUSH_PAYLOAD_BYTES + 1);

    expect(() => encryptPushPayload(huge, { p256dh: keys.p256dh, auth: keys.auth })).toThrow();
  });

  it('refuses keys that are not a P-256 point and a 16-byte secret', () => {
    const keys = clientKeys();

    expect(() =>
      encryptPushPayload('x', { p256dh: Buffer.alloc(65).toString('base64url'), auth: keys.auth }),
    ).toThrow();
    expect(() =>
      encryptPushPayload('x', { p256dh: keys.p256dh, auth: Buffer.alloc(8).toString('base64url') }),
    ).toThrow();
    expect(() => encryptPushPayload('x', { p256dh: 'not-base64!', auth: keys.auth })).toThrow();
  });
});

describe('decodeKey', () => {
  it('reads base64url and plain base64 alike', () => {
    const raw = Buffer.from([1, 2, 3, 4, 250, 251, 252]);

    expect(decodeKey(raw.toString('base64url'))?.equals(raw)).toBe(true);
    expect(decodeKey(raw.toString('base64'))?.equals(raw)).toBe(true);
    expect(decodeKey('%%%')).toBeNull();
  });
});
