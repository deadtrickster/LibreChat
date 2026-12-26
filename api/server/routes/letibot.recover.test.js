/**
 * The recover route: a stored reply that ended on the old deadline error is read back from the
 * session's history and written over, and a turn the history does not have stays as it was.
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
const MODEL = 'e2e-session@staging';
const CONVO = '1a2b3c4d-0000-4000-8000-000000000019';
const PROMPT_AT = Date.parse('2026-12-23T10:00:00Z');
const DEADLINE =
  'The model provider could not complete this request.\n' +
  JSON.stringify({
    type: 'upstream_model_error',
    message:
      "no turn end before the stream's deadline; the session still has the message - this head detached without interrupting it",
  });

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
const recover = (body) => request(app).post('/api/letibot/recover').send(body);

/** head-api: one history page, and the session's status. */
function head({ items, state = 'idle' }) {
  fetchMock.mockImplementation((url) => {
    const body = String(url).includes('/history')
      ? { items, before: null, total: items.length }
      : { state };
    return Promise.resolve({ status: 200, json: () => Promise.resolve(body) });
  });
}

const row = (seq, role, text, turn, ts = PROMPT_AT + seq * 1000) => ({
  seq,
  role,
  text,
  ts,
  turn_id: turn,
});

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
    role: 'ADMIN',
    id: USER,
    username: 'alex_q',
    name: 'Alex',
    email: 'alex@example.com',
  };
  mockAppConfig = {
    endpoints: {
      custom: [{ name: ENDPOINT, apiKey: 'server', baseURL: HEAD, models: { default: ['x'] } }],
    },
  };
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify({ apiKey: USER_TOKEN }),
    expiresAt: '',
  });
  const { Conversation, Message } = mongoose.models;
  await Conversation.create({
    conversationId: CONVO,
    user: USER,
    endpoint: ENDPOINT,
    model: MODEL,
  });
  await Message.create({
    messageId: 'm-user',
    conversationId: CONVO,
    parentMessageId: '00000000-0000-0000-0000-000000000000',
    user: USER,
    isCreatedByUser: true,
    sender: 'User',
    text: 'measure the header',
    createdAt: new Date(PROMPT_AT),
  });
  await Message.create({
    messageId: 'm-reply',
    conversationId: CONVO,
    parentMessageId: 'm-user',
    user: USER,
    isCreatedByUser: false,
    sender: MODEL,
    endpoint: ENDPOINT,
    text: '',
    error: true,
    content: [
      { type: 'text', text: 'Starting.' },
      { type: 'error', error: DEADLINE },
    ],
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

test("the deadline error is replaced with the session's own reply for that turn", async () => {
  head({
    items: [
      row(0, 'user', 'an older prompt', 't#0'),
      row(1, 'assistant', 'an older reply', 't#0'),
      row(2, 'user', 'measure the header', 't#2'),
      row(3, 'assistant', 'Starting.', 't#2'),
      row(4, 'tool', '```letibot-tool\n{}\n```', 't#2'),
      row(5, 'assistant', 'The header is 52px.', 't#2'),
      row(6, 'user', 'thanks', 't#6'),
      row(7, 'assistant', 'welcome', 't#6'),
    ],
  });
  const res = await recover({ conversationId: CONVO, messageId: 'm-reply' }).expect(200);
  const text = expect.stringMatching(/^Starting\.\n+The header is 52px\.$/);
  expect(res.body.state).toBe('found');
  // The reply is read as parts: an unreadable tool fence is neither drawn nor stored as text.
  expect(res.body.message).toMatchObject({
    messageId: 'm-reply',
    text,
    error: false,
  });
  expect(String(fetchMock.mock.calls[0][0])).toBe(
    `${HEAD}/sessions/${encodeURIComponent(MODEL)}/history?limit=200`,
  );
  expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  const stored = await mongoose.models.Message.findOne({ messageId: 'm-reply' }).lean();
  expect(stored.error).toBe(false);
  expect(stored.content).toEqual([expect.objectContaining({ type: 'text', text })]);
});

test('a turn the history does not have is missing, and the stored error stays', async () => {
  head({ items: [row(0, 'user', 'something else', 't#0'), row(1, 'assistant', 'x', 't#0')] });
  const res = await recover({ conversationId: CONVO, messageId: 'm-reply' }).expect(200);
  expect(res.body).toEqual({ state: 'missing' });
  const stored = await mongoose.models.Message.findOne({ messageId: 'm-reply' }).lean();
  expect(stored.error).toBe(true);
});

test('a turn the session is still on is running, and nothing is written', async () => {
  head({
    items: [row(0, 'user', 'measure the header', 't#0'), row(1, 'assistant', 'Starting.', 't#0')],
    state: 'running',
  });
  const res = await recover({ conversationId: CONVO, messageId: 'm-reply' }).expect(200);
  expect(res.body).toEqual({ state: 'running' });
  const stored = await mongoose.models.Message.findOne({ messageId: 'm-reply' }).lean();
  expect(stored.error).toBe(true);
});

test('a reply that is not missing its end is refused, and head-api is not asked', async () => {
  await mongoose.models.Message.updateOne(
    { messageId: 'm-reply' },
    { $set: { error: false, content: [{ type: 'text', text: 'All done.' }] } },
  );
  await recover({ conversationId: CONVO, messageId: 'm-reply' }).expect(409);
  expect(fetchMock).not.toHaveBeenCalled();
});

test("another user's conversation is not found", async () => {
  mockUser = { ...mockUser, id: new mongoose.Types.ObjectId().toString() };
  await recover({ conversationId: CONVO, messageId: 'm-reply' }).expect(404);
  expect(fetchMock).not.toHaveBeenCalled();
});
