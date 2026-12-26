/**
 * The device sign-in routes: a TV asks for a code, a signed-in phone approves or denies it, and
 * the TV's poll gets a normal session for the account the approver was allowed to choose.
 */
const express = require('express');
const request = require('supertest');

const users = {};
jest.mock('~/models', () => ({
  getUserById: jest.fn(async (id) => users[id] ?? null),
  findUsers: jest.fn(async () => Object.values(users).filter((u) => u.role !== 'ADMIN')),
  createUser: jest.fn(async (data) => {
    const u = { _id: 'dev-' + Object.keys(users).length, ...data };
    users[u._id] = u;
    return u;
  }),
  recordAuditEntry: jest.fn(async () => null),
  listRoles: jest.fn(async () => [{ name: 'ADMIN' }, { name: 'ADULT' }, { name: 'USER' }]),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    const id = req.headers['x-test-user'];
    if (!id || !users[id]) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    const u = users[id];
    req.user = { id, _id: id, name: u.name, email: u.email, role: u.role, provider: u.provider };
    next();
  },
}));

jest.mock('~/server/services/AuthService', () => ({
  setAuthTokens: jest.fn(async (userId, res) => {
    res.cookie('refreshToken', `refresh-for-${userId}`);
    return `token-for-${userId}`;
  }),
}));

const db = require('~/models');
const { setAuthTokens } = require('~/server/services/AuthService');
const { createDeviceLoginRouter } = require('./deviceLogin');
const { createGrantStore } = require('~/server/services/DeviceLogin/grants');

const ADMIN = 'admin1';
const KID = 'kid1';
const SAM = 'sam1';
const ADMIN2 = 'admin2';

let clock;
function app() {
  clock = { t: 5_000_000 };
  const store = createGrantStore({ now: () => clock.t });
  const a = express();
  a.set('trust proxy', true);
  a.use('/api/auth/device', createDeviceLoginRouter({ store }));
  return a;
}

const TV_UA =
  'Mozilla/5.0 (Linux; Android 11; TV184A Build/RP1A) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';

async function newCode(a, body = { name: 'Living room' }, ip = '10.0.0.9') {
  const res = await request(a)
    .post('/api/auth/device/code')
    .set('User-Agent', TV_UA)
    .set('X-Forwarded-For', ip)
    .send(body);
  expect(res.status).toBe(200);
  return res.body;
}

const as = (a, who, ip = '10.0.0.2') => ({
  post: (path, body) =>
    request(a)
      .post(`/api/auth/device${path}`)
      .set('x-test-user', who)
      .set('X-Forwarded-For', ip)
      .send(body),
});

const poll = (a, deviceCode, ip = '10.0.0.9') =>
  request(a)
    .post('/api/auth/device/token')
    .set('X-Forwarded-For', ip)
    .send({ device_code: deviceCode });

beforeEach(() => {
  for (const k of Object.keys(users)) {
    delete users[k];
  }
  Object.assign(users, {
    [ADMIN]: { _id: ADMIN, name: 'Alex', email: 'alex@x.test', role: 'ADMIN', provider: 'local' },
    [ADMIN2]: { _id: ADMIN2, name: 'Other', email: 'o@x.test', role: 'ADMIN', provider: 'local' },
    [KID]: { _id: KID, name: 'Kid', email: 'kid@x.test', role: 'USER', provider: 'local' },
    [SAM]: { _id: SAM, name: 'Sam', email: 'sam@x.test', role: 'USER', provider: 'local' },
  });
});

