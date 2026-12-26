/**
 * The tool payload route: the whole of one tool call behind a letibot tool row, read with the
 * requesting user's own stored key and never the configured server key. head-api is mocked so the
 * test sees the URL and headers the fork sends; the key is stored for real in an in-memory Mongo.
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
const USER_TOKEN = 'lc-user-token-0003';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging';
const CALL = 'call_read_1';

let mockUser;
let mockAppConfig;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = mockAppConfig;
  next();
});

const jwtMiddleware = require('~/server/middleware/requireJwtAuth');
const letibot = require('./letibot');
const { updateUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

const WHOLE = {
  version: 1,
  id: CALL,
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  args: { path: 'notes.txt' },
  args_bytes: 18,
  args_truncated: false,
  output: '412 passed\n',
  output_bytes: 11,
  full: true,
};

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const toolUrl = (query = {}) => {
  const params = new URLSearchParams({ endpoint: ENDPOINT, model: MODEL, call_id: CALL, ...query });
  return `/api/letibot/tool?${params.toString()}`;
};

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
}

/** The handlers one registered route runs, in order. */
function routeHandlers(method, path) {
  return letibot.stack
    .filter((layer) => layer.route?.path === path && layer.route.methods[method])
    .flatMap((layer) => layer.route.stack.map((entry) => entry.handle));
}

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
  mockAppConfig = {
    endpoints: {
      custom: [
        {
          name: ENDPOINT,
          apiKey: SERVER_KEY,
          baseURL: HEAD,
          models: { default: ['letibot'] },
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

describe('GET /api/letibot/tool', () => {
  test('relays the whole call, read with the user key at the session-scoped route', async () => {
    await storeKey();
    headAnswers(200, WHOLE);
    const res = await request(app).get(toolUrl()).expect(200);
    expect(res.body).toEqual(WHOLE);
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/tool/${CALL}`);
    expect(calledInit().method).toBe('GET');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a spilled call keeps full:false and its spill id, so the row can say what is missing', async () => {
    await storeKey();
    const spilled = {
      ...WHOLE,
      id: 'call_read_spilled',
      output: '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n',
      output_bytes: 10900,
      full: false,
      spill: '407e653df54b025f',
    };
    headAnswers(200, spilled);
    const res = await request(app)
      .get(toolUrl({ call_id: 'call_read_spilled' }))
      .expect(200);
    expect(res.body).toEqual(spilled);
    expect(res.body.full).toBe(false);
    expect(res.body.spill).toBe('407e653df54b025f');
  });

  test('relays 404 no_call with head-api sentence', async () => {
    await storeKey();
    const message = 'session `e2e-session@staging` holds no tool call `call_read_elses`';
    headAnswers(404, { error: { code: 'no_call', message } });
    const res = await request(app)
      .get(toolUrl({ call_id: 'call_read_elses' }))
      .expect(404);
    expect(res.body).toEqual({ error: { code: 'no_call', message } });
  });

  test('relays 404 no_session for a model no exposed session answers to', async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'no_session', message: 'no session gone@staging' } });
    const res = await request(app)
      .get(toolUrl({ model: 'gone@staging' }))
      .expect(404);
    expect(res.body.error.code).toBe('no_session');
  });

  test('relays head-api 403 not_owner', async () => {
    await storeKey();
    headAnswers(403, {
      error: { code: 'not_owner', message: 'this call belongs to another user' },
    });
    const res = await request(app).get(toolUrl()).expect(403);
    expect(res.body.error.code).toBe('not_owner');
  });

  test('an unreachable head-api is 502 no_daemon with a sentence, not a crash', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    const res = await request(app).get(toolUrl()).expect(502);
    expect(res.body.error.code).toBe('no_daemon');
    expect(res.body.error.message).toBeTruthy();
  });

  test('refuses a missing call id before head-api is asked', async () => {
    await storeKey();
    const res = await request(app).get(toolUrl({ call_id: '' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('call_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses a missing model before head-api is asked', async () => {
    await storeKey();
    const res = await request(app).get(toolUrl({ model: '' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('model_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(toolUrl());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app).get(toolUrl({ endpoint: 'openai' }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the tool route is guarded', () => {
  test('it sits behind requireJwtAuth', () => {
    expect(routeHandlers('get', '/tool')).toContain(jwtMiddleware);
  });
});
