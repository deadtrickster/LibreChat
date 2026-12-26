const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

// The route must never write a message for a card: count the real saves, not a stand-in.
jest.mock('~/models', () => {
  const actual = jest.requireActual('~/models');
  return { ...actual, saveMessage: jest.fn((...args) => actual.saveMessage(...args)) };
});

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);
const { letibotEvents, LETIBOT_CARD_OPENED, LETIBOT_CARD_RESOLVED } = require('@librechat/api');
const { saveMessage } = require('~/models');
const letibot = require('./letibot');

const TOKEN = 'shared-notify-secret-not-a-real-one';
const USER = new mongoose.Types.ObjectId().toString();
const CONVO = '1a2b3c4d-0000-4000-8000-000000000001';

const CARD = `**The session asks a question**
which database should the migration target?
_the schema depends on it_
1. postgres
2. sqlite

Reply with an option number or its label, or reply in your own words (Reply…).
`;

/** A board question relayed onto the session, as head-api pushes it (own cards carry no owner). */
const BOARD_CARD = [
  '```letibot-card',
  JSON.stringify({
    version: 1,
    kind: 'question',
    title: 'Board question from sam@box1',
    body: 'Ship the card dock: pin board questions too?',
    because: 'the seat `sam@box1` asks you on its board; a seat has no head of its own',
    target: '',
    options: [
      { number: 1, label: 'pin them', option_id: null, kind: 'choice', disabled: false },
      { number: 2, label: 'stream them', option_id: null, kind: 'choice', disabled: false },
    ],
    options_note: '',
    reply: true,
    free_text: true,
    settled: false,
    note: '',
    owner: 'board',
    seat: 'sam@box1',
    board_row: 'Ship the card dock',
  }),
  '```',
  '<!-- letibot:fallback:start -->',
  '**Board question from `sam@box1`**\nShip the card dock: pin board questions too?',
  '<!-- letibot:fallback:end -->',
].join('\n');

const cardBody = (over = {}) => ({
  type: 'card',
  label: 'alice',
  session_id: 's-0123456789abcdef',
  model_id: 'My Session@box',
  title: 'My Session',
  decision_id: 'q-s-1',
  markdown: CARD,
  ...over,
});

const boardCardBody = (over = {}) =>
  cardBody({
    decision_id: 'seat-ask:q-s-1',
    req_id: 'seat-ask:q-s-1',
    markdown: BOARD_CARD,
    owner: 'board',
    seat: 'sam@box1',
    board_row: 'Ship the card dock',
    ...over,
  });

const resolvedBody = (over = {}) => ({
  type: 'resolved',
  label: 'alice',
  session_id: 's-0123456789abcdef',
  model_id: 'My Session@box',
  decision_id: 'q-s-1',
  note: 'answered in a terminal head',
  ...over,
});

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const post = (body, token = TOKEN) =>
  request(app).post('/api/letibot/notify').set('Authorization', `Bearer ${token}`).send(body);

/** Every event of one kind the bus carries while `run` awaits. */
async function eventsOf(name, run) {
  const seen = [];
  const listener = (event) => seen.push(event);
  letibotEvents.on(name, listener);
  try {
    await run();
    return seen;
  } finally {
    letibotEvents.off(name, listener);
  }
}

async function workConversation(over = {}) {
  const { Conversation } = mongoose.models;
  await Conversation.create({
    conversationId: CONVO,
    user: USER,
    title: 'Work',
    endpoint: 'letibot',
    model: 'My Session@box',
    ...over,
  });
}

let mongoServer;
let savedEnv;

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
  savedEnv = {
    LETIBOT_NOTIFY_TOKEN: process.env.LETIBOT_NOTIFY_TOKEN,
    LETIBOT_NOTIFY_ENDPOINT: process.env.LETIBOT_NOTIFY_ENDPOINT,
    LETIBOT_NOTIFY_USERS: process.env.LETIBOT_NOTIFY_USERS,
  };
  process.env.LETIBOT_NOTIFY_TOKEN = TOKEN;
  process.env.LETIBOT_NOTIFY_ENDPOINT = 'letibot';
  process.env.LETIBOT_NOTIFY_USERS = `alice:${USER}`;
  const { User } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex', email: 'alex@example.com' });
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe('/api/letibot/notify auth', () => {
  test('401 on a missing or wrong secret, 503 when not configured', async () => {
    const bare = await request(app).post('/api/letibot/notify').send(cardBody());
    expect(bare.status).toBe(401);
    const wrong = await post(cardBody(), 'wrong-secret');
    expect(wrong.status).toBe(401);
    delete process.env.LETIBOT_NOTIFY_TOKEN;
    const unconfigured = await post(cardBody());
    expect(unconfigured.status).toBe(503);
  });

  test('400 on an unknown type and 404 on a label with no user', async () => {
    await post(cardBody({ type: 'nonsense' })).expect(400);
    const res = await post(cardBody({ label: 'nobody' })).expect(404);
    expect(res.body.error).toMatch(/label/);
    await post(cardBody({ type: 'card', decision_id: '' })).expect(400);
    await post(resolvedBody({ decision_id: '' })).expect(400);
  });
});

