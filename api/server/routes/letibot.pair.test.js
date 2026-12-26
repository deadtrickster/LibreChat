/**
 * Device-code pairing: a LibreChat account links itself to a letibot `head-api` for a custom
 * endpoint marked `letibotPairing: true`. head-api is the frozen contract; here `fetch` is mocked
 * so the test sees the exact bodies the server sends and never a real socket.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

const USER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const DEVICE_SECRET = 'device-secret-opaque-0001';
const TOKEN = 'lc-token-not-a-real-key-0001';

let mockUser;
let mockAppConfig;
let mockWriteFormat;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = {
    ...mockAppConfig,
    credentials: { writeFormat: mockWriteFormat },
  };
  next();
});

const letibot = require('./letibot');
const { getUserKey, getUserKeyExpiry, updateUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

/** What head-api answers: `{status, body}`. */
function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const start = (body = { endpoint: ENDPOINT }) =>
  request(app).post('/api/letibot/pair/start').send(body);
const poll = (pairId) => request(app).post('/api/letibot/pair/poll').send({ pairId });
const cancel = (pairId) => request(app).post('/api/letibot/pair/cancel').send({ pairId });

/** A started pairing, with head-api answering `code`/`device_secret` as the contract says. */
async function started() {
  headAnswers(200, {
    code: 'K7Q-4FX',
    device_secret: DEVICE_SECRET,
    expires_in: 300,
    interval: 2,
  });
  const res = await start().expect(200);
  return res.body;
}

const calledUrl = (call) => fetchMock.mock.calls[call][0];
const calledBody = (call) => JSON.parse(fetchMock.mock.calls[call][1].body);

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  fetchMock.mockReset();
  global.fetch = fetchMock;
  mockUser = {
    id: USER,
    username: 'alex_q',
    name: 'Alex',
    email: 'alex@example.com',
    role: 'ADMIN',
  };
  mockWriteFormat = undefined;
  mockAppConfig = {
    endpoints: {
      custom: [
        {
          name: ENDPOINT,
          apiKey: 'user_provided',
          baseURL: `${HEAD}`,
          models: { default: ['letibot'] },
          letibotPairing: true,
        },
      ],
    },
  };
  const { User } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
});

afterEach(() => {
  global.fetch = realFetch;
});

