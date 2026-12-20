const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { UNSEEN_REPLY_WATERMARK } = require('librechat-data-provider');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);
const Collab = require('~/server/services/Collab');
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

const CARD_FENCE = [
  '```letibot-card',
  JSON.stringify({
    version: 1,
    kind: 'question',
    title: 'The session asks a question',
    body: 'which database should the migration target?',
    because: 'the schema depends on it',
    target: '',
    options: [
      { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
      { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
    ],
    options_note: '',
    reply: true,
    free_text: true,
    settled: false,
    note: '',
  }),
  '```',
  '<!-- letibot:fallback:start -->',
  CARD.trimEnd(),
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

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const post = (body, token = TOKEN) =>
  request(app).post('/api/letibot/notify').set('Authorization', `Bearer ${token}`).send(body);

async function waitFor(predicate, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out waiting for a live event');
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
  });
});

describe('/api/letibot/notify card', () => {
  test('finds the conversation by model, saves the card markdown and marks it unread', async () => {
    const { Conversation, Message } = mongoose.models;
    await Conversation.create({
      conversationId: CONVO,
      user: USER,
      title: 'Work',
      endpoint: 'letibot',
      model: 'My Session@box',
    });
    const res = await post(cardBody()).expect(200);
    expect(res.body.conversationId).toBe(CONVO);
    expect(res.body.duplicate).toBeUndefined();

    const saved = await Message.findOne({ conversationId: CONVO, user: USER }).lean();
    expect(saved.text).toBe(CARD);
    expect(saved.isCreatedByUser).toBe(false);
    expect(saved.metadata).toMatchObject({
      letibotDecisionId: 'q-s-1',
      letibotSessionId: 's-0123456789abcdef',
    });

    const convo = await Conversation.findOne({ conversationId: CONVO, user: USER }).lean();
    expect(convo.lastResponseAt).toBeInstanceOf(Date);
    expect(convo.lastSeenAt.toISOString()).toBe(UNSEEN_REPLY_WATERMARK);
    expect(await Conversation.countDocuments({ user: USER })).toBe(1);
  });

  test('finds a conversation stored under the session id or its short model id', async () => {
    const { Conversation } = mongoose.models;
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
    expect(convo.lastResponseAt).toBeInstanceOf(Date);
  });

  test('a repeated notification of one decision saves one message', async () => {
    const { Message } = mongoose.models;
    const first = await post(cardBody()).expect(200);
    const second = await post(cardBody()).expect(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.messageId).toBe(first.body.messageId);
    expect(await Message.countDocuments({ user: USER })).toBe(1);
  });
});

describe('/api/letibot/notify live events and resolved', () => {
  test('the card is published live and resolved edits that message', async () => {
    const { Conversation, Message } = mongoose.models;
    await Conversation.create({
      conversationId: CONVO,
      user: USER,
      title: 'Work',
      endpoint: 'letibot',
      model: 'My Session@box',
    });
    const events = [];
    const unsubscribe = Collab.subscribe(CONVO, (event) => events.push(event));
    try {
      const card = await post(cardBody()).expect(200);
      await waitFor(() =>
        events.some((e) => e.type === 'message' && e.message?.messageId === card.body.messageId),
      );

      const resolved = await post({
        type: 'resolved',
        label: 'alice',
        session_id: 's-0123456789abcdef',
        model_id: 'My Session@box',
        decision_id: 'q-s-1',
        note: 'answered in a terminal head',
      }).expect(200);
      expect(resolved.body.updated).toBe(true);
      expect(resolved.body.messageId).toBe(card.body.messageId);

      const edited = await Message.findOne({ messageId: card.body.messageId, user: USER }).lean();
      expect(edited.text).toContain('_(answered in a terminal head)_');
      expect(edited.metadata.letibotResolved).toBe(true);
      await waitFor(() =>
        events.some(
          (e) =>
            e.type === 'message' &&
            e.message?.messageId === card.body.messageId &&
            e.message.text.includes('_(answered in a terminal head)_'),
        ),
      );

      // A second resolved notice changes nothing, and an unknown decision answers ok with no edit.
      await post({
        type: 'resolved',
        label: 'alice',
        session_id: 's-0123456789abcdef',
        model_id: 'My Session@box',
        decision_id: 'q-s-1',
      }).expect(200);
      const still = await Message.findOne({ messageId: card.body.messageId, user: USER }).lean();
      expect(still.text).toBe(edited.text);
      const none = await post({
        type: 'resolved',
        label: 'alice',
        session_id: 's-0123456789abcdef',
        model_id: 'My Session@box',
        decision_id: 'q-never-sent',
      }).expect(200);
      expect(none.body.updated).toBe(false);
    } finally {
      unsubscribe();
    }
  });

  test('a resolved notice settles the JSON fence and the content part that holds it', async () => {
    const { Conversation, Message } = mongoose.models;
    await Conversation.create({
      conversationId: CONVO,
      user: USER,
      title: 'Work',
      endpoint: 'letibot',
      model: 'My Session@box',
    });
    const card = await post(cardBody({ markdown: CARD_FENCE, decision_id: 'q-fenced' })).expect(
      200,
    );
    // The message a completion saves carries the card in a TEXT content part as well as text.
    await Message.updateOne(
      { messageId: card.body.messageId, user: USER },
      { $set: { content: [{ type: 'text', text: CARD_FENCE }] } },
    );
    const resolved = await post({
      type: 'resolved',
      label: 'alice',
      session_id: 's-0123456789abcdef',
      model_id: 'My Session@box',
      decision_id: 'q-fenced',
      note: 'answered in a terminal head',
    }).expect(200);
    expect(resolved.body.updated).toBe(true);
    const edited = await Message.findOne({ messageId: card.body.messageId, user: USER }).lean();
    expect(edited.text).toContain('"settled":true');
    expect(edited.text).toContain('"note":"answered in a terminal head"');
    expect(edited.text).toContain('_(answered in a terminal head)_');
    expect(edited.text.indexOf('_(answered in a terminal head)_')).toBeLessThan(
      edited.text.indexOf('<!-- letibot:fallback:end -->'),
    );
    expect(edited.content[0].text).toContain('"settled":true');
    expect(edited.content[0].text).toContain('"note":"answered in a terminal head"');
  });
});
