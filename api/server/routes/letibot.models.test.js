/**
 * The session routes: the LLMs a letibot session can run, switching one, switching its mode, and
 * the one-line status the bar above the composer reads. head-api is mocked so the test sees the
 * exact URL, headers and body the fork sends; the user key is stored for real in memory Mongo.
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
const USER_TOKEN = 'lc-user-token-0002';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'artifacts@box1';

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

const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`);
const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];
const bodyOf = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
}

const modelsUrl = `/api/letibot/models?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}`;
const statusUrl = `/api/letibot/status?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}`;
const postModel = (body) =>
  request(app)
    .post('/api/letibot/model')
    .send({ endpoint: ENDPOINT, model: MODEL, ...body });
const postMode = (body) =>
  request(app)
    .post('/api/letibot/mode')
    .send({ endpoint: ENDPOINT, model: MODEL, ...body });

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

const MODELS = {
  current: 'deepseek-v4.1-flash',
  models: [
    { id: 'deepseek-v4.1-flash', label: 'deepseek-v4.1-flash', window: 262144, hosting: 'self' },
    { id: 'glm-5.4', label: 'glm-5.4', window: 200000, hosting: 'self' },
    { id: 'kimi-k2', label: 'kimi-k2', window: 128000, hosting: 'cloud' },
  ],
};

describe('GET /api/letibot/models', () => {
  test('reads the session models with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, MODELS);
    const res = await request(app).get(modelsUrl).expect(200);
    expect(res.body).toEqual(MODELS);
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/models`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a model with no label, window or hosting still reads as a self-hosted row', async () => {
    await storeKey();
    headAnswers(200, { current: '', models: [{ id: 'plain' }, { id: '', label: 'no id' }] });
    const res = await request(app).get(modelsUrl).expect(200);
    expect(res.body).toEqual({
      current: '',
      models: [{ id: 'plain', label: 'plain', window: null, hosting: 'self' }],
    });
  });

  test('a model list that is not a list reads as empty', async () => {
    await storeKey();
    headAnswers(200, { current: 'x' });
    const res = await request(app).get(modelsUrl).expect(200);
    expect(res.body).toEqual({ current: 'x', models: [] });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(modelsUrl).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app).get(`/api/letibot/models?endpoint=openai&model=${MODEL}`);
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/letibot/model', () => {
  test('switches the session LLM with the when the caller gave', async () => {
    await storeKey();
    headAnswers(200, { current: 'glm-5.4', applies: 'now' });
    const res = await postModel({ llm: 'glm-5.4', when: 'now' }).expect(200);
    expect(res.body).toEqual({ current: 'glm-5.4', applies: 'now' });
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/model`);
    // head-api reads the target as `llm`; `model` is the session, as in the path.
    expect(bodyOf()).toEqual({ model: MODEL, llm: 'glm-5.4', when: 'now' });
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('a switch with no when is deferred to the turn end', async () => {
    await storeKey();
    headAnswers(200, { current: 'glm-5.4', applies: 'turn_end' });
    await postModel({ llm: 'glm-5.4' }).expect(200);
    expect(bodyOf()).toEqual({ model: MODEL, llm: 'glm-5.4', when: 'turn_end' });
  });

  test('a when that is neither now nor turn_end is refused before head-api is asked', async () => {
    await storeKey();
    const res = await postModel({ llm: 'glm-5.4', when: 'asap' }).expect(400);
    expect(res.body.error).toBe('when must be now or turn_end');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an LLM named with no value is refused', async () => {
    await storeKey();
    const res = await postModel({ llm: '  ' }).expect(400);
    expect(res.body.error).toBe('llm is required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("head-api's unknown_model passes through as 400", async () => {
    await storeKey();
    headAnswers(400, {
      error: {
        code: 'unknown_model',
        message: '`nope` is not a provider this box knows; there are 13',
      },
    });
    const res = await postModel({ llm: 'nope', when: 'now' }).expect(400);
    /* The sentence is the daemon's, which is what a person can act on. */
    expect(res.body).toEqual({
      error: '`nope` is not a provider this box knows; there are 13',
      code: 'unknown_model',
    });
  });

  test('a window too small for the conversation keeps its code and both counts', async () => {
    await storeKey();
    headAnswers(409, {
      error: {
        code: 'window_too_small',
        resident: 526000,
        window: 262144,
        message: 'the session holds more than that door takes',
      },
    });
    const res = await postModel({ llm: 'glm-5.4', when: 'now' }).expect(409);
    expect(res.body).toEqual({
      error: 'the session holds more than that door takes',
      code: 'window_too_small',
      resident: 526000,
      window: 262144,
    });
  });

  test('a head-api crash reads 502 with its message', async () => {
    await storeKey();
    headAnswers(500, { error: { message: 'boom' } });
    const res = await postModel({ llm: 'glm-5.4', when: 'now' }).expect(502);
    expect(res.body.error).toBe('boom');
  });

  test('a head-api that does not answer reads 502', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    const res = await postModel({ llm: 'glm-5.4', when: 'now' }).expect(502);
    expect(res.body.error).toBe('letibot head-api is unreachable');
  });
});