describe('/api/letibot/pair/start', () => {
  test('refuses an endpoint that is not configured, not marked for pairing, or has no http base', async () => {
    const unknown = await start({ endpoint: 'nope' }).expect(400);
    expect(unknown.body.error).toMatch(/no custom endpoint/);

    mockAppConfig.endpoints.custom = [
      { name: 'plain', apiKey: 'user_provided', baseURL: HEAD, models: { default: ['m'] } },
    ];
    const unmarked = await start({ endpoint: 'plain' }).expect(400);
    expect(unmarked.body.error).toMatch(/letibotPairing/);

    mockAppConfig.endpoints.custom = [
      {
        name: 'unresolved',
        apiKey: 'user_provided',
        baseURL: 'user_provided',
        models: { default: ['m'] },
        letibotPairing: true,
      },
    ];
    const noBase = await start({ endpoint: 'unresolved' }).expect(400);
    expect(noBase.body.error).toMatch(/baseURL/);

    await start({}).expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('asks head-api for a code, keeps the device secret, and returns the code only', async () => {
    headAnswers(200, {
      code: 'K7Q-4FX',
      device_secret: DEVICE_SECRET,
      expires_in: 300,
      interval: 2,
    });

    const res = await start().expect(200);

    expect(calledUrl(0)).toBe(`${HEAD}/pair/start`);
    expect(calledBody(0)).toEqual({ client: 'librechat', account_hint: 'alex_q' });
    expect(res.body).toMatchObject({
      code: 'K7Q-4FX',
      expires_in: 300,
      interval: 2,
    });
    expect(typeof res.body.pairId).toBe('string');
    expect(res.body.pairId.length).toBeGreaterThanOrEqual(32);
    expect(new Date(res.body.expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(JSON.stringify(res.body)).not.toContain(DEVICE_SECRET);
  });

  test('strips trailing slashes from the resolved baseURL', async () => {
    mockAppConfig.endpoints.custom[0].baseURL = `${HEAD}///`;
    await started();
    expect(calledUrl(0)).toBe(`${HEAD}/pair/start`);
  });

  test('sanitizes the account hint to the characters head-api accepts', async () => {
    mockUser = { role: 'ADMIN', id: USER, username: 'al/ex 😀@home', name: 'Alex' };
    await started();
    expect(calledBody(0).account_hint).toBe('alex@home');
  });

  test('relays a head-api refusal with its own message', async () => {
    headAnswers(429, { error: { message: 'too many pairings, try again later' } });
    const busy = await start().expect(429);
    expect(busy.body.error).toBe('too many pairings, try again later');

    headAnswers(400, { error: { message: 'account_hint is too long' } });
    const bad = await start().expect(400);
    expect(bad.body.error).toBe('account_hint is too long');

    headAnswers(500, { error: { message: 'head exploded' } });
    const broken = await start().expect(502);
    expect(broken.body.error).toBe('head exploded');
  });

  test('answers 502 when head-api cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const res = await start().expect(502);
    expect(res.body.error).toMatch(/refused the pairing request/);
  });
});

describe('/api/letibot/pair/poll', () => {
  test('pending is forwarded with the interval to poll at', async () => {
    const { pairId } = await started();
    headAnswers(200, { state: 'pending', interval: 3 });

    const res = await poll(pairId).expect(200);

    expect(calledUrl(1)).toBe(`${HEAD}/pair/poll`);
    expect(calledBody(1)).toEqual({ device_secret: DEVICE_SECRET });
    expect(res.body).toEqual({ state: 'pending', interval: 3 });
  });

  test('approved stores the token as this user key and never returns it', async () => {
    const { pairId } = await started();
    headAnswers(200, { state: 'approved', token: TOKEN, label: 'librechat:alex' });

    const res = await poll(pairId).expect(200);

    expect(res.body).toEqual({ state: 'approved', label: 'librechat:alex' });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect(JSON.stringify(res.body)).not.toContain(DEVICE_SECRET);

    const stored = JSON.parse(await getUserKey({ userId: USER, name: ENDPOINT }));
    expect(stored).toEqual({ apiKey: TOKEN, baseURL: HEAD });
  });

  test('stores the key in the configured credentials write format', async () => {
    mockWriteFormat = 'legacy';
    const { pairId } = await started();
    headAnswers(200, { state: 'approved', token: TOKEN, label: 'librechat:alex' });

    await poll(pairId).expect(200);

    const Key = mongoose.models.Key;
    const row = await Key.findOne({ userId: USER, name: ENDPOINT }).lean();
    expect(row.value.startsWith('v3:')).toBe(false);
    expect(JSON.parse(await getUserKey({ userId: USER, name: ENDPOINT })).apiKey).toBe(TOKEN);
  });

  test('the paired key never expires, so the TTL index cannot delete it', async () => {
    const { pairId } = await started();
    headAnswers(200, { state: 'approved', token: TOKEN, label: 'librechat:alex' });
    await poll(pairId).expect(200);

    const Key = mongoose.models.Key;
    const row = await Key.findOne({ userId: USER, name: ENDPOINT }).lean();
    expect(row.expiresAt).toBeUndefined();
    expect(await getUserKeyExpiry({ userId: USER, name: ENDPOINT })).toEqual({
      expiresAt: 'never',
    });
  });

  test('re-pairing a key that had an expiry clears it', async () => {
    await updateUserKey({
      userId: USER,
      name: ENDPOINT,
      value: JSON.stringify({ apiKey: 'old-token', baseURL: HEAD }),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000),
    });
    expect((await getUserKeyExpiry({ userId: USER, name: ENDPOINT })).expiresAt).toBeInstanceOf(
      Date,
    );

    const { pairId } = await started();
    headAnswers(200, { state: 'approved', token: TOKEN, label: 'librechat:alex' });
    await poll(pairId).expect(200);

    expect((await getUserKeyExpiry({ userId: USER, name: ENDPOINT })).expiresAt).toBe('never');
    expect(JSON.parse(await getUserKey({ userId: USER, name: ENDPOINT })).apiKey).toBe(TOKEN);
  });

  test('the approved token is stored once: a second poll of the same pairId is 404', async () => {
    const { pairId } = await started();
    headAnswers(200, { state: 'approved', token: TOKEN, label: 'librechat:alex' });
    await poll(pairId).expect(200);

    headAnswers(200, { state: 'approved', token: 'second-token', label: 'librechat:alex' });
    const again = await poll(pairId).expect(404);
    expect(again.body.error).toMatch(/unknown pairing/);
    expect(JSON.parse(await getUserKey({ userId: USER, name: ENDPOINT })).apiKey).toBe(TOKEN);
  });

  test('denied and expired forward their state and drop the pairing', async () => {
    const denied = await started();
    headAnswers(200, { state: 'denied', reason: 'the operator said no' });
    const deniedRes = await poll(denied.pairId).expect(200);
    expect(deniedRes.body).toEqual({ state: 'denied', reason: 'the operator said no' });
    expect(await mongoose.models.Key.countDocuments({ userId: USER })).toBe(0);
    await poll(denied.pairId).expect(404);

    const expired = await started();
    headAnswers(200, { state: 'expired' });
    expect((await poll(expired.pairId).expect(200)).body).toEqual({ state: 'expired' });
    expect(await mongoose.models.Key.countDocuments({ userId: USER })).toBe(0);
  });

  test('a code past its own expiry reads expired without asking head-api', async () => {
    headAnswers(200, {
      code: 'OLD-000',
      device_secret: DEVICE_SECRET,
      expires_in: 1,
      interval: 2,
    });
    const { body } = await start().expect(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 2000);
    try {
      const res = await poll(body.pairId).expect(200);
      expect(res.body).toEqual({ state: 'expired' });
    } finally {
      clock.mockRestore();
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await poll(body.pairId).expect(404);
  });

  test('a pairId of another user, or none at all, is 404', async () => {
    const { pairId } = await started();
    mockUser = { role: 'ADMIN', id: new mongoose.Types.ObjectId().toString(), username: 'mallory' };
    const other = await poll(pairId).expect(404);
    expect(other.body.error).toMatch(/unknown pairing/);
    await poll(undefined).expect(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('head-api 404 or a bodiless answer ends the pairing with an error', async () => {
    const first = await started();
    headAnswers(404, { error: { message: 'unknown device secret' } });
    const gone = await poll(first.pairId).expect(502);
    expect(gone.body.error).toBe('unknown device secret');
    await poll(first.pairId).expect(404);

    const second = await started();
    headAnswers(200, { state: 'weird' });
    const odd = await poll(second.pairId).expect(502);
    expect(odd.body.error).toMatch(/weird/);

    const third = await started();
    headAnswers(200, { state: 'approved' });
    const empty = await poll(third.pairId).expect(502);
    expect(empty.body.error).toMatch(/without a token/);
    expect(await mongoose.models.Key.countDocuments({ userId: USER })).toBe(0);
  });
});

describe('/api/letibot/pair/cancel', () => {
  test('cancels at head-api and drops the pairing', async () => {
    const { pairId } = await started();
    headAnswers(200, { state: 'denied' });

    const res = await cancel(pairId).expect(200);

    expect(calledUrl(1)).toBe(`${HEAD}/pair/cancel`);
    expect(calledBody(1)).toEqual({ device_secret: DEVICE_SECRET });
    expect(res.body).toEqual({ state: 'denied' });
    expect(JSON.stringify(res.body)).not.toContain(DEVICE_SECRET);
    await poll(pairId).expect(404);
    expect(await mongoose.models.Key.countDocuments({ userId: USER })).toBe(0);
  });

  test('an unknown pairId is 404 and head-api keeps answering the rest', async () => {
    await cancel('no-such-pair').expect(404);
    expect(fetchMock).not.toHaveBeenCalled();

    const { pairId } = await started();
    headAnswers(500, { error: { message: 'head exploded' } });
    const res = await cancel(pairId).expect(502);
    expect(res.body.error).toBe('head exploded');
    await poll(pairId).expect(404);
  });
});
