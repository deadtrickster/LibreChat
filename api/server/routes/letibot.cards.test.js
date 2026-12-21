/**
 * The card dock's server routes: a session's open cards, answering one by `req_id`, the per-user
 * open-card summary and the live event stream. head-api is mocked so the test sees the exact URL,
 * headers and body the fork sends; the user key is stored for real in an in-memory Mongo.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);
const { letibotEvents, LETIBOT_CARD_OPENED } = require('@librechat/api');

const USER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging';
const CONVO = '1a2b3c4d-0000-4000-8000-000000000001';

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
const { updateUserKey, deleteUserKey } = require('~/models');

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

const CARD = {
  req_id: 'req-1',
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database?',
  choices: [
    { index: 0, label: 'postgres' },
    { index: 1, label: 'sqlite' },
  ],
  free_reply: true,
  created_ms: 1734567890000,
};

const cardsUrl = (query = '') =>
  `/api/letibot/cards?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}${query}`;
const answer = (body) =>
  request(app)
    .post('/api/letibot/cards/answer')
    .send({ endpoint: ENDPOINT, model: MODEL, ...body });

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
  const { User, Conversation } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
  await Conversation.create({
    conversationId: CONVO,
    user: USER,
    endpoint: ENDPOINT,
    model: MODEL,
    title: 'artifacts',
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

describe('GET /api/letibot/cards', () => {
  test('lists the session cards with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, { cards: [CARD] });
    const res = await request(app).get(cardsUrl()).expect(200);
    expect(res.body).toEqual({ cards: [CARD] });
    expect(calledUrl()).toBe(`${HEAD}/cards?model=${encodeURIComponent(MODEL)}`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(cardsUrl()).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app).get(`/api/letibot/cards?endpoint=openai&model=${MODEL}`);
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a head-api failure reads 502 with its message', async () => {
    await storeKey();
    headAnswers(500, { error: { message: 'boom' } });
    const res = await request(app).get(cardsUrl()).expect(502);
    expect(res.body.error).toBe('boom');
  });
});

describe('POST /api/letibot/cards/answer', () => {
  test('answers one card by req_id with the chosen index', async () => {
    await storeKey();
    headAnswers(200, { answered: true });
    const res = await answer({ req_id: 'req-1', choice: 1 }).expect(200);
    expect(res.body).toEqual({ answered: true });
    expect(calledUrl()).toBe(`${HEAD}/cards/answer`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body)).toEqual({ model: MODEL, req_id: 'req-1', choice: 1 });
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('a free reply goes as text, and both or neither is refused', async () => {
    await storeKey();
    headAnswers(200, { answered: true });
    await answer({ req_id: 'req-2', text: 'use sqlite' }).expect(200);
    expect(JSON.parse(calledInit().body)).toEqual({
      model: MODEL,
      req_id: 'req-2',
      text: 'use sqlite',
    });
    fetchMock.mockClear();
    await answer({ req_id: 'req-2', choice: 0, text: 'both' }).expect(400);
    await answer({ req_id: 'req-2' }).expect(400);
    await answer({ choice: 0 }).expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("head-api's 409 stale passes through as 409", async () => {
    await storeKey();
    headAnswers(409, { error: 'stale' });
    const res = await answer({ req_id: 'req-1', choice: 0 }).expect(409);
    expect(res.body).toEqual({ error: 'stale' });
  });

  test('missing key is no_user_key, not a server-key request', async () => {
    const res = await answer({ req_id: 'req-1', choice: 0 }).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/cards/open', () => {
  test('counts open cards per letibot conversation of this user only', async () => {
    await storeKey();
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: '1a2b3c4d-0000-4000-8000-000000000002',
      user: USER,
      endpoint: ENDPOINT,
      model: 'other-session@staging',
      title: 'notes',
    });
    await Conversation.create({
      conversationId: '1a2b3c4d-0000-4000-8000-000000000003',
      user: USER,
      endpoint: 'Mock',
      model: 'mock-chat',
      title: 'not letibot',
    });
    fetchMock.mockImplementation((url) => {
      const cards = String(url).includes(encodeURIComponent('other-session@staging'))
        ? []
        : [CARD, { ...CARD, req_id: 'req-2' }];
      return Promise.resolve({ status: 200, json: () => Promise.resolve({ cards }) });
    });
    const res = await request(app).get('/api/letibot/cards/open').expect(200);
    expect(res.body.total).toBe(2);
    expect(res.body.conversations).toEqual([
      {
        conversationId: CONVO,
        title: 'artifacts',
        model: MODEL,
        count: 2,
        req_ids: ['req-1', 'req-2'],
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('an unreachable model counts as no cards instead of failing the whole summary', async () => {
    await storeKey();
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const res = await request(app).get('/api/letibot/cards/open').expect(200);
    expect(res.body).toEqual({ total: 0, conversations: [] });
  });
});

describe('card events', () => {
  test('a notify card carrying req_id is announced for that user and streamed to them', async () => {
    const seen = [];
    const listener = (event) => seen.push(event);
    letibotEvents.on(LETIBOT_CARD_OPENED, listener);
    process.env.LETIBOT_NOTIFY_TOKEN = 'notify-secret';
    process.env.LETIBOT_NOTIFY_ENDPOINT = ENDPOINT;
    process.env.LETIBOT_NOTIFY_USERS = `alex:${USER}`;
    const { Message } = mongoose.models;
    try {
      const res = await request(app)
        .post('/api/letibot/notify')
        .set('Authorization', 'Bearer notify-secret')
        .send({
          type: 'card',
          label: 'alex',
          session_id: 's-0123456789abcdef',
          model_id: MODEL,
          req_id: 'req-9',
          markdown: '**The session asks a question**\nwhich database?\n1. postgres\n2. sqlite\n',
        });
      expect(res.status).toBe(200);
      expect(seen).toContainEqual({
        userId: USER,
        conversationId: CONVO,
        title: 'artifacts',
        reqId: 'req-9',
      });
      const stored = await Message.findOne({ conversationId: CONVO }).lean();
      expect(stored.metadata.letibotReqId).toBe('req-9');
    } finally {
      letibotEvents.off(LETIBOT_CARD_OPENED, listener);
      delete process.env.LETIBOT_NOTIFY_TOKEN;
      delete process.env.LETIBOT_NOTIFY_ENDPOINT;
      delete process.env.LETIBOT_NOTIFY_USERS;
    }
  });
});

afterAll(async () => {
  await deleteUserKey({ userId: USER, name: ENDPOINT }).catch(() => undefined);
});
