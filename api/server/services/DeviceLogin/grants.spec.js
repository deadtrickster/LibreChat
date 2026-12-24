/**
 * The device grant's state machine on a fake clock: pending, slow_down, approved once, denied,
 * expired, and codes that are spent or never existed.
 */
const {
  createGrantStore,
  normalizeUserCode,
  formatUserCode,
  USER_CODE_ALPHABET,
} = require('./grants');

function setup(options = {}) {
  let t = 1_000_000;
  const clock = {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
  const store = createGrantStore({
    now: clock.now,
    ttlSeconds: 600,
    intervalSeconds: 5,
    ...options,
  });
  return { store, clock };
}

const APPROVER = { approverId: 'admin-1', approverName: 'Alex', accountId: 'tv-1' };

describe('device grant codes', () => {
  it('issues an 8-letter grouped user code from the unambiguous alphabet', () => {
    const { store } = setup();
    for (let i = 0; i < 50; i++) {
      const { userCode, deviceCode, expiresIn, interval } = store.create();
      expect(userCode).toMatch(/^[A-Z]{4}-[A-Z]{4}$/);
      for (const c of userCode.replace('-', '')) {
        expect(USER_CODE_ALPHABET).toContain(c);
      }
      expect(deviceCode.length).toBeGreaterThanOrEqual(43);
      expect(expiresIn).toBe(600);
      expect(interval).toBe(5);
    }
    expect(USER_CODE_ALPHABET).not.toMatch(/[AEIOU01]/);
  });

  it('reads a typed code in any case, with or without the dash or spaces', () => {
    expect(normalizeUserCode('bcdf-ghjk')).toBe('BCDFGHJK');
    expect(normalizeUserCode(' BCDF GHJK ')).toBe('BCDFGHJK');
    expect(normalizeUserCode('BCDFGHJK')).toBe('BCDFGHJK');
    expect(normalizeUserCode('BCDF-GHJ')).toBeNull();
    expect(normalizeUserCode('ABCD-EFGH')).toBeNull();
    expect(normalizeUserCode(undefined)).toBeNull();
    expect(formatUserCode('BCDFGHJK')).toBe('BCDF-GHJK');
  });

  it('lets a caller shorten the lifetime but never lengthen it', () => {
    const { store } = setup();
    expect(store.create({ expiresIn: 30 }).expiresIn).toBe(30);
    expect(store.create({ expiresIn: 1 }).expiresIn).toBe(10);
    expect(store.create({ expiresIn: 99_999 }).expiresIn).toBe(600);
    expect(store.create({ expiresIn: 'x' }).expiresIn).toBe(600);
  });

  it('refuses new codes past the pending cap', () => {
    const { store } = setup({ maxPending: 2 });
    expect(store.create()).not.toBeNull();
    expect(store.create()).not.toBeNull();
    expect(store.create()).toBeNull();
  });
});

describe('device grant polling', () => {
  it('answers authorization_pending while nobody has decided', () => {
    const { store, clock } = setup();
    const { deviceCode } = store.create();
    expect(store.poll(deviceCode)).toEqual({ error: 'authorization_pending', interval: 5 });
    clock.advance(5_000);
    expect(store.poll(deviceCode).error).toBe('authorization_pending');
  });

  it('answers slow_down to a poll inside the interval, and widens the interval', () => {
    const { store, clock } = setup();
    const { deviceCode } = store.create();
    store.poll(deviceCode);
    clock.advance(1_000);
    expect(store.poll(deviceCode)).toEqual({ error: 'slow_down', interval: 10 });
    clock.advance(5_000);
    expect(store.poll(deviceCode).error).toBe('slow_down');
    clock.advance(15_000);
    expect(store.poll(deviceCode).error).toBe('authorization_pending');
  });

  it('hands out an approved grant exactly once', () => {
    const { store, clock } = setup();
    const { deviceCode, userCode } = store.create({ name: 'Living room' });
    expect(store.approve(userCode, APPROVER).device.name).toBe('Living room');
    expect(store.poll(deviceCode)).toEqual({
      approved: expect.objectContaining({
        accountId: 'tv-1',
        decidedBy: 'admin-1',
        decidedByName: 'Alex',
        name: 'Living room',
      }),
    });
    clock.advance(10_000);
    expect(store.poll(deviceCode)).toEqual({ error: 'invalid_grant' });
  });

  it('answers access_denied after a deny, and the code cannot be approved later', () => {
    const { store } = setup();
    const { deviceCode, userCode } = store.create();
    expect(store.deny(userCode, { approverId: 'kid-1' }).device).toBeDefined();
    expect(store.approve(userCode, APPROVER)).toEqual({ error: 'already_used' });
    expect(store.poll(deviceCode)).toEqual({ error: 'access_denied' });
  });

  it('answers expired_token after the lifetime, and the code can no longer be approved', () => {
    const { store, clock } = setup();
    const { deviceCode, userCode } = store.create();
    clock.advance(600_001);
    expect(store.lookup(userCode)).toEqual({ error: 'expired' });
    expect(store.approve(userCode, APPROVER)).toEqual({ error: 'expired' });
    expect(store.poll(deviceCode)).toEqual({ error: 'expired_token' });
  });

  it('does not hand out an approval that expired before the device polled', () => {
    const { store, clock } = setup();
    const { deviceCode, userCode } = store.create();
    store.approve(userCode, APPROVER);
    clock.advance(600_001);
    expect(store.poll(deviceCode)).toEqual({ error: 'expired_token' });
  });

  it('a code cannot be decided twice', () => {
    const { store } = setup();
    const { userCode } = store.create();
    store.approve(userCode, APPROVER);
    expect(store.approve(userCode, { ...APPROVER, accountId: 'other' })).toEqual({
      error: 'already_used',
    });
    expect(store.deny(userCode, { approverId: 'x' })).toEqual({ error: 'already_used' });
  });

  it('knows no unknown, empty or user code as a device code', () => {
    const { store } = setup();
    const { userCode } = store.create();
    expect(store.poll('nope')).toEqual({ error: 'invalid_grant' });
    expect(store.poll(userCode)).toEqual({ error: 'invalid_grant' });
    expect(store.poll('')).toEqual({ error: 'invalid_request' });
    expect(store.poll(undefined)).toEqual({ error: 'invalid_request' });
    expect(store.lookup('BCDF-GHJK')).toEqual({ error: 'not_found' });
  });

  it('shows the approver the device and never its device code', () => {
    const { store } = setup();
    const { deviceCode, userCode } = store.create({ name: 'TV', userAgent: 'Chrome on Android' });
    const { device } = store.lookup(userCode.toLowerCase());
    expect(device).toEqual(expect.objectContaining({ name: 'TV', userAgent: 'Chrome on Android' }));
    expect(JSON.stringify(device)).not.toContain(deviceCode);
  });

  it('forgets finished and expired entries after a grace period', () => {
    const { store, clock } = setup();
    const { userCode, deviceCode } = store.create();
    store.create();
    store.approve(userCode, APPROVER);
    store.poll(deviceCode);
    clock.advance(600_000 + 61_000);
    store.create();
    expect(store.size()).toBe(1);
  });
});
