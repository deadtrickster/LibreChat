/**
 * A letibot chat's selection is the session's: the route forwards to head-api with the person's
 * own key and maps containers by fence digest, keeps it here as text only when head-api cannot,
 * and the notify push from another head reaches the person's open tabs (S13).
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
const MODEL = 'e2e-session@staging';
const CONVO = '1a2b3c4d-0000-4000-8000-000000000031';
const PLAIN = '1a2b3c4d-0000-4000-8000-000000000032';
const NOTIFY = 'notify-secret-0001';
const MERMAID = 'graph TD\n  A[Start] --> B{ok?}';
const SHA = require('node:crypto').createHash('sha256').update(MERMAID).digest('hex');
const SELECTION_URL = `${HEAD}/sessions/${encodeURIComponent(MODEL)}/selection`;

let mockAppConfig;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = { id, _id: id };
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = mockAppConfig;
  next();
});

jest.mock('~/server/services/Collab', () => ({
  ...jest.requireActual('~/server/services/Collab'),
  enabled: jest.fn(() => true),
  listMembers: jest.fn(async () => []),
}));

const Collab = require('~/server/services/Collab');
const { updateUserKey } = require('~/models');
const selection = require('./selection');
const letibot = require('./letibot');

const app = express();
app.use(express.json());
app.use('/api/selection', selection);
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

/** head-api answers each call in turn. */
function headAnswers(...answers) {
  fetchMock.mockImplementation(() => {
    const next = answers.shift();
    if (!next) {
      return Promise.reject(new Error('unreachable'));
    }
    return Promise.resolve({ status: next.status, json: () => Promise.resolve(next.body) });
  });
}

const node = (container, path = 'node/A') => ({
  ref: { type: 'mermaid', container, version: 1, path },
  kind: 'node',
  label: path,
});

const as = (convo = CONVO) => ({
  get: () => request(app).get(`/api/selection/${convo}`).set('x-test-user', USER),
  put: (body) => request(app).put(`/api/selection/${convo}`).set('x-test-user', USER).send(body),
  del: () => request(app).delete(`/api/selection/${convo}`).set('x-test-user', USER),
});

let mongo;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  global.fetch = realFetch;
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  fetchMock.mockReset();
  global.fetch = fetchMock;
  mockAppConfig = {
    endpoints: {
      custom: [{ name: ENDPOINT, apiKey: 'user_provided', baseURL: HEAD, models: { default: [] } }],
    },
  };
  const { Conversation, Message } = mongoose.models;
  await Conversation.create({
    conversationId: CONVO,
    user: USER,
    endpoint: ENDPOINT,
    model: MODEL,
  });
  await Conversation.create({ conversationId: PLAIN, user: USER, endpoint: 'openAI', model: 'x' });
  await Message.create({
    messageId: 'lc-a1',
    conversationId: CONVO,
    user: USER,
    isCreatedByUser: false,
    text: `Here:\n\n\`\`\`mermaid\n${MERMAID}\n\`\`\`\n`,
  });
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify({ apiKey: USER_TOKEN }),
    expiresAt: '',
  });
});

test('a letibot chat reads the session selection with the user key, mapped to its messages', async () => {
  headAnswers({
    status: 200,
    body: {
      v: 1,
      rev: 4,
      attached: true,
      entries: [
        node({ message: 'it-7', part: 0, block: 0, fence: SHA }),
        node({ message: 'it-tool', part: 0, block: 0 }, 'cell/1'),
      ],
    },
  });
  const res = await as().get();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    v: 1,
    rev: 4,
    entries: [node({ message: 'lc-a1', part: 0, block: 0 })],
  });
  expect(fetchMock.mock.calls[0][0]).toBe(SELECTION_URL);
  expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
});