describe('/api/letibot/notify card', () => {
  test('an own card announces card-opened for its conversation and saves no message', async () => {
    const { Message } = mongoose.models;
    await workConversation();
    const seen = await eventsOf(LETIBOT_CARD_OPENED, async () => {
      const res = await post(cardBody()).expect(200);
      expect(res.body).toEqual({ ok: true, conversationId: CONVO });
    });
    expect(seen).toEqual([{ userId: USER, conversationId: CONVO, title: 'Work', reqId: 'q-s-1' }]);
    expect(saveMessage).not.toHaveBeenCalled();
    expect(await Message.countDocuments({ user: USER })).toBe(0);
    // No reply was made, so the conversation is not stamped as having one.
    const convo = await mongoose.models.Conversation.findOne({ conversationId: CONVO }).lean();
    expect(convo.lastResponseAt).toBeUndefined();
  });

  test('a board card of another seat is announced the same way and saves no message', async () => {
    const { Message } = mongoose.models;
    await workConversation();
    const seen = await eventsOf(LETIBOT_CARD_OPENED, async () => {
      const res = await post(boardCardBody()).expect(200);
      expect(res.body).toEqual({ ok: true, conversationId: CONVO });
    });
    expect(seen).toEqual([
      {
        userId: USER,
        conversationId: CONVO,
        title: 'Work',
        reqId: 'seat-ask:q-s-1',
        board: { seat: 'sam@box1', seatId: '', row: 'Ship the card dock' },
      },
    ]);
    expect(saveMessage).not.toHaveBeenCalled();
    expect(await Message.countDocuments({ user: USER })).toBe(0);
  });

  test('finds a conversation stored under the session id or its short model id', async () => {
    const { Conversation, Message } = mongoose.models;
    const byId = '1a2b3c4d-0000-4000-8000-000000000002';
    await Conversation.create({
      conversationId: byId,
      user: USER,
      title: 'By id',
      endpoint: 'letibot',
      model: 's-0123456789abcdef',
    });
    const res = await post(cardBody({ decision_id: 'q-by-id' })).expect(200);
    expect(res.body.conversationId).toBe(byId);

    const shortConvo = '1a2b3c4d-0000-4000-8000-000000000003';
    const otherSession = 's-fedcba9876543210';
    await Conversation.create({
      conversationId: shortConvo,
      user: USER,
      title: 'Titled later',
      endpoint: 'letibot',
      model: '…76543210@box',
    });
    const res2 = await post(
      cardBody({
        session_id: otherSession,
        model_id: 'Fresh Title@box',
        title: 'Fresh Title',
        decision_id: 'q-by-short',
      }),
    ).expect(200);
    expect(res2.body.conversationId).toBe(shortConvo);
    expect(await Message.countDocuments({ user: USER })).toBe(0);
  });

  test('creates a conversation titled with the session name when none exists', async () => {
    const { Conversation } = mongoose.models;
    const res = await post(
      cardBody({ model_id: 'Fresh Session@box', title: 'Fresh Session', session_id: 's-new-one' }),
    ).expect(200);
    const convo = await Conversation.findOne({ conversationId: res.body.conversationId }).lean();
    expect(convo).toMatchObject({
      user: USER,
      endpoint: 'letibot',
      model: 'Fresh Session@box',
      title: 'Fresh Session',
      letibotSessionId: 's-new-one',
    });
  });

  test('a repeated push of one card is announced once, as it was one message, and saves nothing', async () => {
    const { Message } = mongoose.models;
    await workConversation();
    // A card of its own: the announcements of the tests above are still remembered.
    const body = cardBody({ decision_id: 'q-repeat' });
    const seen = await eventsOf(LETIBOT_CARD_OPENED, async () => {
      await post(body).expect(200);
      const again = await post(body).expect(200);
      expect(again.body).toEqual({ ok: true, duplicate: true, conversationId: CONVO });
    });
    expect(seen).toHaveLength(1);
    expect(await Message.countDocuments({ user: USER })).toBe(0);
    expect(await mongoose.models.Conversation.countDocuments({ user: USER })).toBe(1);
  });
});

describe('/api/letibot/notify resolved', () => {
  test('announces card-resolved and edits no message, not even one the old route saved', async () => {
    const { Message } = mongoose.models;
    await workConversation();
    // The signature the old route left behind; a cleanup script removes these, the route must
    // not touch them either way.
    await Message.create({
      messageId: 'm-legacy',
      conversationId: CONVO,
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      text: CARD,
      endpoint: 'letibot',
      model: 'My Session@box',
      metadata: { letibotDecisionId: 'q-s-1', letibotReqId: 'q-s-1' },
    });
    const seen = await eventsOf(LETIBOT_CARD_RESOLVED, async () => {
      const res = await post(resolvedBody()).expect(200);
      expect(res.body).toEqual({ ok: true, conversationId: CONVO });
    });
    expect(seen).toEqual([{ userId: USER, conversationId: CONVO, reqId: 'q-s-1' }]);
    expect(saveMessage).not.toHaveBeenCalled();
    const legacy = await Message.findOne({ messageId: 'm-legacy' }).lean();
    expect(legacy.text).toBe(CARD);
    expect(legacy.metadata.letibotResolved).toBeUndefined();
  });

  test('an older sender naming the card with decision_id hears the same event', async () => {
    await workConversation();
    const seen = await eventsOf(LETIBOT_CARD_RESOLVED, async () => {
      await post(resolvedBody({ req_id: undefined, note: undefined })).expect(200);
    });
    expect(seen).toEqual([{ userId: USER, conversationId: CONVO, reqId: 'q-s-1' }]);
    expect(saveMessage).not.toHaveBeenCalled();
  });

  test('a session the account never chatted with answers ok and announces nothing', async () => {
    const seen = await eventsOf(LETIBOT_CARD_RESOLVED, async () => {
      const res = await post(resolvedBody({ session_id: 's-never-seen' })).expect(200);
      expect(res.body).toEqual({ ok: true });
    });
    expect(seen).toEqual([]);
    expect(await mongoose.models.Conversation.countDocuments({ user: USER })).toBe(0);
    expect(saveMessage).not.toHaveBeenCalled();
  });
});
