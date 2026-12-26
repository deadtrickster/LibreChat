/**
 * The "waiting on me" routes: the list with its pinned digest, the kept read marks,
 * the signal prefs and a digest sent on demand. head-api is mocked; the user key and the watch rows
 * are stored for real in an in-memory Mongo.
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

let mockUser;
let mockAppConfig;
const mockNotify = jest.fn();

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = mockAppConfig;
  next();
});

jest.mock('~/server/services/Config', () => ({
  getAppConfig: () => Promise.resolve(mockAppConfig),
}));

jest.mock('~/server/services/Push', () => ({
  ...jest.requireActual('~/server/services/Push'),
  notifyUser: (...args) => mockNotify(...args),
}));

const letibot = require('./letibot');
const signals = require('~/server/services/Letibot/signals');
const { updateUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

/** head-api by route: each path answers its own body; anything else is a 404. */
function headRoutes(routes) {
  fetchMock.mockImplementation((url, init) => {
    const path = String(url).slice(HEAD.length).split('?')[0];
    const key = `${init?.method ?? 'GET'} ${path}`;
    const answer = routes[key];
    if (answer == null) {
      return Promise.resolve({ status: 404, json: () => Promise.resolve({ error: 'no route' }) });
    }
    const [status, body] = typeof answer === 'function' ? answer(init) : answer;
    return Promise.resolve({ status, json: () => Promise.resolve(body) });
  });
}

const BLOCKER = {
  kind: 'blocker',
  id: 'blocker:host:9',
  since_ms: 1000,
  title: 'a@box is blocked',
  body: 'which port?',
  answer: 'room',
  seq: 9,
  room: 'host',
  author: 'a@box',
};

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
  mockNotify.mockReset();
  mockNotify.mockResolvedValue({ sent: 1, removed: 0, failed: 0 });
  global.fetch = fetchMock;
  mockUser = { id: USER, username: 'alex_q', name: 'Alex', role: 'ADMIN' };
  mockAppConfig = {
    endpoints: {
      custom: [{ name: ENDPOINT, apiKey: 'server', baseURL: HEAD, models: { default: ['x'] } }],
    },
  };
  const { User } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify({ apiKey: USER_TOKEN }),
    expiresAt: '',
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

test('the list comes back with no digest yet, and reading it puts the head under the watcher', async () => {
  headRoutes({
    'GET /attention': [200, { items: [BLOCKER], errors: [], box: 'box', as_of_ms: 5 }],
  });
  const res = await request(app).get(`/api/letibot/attention?endpoint=${ENDPOINT}`);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({
    items: [{ id: 'blocker:host:9', seq: 9 }],
    box: 'box',
    digest: null,
  });
  expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  expect(JSON.stringify(res.body)).not.toContain(USER_TOKEN);
  const watched = await signals.watchModel().find({ user: USER }).lean();
  expect(watched.map((w) => w.endpoint)).toEqual([ENDPOINT]);
});

test('an older head and a key that is not the owner keep their codes', async () => {
  headRoutes({});
  const old = await request(app).get(`/api/letibot/attention?endpoint=${ENDPOINT}`);
  expect(old.status).toBe(404);
  expect(old.body.error.code).toBe('no_attention');
  headRoutes({ 'GET /attention': [403, { error: { code: 'not_owner', message: 'owner only' } }] });
  const viewer = await request(app).get(`/api/letibot/attention?endpoint=${ENDPOINT}`);
  expect(viewer.status).toBe(403);
  expect(viewer.body.error.code).toBe('not_owner');
});

test('the read marks pass through to the head, both ways', async () => {
  headRoutes({
    'GET /rooms/read': [200, { marks: { host: 4 } }],
    'POST /rooms/read': (init) => [200, { marks: { host: 4, ...JSON.parse(init.body).marks } }],
  });
  const read = await request(app).get(`/api/letibot/rooms/read?endpoint=${ENDPOINT}`);
  expect(read.body).toEqual({ marks: { host: 4 } });
  const acked = await request(app)
    .post('/api/letibot/rooms/read')
    .send({ endpoint: ENDPOINT, marks: { 'dm:a@b': 7 } });
  expect(acked.body).toEqual({ marks: { host: 4, 'dm:a@b': 7 } });
});

test('prefs are whole and per endpoint; a broken value keeps the one before', async () => {
  const first = await request(app).get(`/api/letibot/signals/prefs?endpoint=${ENDPOINT}`);
  expect(first.body.kinds.card).toBe('realtime');
  const saved = await request(app)
    .post('/api/letibot/signals/prefs')
    .send({
      endpoint: ENDPOINT,
      prefs: { kinds: { done: 'off' }, digest: { at: '06:45' }, tz: 'Europe/Berlin' },
    });
  expect(saved.body).toMatchObject({
    kinds: { done: 'off', card: 'realtime' },
    digest: { on: true, at: '06:45' },
    tz: 'Europe/Berlin',
  });
  const again = await request(app)
    .post('/api/letibot/signals/prefs')
    .send({ endpoint: ENDPOINT, prefs: { digest: { at: 'soon' } } });
  expect(again.body.digest.at).toBe('06:45');
});

test('a digest sent now is pushed, pinned on the list, and unpinned on dismiss', async () => {
  headRoutes({
    'GET /attention': [200, { items: [BLOCKER], errors: [], box: 'box', as_of_ms: 5 }],
    'GET /sessions': [200, { sessions: [] }],
    'GET /rooms': [200, { rooms: [] }],
    'GET /rooms/dm/messages': [200, { messages: [], last_seq: 0 }],
  });
  const sent = await request(app).post('/api/letibot/digest/now').send({ endpoint: ENDPOINT });
  expect(sent.status).toBe(200);
  expect(sent.body.digest.title).toBe('Morning digest: 1 waiting');
  expect(sent.body.digest.text).toContain('which port?');
  expect(mockNotify).toHaveBeenCalledWith(
    USER,
    expect.objectContaining({ kind: 'digest', url: '/c/new?panel=letibot-attention' }),
  );

  const listed = await request(app).get(`/api/letibot/attention?endpoint=${ENDPOINT}`);
  expect(listed.body.digest.id).toBe(sent.body.digest.id);
  const dismissed = await request(app)
    .post('/api/letibot/digest/dismiss')
    .send({ endpoint: ENDPOINT, id: sent.body.digest.id });
  expect(dismissed.status).toBe(200);
  const after = await request(app).get(`/api/letibot/attention?endpoint=${ENDPOINT}`);
  expect(after.body.digest).toBeNull();
});
