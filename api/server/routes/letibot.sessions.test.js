/**
 * The session switcher's server routes: the owner's session list and waking one stored session.
 * head-api is mocked so the test sees the exact URL, headers and body the fork sends; the user key
 * is stored for real in an in-memory Mongo.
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
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';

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

const STOPPED = {
  id: 's-head-stopped',
  title: 'stopped one',
  model_id: 'stopped-one@box1',
  llm: 'glm',
  workspace: '/work/e2e',
  host: 'box1',
  state: 'stopped',
  live: false,
  remote_control: false,
  last_activity_ms: 1734567890000,
  open_cards: 0,
  held: null,
};

const LIVE = {
  id: 's-head-live',
  title: '',
  model_id: 'live-one@staging',
  llm: 'glm/glm-5.3-flashx-legal',
  workspace: '/work/e2e',
  host: 'local',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: 1734567990000,
  open_cards: 2,
  held: null,
};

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

const sessionsUrl = (query = '') => `/api/letibot/sessions?endpoint=${ENDPOINT}${query}`;
const wake = (id, body = {}) =>
  request(app)
    .post(`/api/letibot/sessions/${id}/wake`)
    .send({ endpoint: ENDPOINT, ...body });

describe('GET /api/letibot/sessions', () => {
  test('lists the sessions with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, { sessions: [LIVE, STOPPED] });
    const res = await request(app).get(sessionsUrl()).expect(200);
    expect(res.body).toEqual({ sessions: [LIVE, STOPPED] });
    expect(calledUrl()).toBe(`${HEAD}/sessions`);
    expect(calledInit().method).toBe('GET');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('asks for the archived ones only when the query says so', async () => {
    await storeKey();
    headAnswers(200, { sessions: [] });
    await request(app).get(sessionsUrl('&archived=1')).expect(200);
    expect(calledUrl()).toBe(`${HEAD}/sessions?archived=1`);
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(sessionsUrl()).expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app).get('/api/letibot/sessions?endpoint=openai');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('bad_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("head-api's 403 not_owner passes through with its code and message", async () => {
    await storeKey();
    headAnswers(403, {
      error: {
        code: 'not_owner',
        message:
          'this token is not marked owner: only an owner line may list, start or wake sessions',
      },
    });
    const res = await request(app).get(sessionsUrl()).expect(403);
    expect(res.body).toEqual({
      error: {
        code: 'not_owner',
        message:
          'this token is not marked owner: only an owner line may list, start or wake sessions',
      },
    });
  });

  test('a head-api failure reads 502 with its code and message', async () => {
    await storeKey();
    headAnswers(500, { error: { code: 'boom', message: 'the store is unreadable' } });
    const res = await request(app).get(sessionsUrl()).expect(502);
    expect(res.body).toEqual({
      error: { code: 'boom', message: 'the store is unreadable' },
    });
  });

  test('an unreachable head-api reads 502 unreachable', async () => {
    await storeKey();
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const res = await request(app).get(sessionsUrl()).expect(502);
    expect(res.body.error.code).toBe('unreachable');
  });

  test('a held row keeps its holder, and a malformed or absent hold reads null', async () => {
    await storeKey();
    const hold = {
      box: 'box2',
      head: '/home/alex/projects/app',
      pid: 4242,
      since_ms: 1766412345678,
    };
    headAnswers(200, {
      sessions: [
        { ...STOPPED, held: hold },
        { ...STOPPED, id: 's-no-box', held: { pid: 1 } },
        { ...STOPPED, id: 's-old-head', held: undefined },
        { ...STOPPED, id: 's-headless', held: { box: 'box3', head: null, pid: 7, since_ms: 1 } },
      ],
    });
    const res = await request(app).get(sessionsUrl()).expect(200);
    expect(res.body.sessions.map((row) => row.held)).toEqual([
      hold,
      null,
      null,
      { box: 'box3', head: null, pid: 7, since_ms: 1 },
    ]);
  });

  test('a row with an unknown state reads stopped and never live', async () => {
    await storeKey();
    headAnswers(200, {
      sessions: [{ id: 's-odd', state: 'elsewhere', live: 'yes', host: '' }],
    });
    const res = await request(app).get(sessionsUrl()).expect(200);
    expect(res.body.sessions[0]).toMatchObject({
      id: 's-odd',
      state: 'stopped',
      live: false,
      host: 'local',
      open_cards: 0,
    });
  });
});

describe('POST /api/letibot/sessions/:id/wake', () => {
  test('wakes a session with the user key and answers the row head-api made live', async () => {
    await storeKey();
    const woken = { ...STOPPED, state: 'idle', live: true };
    headAnswers(200, woken);
    const res = await wake('s-head-stopped').expect(200);
    expect(res.body).toEqual({ session: woken });
    expect(calledUrl()).toBe(`${HEAD}/sessions/s-head-stopped/wake`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body)).toEqual({});
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('passes the model when the caller names one', async () => {
    await storeKey();
    headAnswers(200, { ...STOPPED, state: 'idle', live: true });
    await wake('s-head-stopped', { model: 'stopped-one@box1' }).expect(200);
    expect(JSON.parse(calledInit().body)).toEqual({ model: 'stopped-one@box1' });
  });

  test("head-api's 404 not_in_store and 409 held_elsewhere pass through by code", async () => {
    await storeKey();
    headAnswers(404, {
      error: { code: 'not_in_store', message: 'no session with that id is stored here' },
    });
    const gone = await wake('s-gone').expect(404);
    expect(gone.body).toEqual({
      error: { code: 'not_in_store', message: 'no session with that id is stored here' },
    });
    fetchMock.mockReset();
    headAnswers(409, {
      error: { code: 'held_elsewhere', message: 'another machine holds this session' },
    });
    const held = await wake('s-held').expect(409);
    expect(held.body).toEqual({
      error: { code: 'held_elsewhere', message: 'another machine holds this session' },
    });
  });

  test("head-api's 403 not_owner passes through on wake too", async () => {
    await storeKey();
    headAnswers(403, { error: { code: 'not_owner', message: 'not an owner key' } });
    const res = await wake('s-head-stopped').expect(403);
    expect(res.body.error.code).toBe('not_owner');
  });

  test('a wake without a session row reads 502 head_error', async () => {
    await storeKey();
    headAnswers(200, {});
    const res = await wake('s-head-stopped').expect(502);
    expect(res.body.error.code).toBe('head_error');
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await wake('s-head-stopped').expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/sessions/:id/conversation', () => {
  const convoOf = (id, endpoint = ENDPOINT) =>
    request(app).get(
      `/api/letibot/sessions/${id}/conversation?endpoint=${endpoint}&model=${encodeURIComponent('live-one@staging')}`,
    );

  test("answers the user's newest chat with the session, found by its model", async () => {
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: 'c-old',
      user: USER,
      title: 'older',
      endpoint: ENDPOINT,
      model: 'live-one@staging',
      updatedAt: new Date(1000),
    });
    await Conversation.create({
      conversationId: 'c-new',
      user: USER,
      title: 'newer',
      endpoint: ENDPOINT,
      model: 'live-one@staging',
    });
    const res = await convoOf('s-head-live').expect(200);
    expect(res.body.conversation.conversationId).toBe('c-new');
    expect(res.body.conversation.user).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('finds a chat stamped with the session id after the session was renamed', async () => {
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: 'c-stamped',
      user: USER,
      title: 'renamed',
      endpoint: ENDPOINT,
      model: 'old-name@staging',
      letibotSessionId: 's-head-live',
    });
    const res = await convoOf('s-head-live').expect(200);
    expect(res.body.conversation.conversationId).toBe('c-stamped');
  });

  test("answers null for a session with no chat, and never another user's", async () => {
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: 'c-theirs',
      user: new mongoose.Types.ObjectId().toString(),
      title: 'theirs',
      endpoint: ENDPOINT,
      model: 'live-one@staging',
    });
    const res = await convoOf('s-head-live').expect(200);
    expect(res.body).toEqual({ conversation: null });
  });

  test('refuses a request without an endpoint', async () => {
    const res = await request(app).get('/api/letibot/sessions/s-head-live/conversation');
    expect(res.status).toBe(400);
  });
});
