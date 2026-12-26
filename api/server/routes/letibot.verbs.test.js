/**
 * The verb routes: what a letibot chat may run on its session, and one line of it run. A typed
 * message is never a verb, so these routes are the only way a chat acts on the session. head-api
 * is mocked so the test sees the URL, headers and body the fork sends; the user key is stored for
 * real in an in-memory Mongo, and the configured server key must never reach the head.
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
const MODEL = 'e2e-session@staging';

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

const VERBS = [
  {
    verb: 'compact',
    args: '',
    about: 'one summary turn over the history replaces it',
  },
  { verb: 'rename', args: 'TITLE', about: "the session's title" },
  { verb: 'effort', args: '[off|low|medium|high|max]', about: "this session's reasoning effort" },
];

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const verbsUrl = (endpoint = ENDPOINT, model = MODEL) =>
  `/api/letibot/verbs?endpoint=${endpoint}&model=${encodeURIComponent(model)}`;
const runVerb = (line, body = {}) =>
  request(app)
    .post('/api/letibot/verb')
    .send({ endpoint: ENDPOINT, model: MODEL, line, ...body });

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];
const sentBody = (call = 0) => JSON.parse(calledInit(call).body);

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

describe('GET /api/letibot/verbs', () => {
  test('lists the verbs with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, { verbs: VERBS });
    const res = await request(app).get(verbsUrl()).expect(200);
    expect(res.body).toEqual({ verbs: VERBS });
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/verbs`);
    expect(calledInit().method).toBe('GET');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('keeps head-api order, the head-side verbs first', async () => {
    await storeKey();
    headAnswers(200, { verbs: VERBS });
    const res = await request(app).get(verbsUrl()).expect(200);
    expect(res.body.verbs.map((verb) => verb.verb)).toEqual(['compact', 'rename', 'effort']);
  });

  test('a verb with no args keeps its empty args and its about line', async () => {
    await storeKey();
    headAnswers(200, { verbs: [VERBS[0]] });
    const res = await request(app).get(verbsUrl()).expect(200);
    expect(res.body.verbs[0]).toEqual({ verb: 'compact', args: '', about: expect.any(String) });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(verbsUrl()).expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app).get(verbsUrl('openai'));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses a missing model before head-api is asked', async () => {
    await storeKey();
    const res = await request(app).get(verbsUrl(ENDPOINT, ''));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('model_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('relays head-api 403 as a refusal the client can name', async () => {
    await storeKey();
    headAnswers(403, {
      error: { code: 'not_owner', message: 'this key is not marked owner' },
    });
    const res = await request(app).get(verbsUrl()).expect(403);
    expect(res.body).toEqual({
      error: { code: 'not_owner', message: 'this key is not marked owner' },
    });
  });

  test('an unreachable head-api is a 502 with a sentence, not a crash', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    const res = await request(app).get(verbsUrl()).expect(502);
    expect(res.body.error.code).toBe('head_unreachable');
    expect(res.body.error.message).toBeTruthy();
  });
});

describe('POST /api/letibot/verb', () => {
  test('runs the picked line and relays the reply text', async () => {
    await storeKey();
    headAnswers(200, { verb: 'effort', ok: true, text: 'effort: low' });
    const res = await runVerb('/effort low').expect(200);
    expect(res.body).toEqual({ verb: 'effort', ok: true, text: 'effort: low' });
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/verb`);
    expect(calledInit().method).toBe('POST');
    expect(sentBody()).toEqual({ line: '/effort low' });
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a daemon refusal keeps ok:false and its own sentence at 200', async () => {
    await storeKey();
    const text = 'the session is mid-turn; try again when the turn ends';
    headAnswers(200, { verb: 'clear', ok: false, text });
    const res = await runVerb('/clear').expect(200);
    expect(res.body).toEqual({ verb: 'clear', ok: false, text });
  });

  test('relays 400 verb_not_allowed with head-api sentence', async () => {
    await storeKey();
    const message = "`/login` is the operator's own command, not one a chat may run";
    headAnswers(400, { error: { code: 'verb_not_allowed', message } });
    const res = await runVerb('/login chat').expect(400);
    expect(res.body).toEqual({ error: { code: 'verb_not_allowed', message } });
  });

  test('relays 400 unknown_verb', async () => {
    await storeKey();
    headAnswers(400, { error: { code: 'unknown_verb', message: 'no verb /frobnicate' } });
    const res = await runVerb('/frobnicate').expect(400);
    expect(res.body.error.code).toBe('unknown_verb');
  });

  test('relays head-api 403 not_owner', async () => {
    await storeKey();
    headAnswers(403, { error: { code: 'not_owner', message: 'pair an owner key' } });
    const res = await runVerb('/compact').expect(403);
    expect(res.body.error.code).toBe('not_owner');
  });

  test('refuses an empty line before head-api is asked', async () => {
    await storeKey();
    const res = await runVerb('   ');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('line_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses a line that carries more than one line of text', async () => {
    await storeKey();
    const res = await runVerb('/compact\n/effort low');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('line_invalid');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an unreachable head-api is a 502', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    const res = await runVerb('/compact').expect(502);
    expect(res.body.error.code).toBe('head_unreachable');
  });
});

describe('the verb routes are guarded', () => {
  test('both sit behind requireJwtAuth', () => {
    expect(routeHandlers('get', '/verbs')).toContain(jwtMiddleware);
    expect(routeHandlers('post', '/verb')).toContain(jwtMiddleware);
  });
});