test('a write goes to head-api by fence digest, keeps the hidden entries and is announced', async () => {
  const tool = node({ message: 'it-tool', part: 0, block: 0 }, 'cell/1');
  headAnswers(
    { status: 200, body: { v: 1, rev: 4, entries: [tool] } },
    {
      status: 200,
      body: {
        v: 1,
        rev: 5,
        entries: [tool, node({ message: 'it-7', part: 0, block: 0, fence: SHA }, 'node/B')],
      },
    },
  );
  const heard = [];
  const off = Collab.subscribe(CONVO, (event) => heard.push(event));
  let res;
  try {
    res = await as().put({ entries: [node({ message: 'lc-a1', part: 0, block: 0 }, 'node/B')] });
  } finally {
    off();
  }
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    v: 1,
    rev: 5,
    entries: [node({ message: 'lc-a1', part: 0, block: 0 }, 'node/B')],
  });
  const put = fetchMock.mock.calls[1][1];
  expect(put.method).toBe('PUT');
  expect(JSON.parse(put.body)).toEqual({ rev: 4, entries: [tool, node({ fence: SHA }, 'node/B')] });
  expect(heard.map((e) => [e.type, e.userId, e.rev])).toEqual([['selection', USER, 5]]);
  expect(await mongoose.connection.db.collection('selections').countDocuments()).toBe(0);
});

test('a malformed write is refused before it reaches the session', async () => {
  const res = await as().put({
    entries: [{ ...node({ message: 'lc-a1', part: 0 }), kind: 'blob' }],
  });
  expect(res.status).toBe(400);
  expect(fetchMock).not.toHaveBeenCalled();
});

test('head-api refusing a fence is passed through with the digest', async () => {
  headAnswers(
    { status: 200, body: { v: 1, rev: 1, entries: [] } },
    { status: 422, body: { error: 'unknown_fence', fence: SHA } },
  );
  const res = await as().put({ entries: [node({ message: 'lc-a1', part: 0, block: 0 })] });
  expect(res.status).toBe(422);
  expect(res.body).toEqual({ error: 'unknown_fence', fence: SHA });
});

test.each([
  ['an old head-api', { status: 404, body: { error: { message: 'unknown route' } } }],
  ['an old daemon', { status: 501, body: { error: 'selection_unsupported' } }],
  ['no head-api', null],
])('with %s the selection is kept here and marked text only', async (_name, answer) => {
  if (answer) {
    headAnswers(answer, answer);
  } else {
    headAnswers();
  }
  const put = await as().put({ entries: [node({ message: 'lc-a1', part: 0, block: 0 })] });
  expect(put.status).toBe(200);
  expect(put.body).toMatchObject({ v: 1, rev: 1, textOnly: true });
  expect(put.body.entries).toHaveLength(1);
  const read = await as().get();
  expect(read.body).toMatchObject({ rev: 1, textOnly: true });
});

test('a conversation that is not a letibot chat never reaches head-api', async () => {
  const res = await as(PLAIN).put({ entries: [node({ message: 'm', part: 0, block: 0 })] });
  expect(res.status).toBe(200);
  expect(res.body.textOnly).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

describe('notify from another head', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.LETIBOT_NOTIFY_TOKEN = NOTIFY;
    process.env.LETIBOT_NOTIFY_USERS = `alex:${USER}`;
  });
  afterEach(() => {
    process.env = { ...env };
  });

  const notify = (body, token = NOTIFY) =>
    request(app).post('/api/letibot/notify').set('authorization', `Bearer ${token}`).send(body);

  test('a selection change reaches the chat as a selection event for its person', async () => {
    const heard = [];
    const off = Collab.subscribe(CONVO, (event) => heard.push(event));
    let res;
    try {
      res = await notify({
        type: 'selection',
        label: 'alex',
        session_id: 's-0001',
        model_id: MODEL,
        rev: 9,
        by: 'tui',
      });
    } finally {
      off();
    }
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, conversationId: CONVO });
    expect(heard.map((e) => [e.type, e.userId, e.rev])).toEqual([['selection', USER, 9]]);
  });

  test('a session with no chat is acknowledged and creates none', async () => {
    const res = await notify({
      type: 'selection',
      label: 'alex',
      session_id: 's-0002',
      model_id: 'other@box',
      rev: 1,
    });
    expect(res.body).toEqual({ ok: true });
    expect(await mongoose.models.Conversation.countDocuments({ model: 'other@box' })).toBe(0);
  });

  test('a selection notice without its session is refused', async () => {
    expect((await notify({ type: 'selection', label: 'alex' })).status).toBe(400);
    expect((await notify({ type: 'selection' }, 'wrong')).status).toBe(401);
  });
});