describe('/api/auth/device', () => {
  it('issues a code pair the RFC way, and describes the device from its user agent', async () => {
    const a = app();
    const body = await newCode(a);
    expect(body).toEqual({
      device_code: expect.any(String),
      user_code: expect.stringMatching(/^[A-Z]{4}-[A-Z]{4}$/),
      verification_uri: '/activate',
      verification_uri_complete: `/activate?code=${body.user_code}`,
      expires_in: 600,
      interval: 5,
    });
    const look = await as(a, KID).post('/lookup', { user_code: body.user_code });
    expect(look.status).toBe(200);
    expect(look.body.device.name).toBe('Living room');
    expect(look.body.device.userAgent).toMatch(/Chrome 120 on Android 11/);
    expect(JSON.stringify(look.body)).not.toContain(body.device_code);
  });

  it('a person approves for their own account and the TV gets a session for it, once', async () => {
    const a = app();
    const { device_code, user_code } = await newCode(a);
    expect((await poll(a, device_code)).body).toEqual({
      error: 'authorization_pending',
      interval: 5,
    });

    const look = await as(a, KID).post('/lookup', { user_code });
    expect(look.body.canChoose).toBe(false);
    expect(look.body.accounts).toBeUndefined();
    expect((await as(a, KID).post('/approve', { user_code })).status).toBe(200);

    clock.t += 5_000;
    const got = await poll(a, device_code);
    expect(got.status).toBe(200);
    expect(got.body.token).toBe(`token-for-${KID}`);
    expect(got.body.user.id).toBe(KID);
    expect(got.headers['set-cookie'].join(';')).toContain(`refreshToken=refresh-for-${KID}`);
    expect(setAuthTokens).toHaveBeenCalledTimes(1);
    expect(db.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'device_login.approved',
        target: expect.objectContaining({ id: KID }),
      }),
    );
    expect(db.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'device_login.completed' }),
    );

    clock.t += 5_000;
    expect((await poll(a, device_code)).body).toEqual({ error: 'invalid_grant' });
    expect(setAuthTokens).toHaveBeenCalledTimes(1);
  });

  it('a non-admin cannot sign a device in as anyone else', async () => {
    const a = app();
    const { user_code } = await newCode(a);
    const res = await as(a, SAM).post('/approve', { user_code, account_id: KID });
    expect(res.status).toBe(403);
    expect((await as(a, KID).post('/lookup', { user_code })).status).toBe(200);
  });

  it('an admin chooses a device account or a person, never another admin', async () => {
    const a = app();
    const created = await as(a, ADMIN).post('/accounts', { name: 'Living room TV' });
    expect(created.status).toBe(201);
    expect(created.body.account).toEqual(
      expect.objectContaining({
        name: 'Living room TV',
        kind: 'device',
        role: 'USER',
        email: null,
      }),
    );
    expect(db.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'device', role: 'USER', emailVerified: true }),
      undefined,
      true,
      true,
    );
    expect(db.createUser.mock.calls[0][0].password).toBeUndefined();
    const tvId = created.body.account.id;

    const { device_code, user_code } = await newCode(a);
    const look = await as(a, ADMIN).post('/lookup', { user_code });
    expect(look.body.canChoose).toBe(true);
    expect(look.body.accounts.map((x) => x.kind)).toEqual(['self', 'device', 'person', 'person']);

    expect((await as(a, ADMIN).post('/approve', { user_code, account_id: ADMIN2 })).status).toBe(
      403,
    );
    expect((await as(a, ADMIN).post('/approve', { user_code, account_id: 'nope' })).status).toBe(
      403,
    );
    const ok = await as(a, ADMIN).post('/approve', { user_code, account_id: tvId });
    expect(ok.status).toBe(200);
    expect(ok.body.account.kind).toBe('device');

    const got = await poll(a, device_code);
    expect(got.status).toBe(200);
    expect(got.body.token).toBe(`token-for-${tvId}`);
  });

  it('an admin may sign a device in as a kid', async () => {
    const a = app();
    const { device_code, user_code } = await newCode(a);
    expect((await as(a, ADMIN).post('/approve', { user_code, account_id: KID })).status).toBe(200);
    expect((await poll(a, device_code)).body.token).toBe(`token-for-${KID}`);
  });

  it('an admin may give a device account another non-admin role', async () => {
    const a = app();
    const adult = await as(a, ADMIN).post('/accounts', { name: 'Den TV', role: 'ADULT' });
    expect(adult.status).toBe(201);
    expect(adult.body.account.role).toBe('ADULT');
    expect((await as(a, ADMIN).post('/accounts', { name: 'X', role: 'ADMIN' })).status).toBe(400);
    expect((await as(a, ADMIN).post('/accounts', { name: 'X', role: 'NOPE' })).status).toBe(400);
    const { user_code } = await newCode(a);
    const look = await as(a, ADMIN).post('/lookup', { user_code });
    expect(look.body.roles).toEqual(['ADULT', 'USER']);
    expect(look.body.defaultRole).toBe('USER');
  });

  it('only an admin makes device accounts', async () => {
    const a = app();
    expect((await as(a, SAM).post('/accounts', { name: 'TV' })).status).toBe(403);
    expect((await as(a, ADMIN).post('/accounts', { name: '   ' })).status).toBe(400);
  });

  it('a denied device is told so and gets no session', async () => {
    const a = app();
    const { device_code, user_code } = await newCode(a);
    expect((await as(a, KID).post('/deny', { user_code })).status).toBe(200);
    expect((await poll(a, device_code)).body).toEqual({ error: 'access_denied' });
    expect((await as(a, KID).post('/approve', { user_code })).status).toBe(409);
    expect(setAuthTokens).not.toHaveBeenCalled();
    expect(db.recordAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'device_login.denied', outcome: 'denied' }),
    );
  });

  it('an expired code is refused on both ends', async () => {
    const a = app();
    const { device_code, user_code } = await newCode(a, { expires_in: 30 });
    clock.t += 31_000;
    expect((await as(a, KID).post('/lookup', { user_code })).status).toBe(410);
    expect((await poll(a, device_code)).body).toEqual({ error: 'expired_token' });
  });

  it('a device that polls too fast is told to slow down', async () => {
    const a = app();
    const { device_code } = await newCode(a);
    await poll(a, device_code);
    const res = await poll(a, device_code);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'slow_down', interval: 10 });
  });

  it('wants a signed-in person to look up, approve or deny', async () => {
    const a = app();
    const { user_code } = await newCode(a);
    for (const path of ['/lookup', '/approve', '/deny', '/accounts']) {
      expect((await request(a).post(`/api/auth/device${path}`).send({ user_code })).status).toBe(
        401,
      );
    }
  });

  it('stops a person guessing codes after ten wrong ones', async () => {
    const a = app();
    const { user_code } = await newCode(a);
    for (let i = 0; i < 10; i++) {
      const res = await as(a, SAM, '10.0.0.77').post('/lookup', { user_code: 'BCDF-GHJK' });
      expect(res.status).toBe(404);
    }
    const blocked = await as(a, SAM, '10.0.0.77').post('/lookup', { user_code });
    expect(blocked.status).toBe(429);
  });
});