describe('POST /api/letibot/mode', () => {
  test('a mode that needs no consent answers 200 with the mode it set', async () => {
    await storeKey();
    headAnswers(200, { mode: 'writes-allowed' });
    const res = await postMode({ mode: 'writes-allowed' }).expect(200);
    expect(res.body).toEqual({ mode: 'writes-allowed' });
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/mode`);
    expect(bodyOf()).toEqual({ mode: 'writes-allowed' });
  });

  test('a mode that needs consent answers 202 with the card it raised', async () => {
    await storeKey();
    headAnswers(202, { pending_card: 'perm-77' });
    const res = await postMode({ mode: 'allow-all' }).expect(202);
    expect(res.body).toEqual({ pending_card: 'perm-77' });
  });

  test('a mode with no value is refused', async () => {
    await storeKey();
    const res = await postMode({}).expect(400);
    expect(res.body.error).toBe('mode is required');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/modes', () => {
  const modesUrl = `/api/letibot/modes?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}`;
  const MODES = {
    modes: [
      { mode: 'default', about: 'nothing goes through unasked' },
      { mode: 'writes-allowed', about: 'writes into the project go through' },
      { mode: 'allow-all', about: 'nothing asks, the always-ask list included' },
    ],
    current: 'default',
  };

  test('reads the permission points and where the session stands', async () => {
    await storeKey();
    headAnswers(200, MODES);
    const res = await request(app).get(modesUrl).expect(200);
    expect(res.body).toEqual({ current: 'default', modes: MODES.modes });
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/modes`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a row with no name is dropped and a missing `about` reads as nothing', async () => {
    await storeKey();
    headAnswers(200, { modes: [{ mode: 'default' }, { about: 'no name' }], current: '' });
    const res = await request(app).get(modesUrl).expect(200);
    expect(res.body).toEqual({ current: '', modes: [{ mode: 'default', about: '' }] });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(modesUrl).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/status', () => {
  const STATUS = {
    state: 'running',
    llm: 'deepseek-v4.1-flash',
    mode: 'writes-allowed',
    ctx: { resident: 41234, window: 262144, cached_pct: 92 },
    turn_id: 't-1',
    notice: { text: 'waiting on a card' },
  };
  const PARSED = {
    model: '',
    llm: 'deepseek-v4.1-flash',
    state: 'running',
    mode: 'writes-allowed',
    notice: { text: 'waiting on a card' },
    ctx: { resident: 41234, window: 262144, cached_pct: 92 },
    turn_id: 't-1',
    priority: { set: 'auto', effective: null },
    progress: null,
  };

  test('reads the session status with the requesting user key', async () => {
    await storeKey();
    headAnswers(200, { ...STATUS, model: MODEL });
    const res = await request(app).get(statusUrl).expect(200);
    expect(res.body).toEqual({ ...PARSED, model: MODEL });
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/status`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('a status with no notice and no measurement reads as idle and unmeasured', async () => {
    await storeKey();
    headAnswers(200, { model: MODEL, llm: 'glm-5.4' });
    const res = await request(app).get(statusUrl).expect(200);
    expect(res.body).toEqual({
      model: MODEL,
      llm: 'glm-5.4',
      state: 'idle',
      mode: '',
      notice: null,
      ctx: { resident: 0, window: 0, cached_pct: 0 },
      turn_id: null,
      priority: { set: 'auto', effective: null },
      progress: null,
    });
  });

  test('a stored session with no daemon behind it reads as stopped', async () => {
    await storeKey();
    headAnswers(200, { ...STATUS, state: 'stopped', ctx: { resident: 0, window: 0 } });
    const res = await request(app).get(statusUrl).expect(200);
    expect(res.body.state).toBe('stopped');
  });

  test('an older head-api that answers the flat pair still fills the measurement', async () => {
    await storeKey();
    headAnswers(200, {
      model: MODEL,
      llm: 'glm-5.4',
      state: 'idle',
      context_tokens: 41234,
      context_window: 262144,
    });
    const res = await request(app).get(statusUrl).expect(200);
    expect(res.body.ctx).toEqual({ resident: 41234, window: 262144, cached_pct: 0 });
  });

  test('a state head-api does not name reads as idle', async () => {
    await storeKey();
    headAnswers(200, { ...STATUS, state: 'thinking' });
    const res = await request(app).get(statusUrl).expect(200);
    expect(res.body.state).toBe('idle');
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(statusUrl).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a head-api failure reads 502', async () => {
    await storeKey();
    headAnswers(503, { error: { message: 'head is restarting' } });
    const res = await request(app).get(statusUrl).expect(502);
    expect(res.body.error).toBe('head is restarting');
  });
});

describe('every session route', () => {
  test('a session named with no value is refused', async () => {
    await storeKey();
    const urls = [
      `/api/letibot/models?endpoint=${ENDPOINT}`,
      `/api/letibot/modes?endpoint=${ENDPOINT}`,
      `/api/letibot/status?endpoint=${ENDPOINT}`,
    ];
    for (const url of urls) {
      const res = await request(app).get(url);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('model is required');
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(calls()).toEqual([]);
  });

  test('a POST with no session is refused', async () => {
    await storeKey();
    for (const url of ['/api/letibot/model', '/api/letibot/mode']) {
      const res = await request(app)
        .post(url)
        .send({ endpoint: ENDPOINT, llm: 'glm-5.4', when: 'now', mode: 'default' });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('model is required');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
