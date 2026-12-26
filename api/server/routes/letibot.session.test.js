/**
 * The session routes: stopping a letibot session's running turn and reading its status. head-api
 * is mocked so the test sees the exact URL and headers the fork sends; the user key and the
 * conversation are stored for real in an in-memory Mongo.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

const USER = new mongoose.Types.ObjectId().toString();
const OTHER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging';
const CONVO = '1a2b3c4d-0000-4000-8000-000000000009';
const OTHER_CONVO = '1a2b3c4d-0000-4000-8000-000000000008';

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

const letibot = require('./letibot');
const { updateUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];
const sessionUrl = (verb) => `${HEAD}/sessions/${encodeURIComponent(MODEL)}/${verb}`;

const STALL = {
  version: 1,
  level: 'warn',
  kind: 'stall',
  text: 'The provider has not answered for 90 s.',
  since_ms: 1734567890000,
  model: MODEL,
};

/** head-api's own status row: the measurement is the `ctx` pair, and the route passes it through. */
const STATUS = {
  model: MODEL,
  llm: 'mock-llm',
  state: 'running',
  mode: 'default',
  turn_id: 'turn-e2e-1',
  notice: STALL,
  ctx: { resident: 12000, window: 200000, cached_pct: 42 },
  priority: { set: 'auto', effective: null },
  progress: null,
};

const interrupt = (body) => request(app).post('/api/letibot/interrupt').send(body);
const visibility = (body) => request(app).post('/api/letibot/visibility').send(body);
const status = (query = '') =>
  request(app).get(
    `/api/letibot/status?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}${query}`,
  );

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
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
    role: 'USER',
  };
  mockAppConfig = {
    endpoints: {
      custom: [
        { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
      ],
    },
  };
  const { User, Conversation } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
  await User.create({ _id: OTHER, name: 'Sam', username: 'sam_r', email: 'sam@example.com' });
  await Conversation.create({
    conversationId: CONVO,
    user: USER,
    endpoint: ENDPOINT,
    model: MODEL,
    title: 'stall',
  });
  await Conversation.create({
    conversationId: OTHER_CONVO,
    user: OTHER,
    endpoint: ENDPOINT,
    model: MODEL,
    title: 'someone else',
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

describe('POST /api/letibot/interrupt', () => {
  test('forwards the stop to the session with the user key, never the configured one', async () => {
    await storeKey();
    headAnswers(202, { interrupting: true, turn_id: 'turn-1' });
    const res = await interrupt({ endpoint: ENDPOINT, model: MODEL }).expect(200);
    expect(res.body).toEqual({ interrupting: true, turn_id: 'turn-1' });
    expect(calledUrl()).toBe(sessionUrl('interrupt'));
    expect(calledInit().method).toBe('POST');
    expect(calledInit().body).toBeUndefined();
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a turn that already ended answers interrupting false', async () => {
    await storeKey();
    headAnswers(200, { interrupting: false });
    const res = await interrupt({ endpoint: ENDPOINT, model: MODEL }).expect(200);
    expect(res.body).toEqual({ interrupting: false, turn_id: null });
  });

  test("head-api's unknown session is 404 with its message, for the client to toast", async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'unknown_model', message: 'no such session' } });
    const res = await interrupt({ endpoint: ENDPOINT, model: 'gone@staging' }).expect(404);
    expect(res.body).toEqual({ error: 'no such session' });
  });

  test('an unreachable head-api reads 502', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('connect ECONNREFUSED')));
    const res = await interrupt({ endpoint: ENDPOINT, model: MODEL }).expect(502);
    expect(res.body).toEqual({ error: 'letibot head-api is unreachable' });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await interrupt({ endpoint: ENDPOINT, model: MODEL }).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a stop that names the conversation reads its session from it', async () => {
    await storeKey();
    headAnswers(202, { interrupting: true, turn_id: 'turn-2' });
    const res = await interrupt({ conversationId: CONVO }).expect(200);
    expect(res.body).toEqual({ interrupting: true, turn_id: 'turn-2' });
    expect(calledUrl()).toBe(sessionUrl('interrupt'));
  });

  test("someone else's conversation is not found, and neither is a missing model", async () => {
    await storeKey();
    const foreign = await interrupt({ conversationId: OTHER_CONVO }).expect(404);
    expect(foreign.body).toEqual({ error: 'unknown_conversation' });
    const empty = await interrupt({ endpoint: ENDPOINT }).expect(400);
    expect(empty.body).toEqual({ error: 'model is required' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/status', () => {
  test('reads the session status with the user key, notice included', async () => {
    await storeKey();
    headAnswers(200, STATUS);
    const res = await status().expect(200);
    expect(res.body).toEqual(STATUS);
    expect(calledUrl()).toBe(sessionUrl('status'));
    expect(calledInit().method).toBe('GET');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a head-api older than the priority row reads as auto with nothing to claim', async () => {
    await storeKey();
    const older = { ...STATUS };
    delete older.priority;
    headAnswers(200, older);
    const res = await status().expect(200);
    expect(res.body.priority).toEqual({ set: 'auto', effective: null });
  });

  test("head-api's unknown session is 404 with its message", async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'unknown_model', message: 'no such session' } });
    const res = await status().expect(404);
    expect(res.body).toEqual({ error: 'no such session' });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await status().expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/letibot/visibility', () => {
  test('forwards a report that the chat is in sight, with the user key', async () => {
    await storeKey();
    headAnswers(200, { visible: true });
    const res = await visibility({ endpoint: ENDPOINT, model: MODEL, visible: true }).expect(200);
    expect(res.body).toEqual({ visible: true });
    expect(calledUrl()).toBe(sessionUrl('visibility'));
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body)).toEqual({ visible: true });
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a report that the person left is forwarded the same way', async () => {
    await storeKey();
    headAnswers(200, { visible: false });
    const res = await visibility({ endpoint: ENDPOINT, model: MODEL, visible: false }).expect(200);
    expect(res.body).toEqual({ visible: false });
    expect(JSON.parse(calledInit().body)).toEqual({ visible: false });
  });

  test('a body without a visible word is refused before head-api is asked', async () => {
    await storeKey();
    const res = await visibility({ endpoint: ENDPOINT, model: MODEL }).expect(400);
    expect(res.body).toEqual({ error: { code: 'no_visible', message: 'visible is required' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a visible word that is not a boolean is refused too', async () => {
    await storeKey();
    const res = await visibility({ endpoint: ENDPOINT, model: MODEL, visible: 'true' }).expect(400);
    expect(res.body.error.code).toBe('no_visible');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("head-api's unknown session is 404 with its message", async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'unknown_model', message: 'no such session' } });
    const res = await visibility({
      endpoint: ENDPOINT,
      model: 'gone@staging',
      visible: true,
    }).expect(404);
    expect(res.body).toEqual({ error: 'no such session' });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await visibility({ endpoint: ENDPOINT, model: MODEL, visible: true }).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
