const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { logger } = require('@librechat/data-schemas');

// The script's own connection is the container's; the test brings its own in-memory server.
jest.mock('../connect', () => jest.fn().mockResolvedValue(true));

logger.silent = true;

const USER = new mongoose.Types.ObjectId().toString();
const CONVO_ONE = '1a2b3c4d-0000-4000-8000-000000000011';
const CONVO_TWO = '1a2b3c4d-0000-4000-8000-000000000012';

/** A row exactly as the old notify route saved a pushed card. */
const notifyMessage = (over = {}) => ({
  messageId: 'm-card-1',
  conversationId: CONVO_ONE,
  user: USER,
  isCreatedByUser: false,
  sender: 'Assistant',
  text: '**Board question from `sam@box1`**\nShip the card dock?',
  endpoint: 'letibot',
  model: 'artifacts@box1',
  unfinished: false,
  error: false,
  metadata: {
    letibotDecisionId: 'seat-ask:q-1',
    letibotSessionId: 's-0123456789abcdef',
    letibotModelId: 'artifacts@box1',
  },
  ...over,
});

/** A reply a completion saved, which carries a card fence and no decision id. */
const completionMessage = (over = {}) => ({
  messageId: 'm-reply-1',
  conversationId: CONVO_ONE,
  user: USER,
  isCreatedByUser: false,
  sender: 'artifacts@box1',
  text: 'One question before I go on',
  endpoint: 'letibot',
  model: 'artifacts@box1',
  createdAt: new Date('2026-12-20T10:00:00.000Z'),
  ...over,
});

const conversation = (over = {}) => ({
  conversationId: CONVO_ONE,
  user: USER,
  title: 'artifacts',
  endpoint: 'letibot',
  model: 'artifacts@box1',
  ...over,
});

let mongoServer;
let Message;
let Conversation;
let cleanup;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  const models = require('~/db/models');
  Message = models.Message;
  Conversation = models.Conversation;
  cleanup = require('../letibot-cleanup-notify-messages');
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
});

describe('notifyMessageFilter', () => {
  test('names the old notify signature and nothing else', () => {
    expect(cleanup.notifyMessageFilter()).toEqual({
      isCreatedByUser: false,
      sender: 'Assistant',
      endpoint: 'letibot',
      'metadata.letibotDecisionId': { $exists: true },
    });
    expect(cleanup.notifyMessageFilter('head').endpoint).toBe('head');
  });

  test('selects the pushed cards and leaves every other message alone', async () => {
    await Conversation.create(conversation());
    await Message.create([
      notifyMessage(),
      notifyMessage({ messageId: 'm-card-2', sender: 'Assistant' }),
      completionMessage(),
      completionMessage({ messageId: 'm-user-1', isCreatedByUser: true, sender: 'User' }),
      notifyMessage({ messageId: 'm-other-endpoint', endpoint: 'head' }),
      notifyMessage({ messageId: 'm-not-a-card', metadata: { letibotSessionId: 's-1' } }),
    ]);

    const found = await Message.find(cleanup.notifyMessageFilter()).lean();
    expect(found.map((row) => row.messageId).sort()).toEqual(['m-card-1', 'm-card-2']);
    const other = await Message.find(cleanup.notifyMessageFilter('head')).lean();
    expect(other.map((row) => row.messageId)).toEqual(['m-other-endpoint']);
  });
});

describe('planNotifyMessageCleanup', () => {
  test('counts the rows per conversation and moves no pointer', async () => {
    await Conversation.create([
      conversation({ lastResponseMessageId: 'm-card-1', lastResponseAt: new Date() }),
      conversation({
        conversationId: CONVO_TWO,
        title: 'notes',
        model: 'notes@box1',
        lastResponseMessageId: 'm-card-2',
      }),
    ]);
    await Message.create([
      notifyMessage({ createdAt: new Date('2026-12-20T10:00:00.000Z') }),
      notifyMessage({ messageId: 'm-card-3', createdAt: new Date('2026-12-20T11:00:00.000Z') }),
      notifyMessage({
        messageId: 'm-card-2',
        conversationId: CONVO_TWO,
        model: 'notes@box1',
        createdAt: new Date('2026-12-20T12:00:00.000Z'),
      }),
      completionMessage({
        messageId: 'm-reply-2',
        createdAt: new Date('2026-12-20T09:00:00.000Z'),
      }),
    ]);

    const plans = await cleanup.planNotifyMessageCleanup();
    expect(plans).toHaveLength(2);
    const one = plans.find((plan) => plan.conversationId === CONVO_ONE);
    expect(one).toMatchObject({
      title: 'artifacts',
      messageIds: ['m-card-1', 'm-card-3'],
      lastResponseMessageId: 'm-card-1',
      repointTo: 'm-reply-2',
    });
    const two = plans.find((plan) => plan.conversationId === CONVO_TWO);
    expect(two).toMatchObject({ title: 'notes', messageIds: ['m-card-2'], repointTo: null });

    // A plan deletes nothing and stamps nothing.
    expect(await Message.countDocuments()).toBe(4);
    const convo = await Conversation.findOne({ conversationId: CONVO_ONE }).lean();
    expect(convo.lastResponseMessageId).toBe('m-card-1');
  });

  test('leaves a reply pointer that names another message alone', async () => {
    await Conversation.create(
      conversation({ lastResponseMessageId: 'm-reply-1', lastResponseAt: new Date() }),
    );
    await Message.create([notifyMessage(), completionMessage()]);
    const [plan] = await cleanup.planNotifyMessageCleanup();
    expect(plan.repointTo).toBeUndefined();
    expect(plan.messageIds).toEqual(['m-card-1']);
  });

  test('a conversation the notify route created holds its card alone', async () => {
    await Conversation.create(conversation({ lastResponseMessageId: 'm-card-1' }));
    await Message.create(notifyMessage());
    const [plan] = await cleanup.planNotifyMessageCleanup();
    expect(plan).toMatchObject({ repointTo: null, repointAt: null });
  });
});

describe('applyNotifyMessageCleanup', () => {
  test('deletes the pushed cards and points the conversation at its newest real reply', async () => {
    const stampedAt = new Date('2026-12-20T13:00:00.000Z');
    await Conversation.create(
      conversation({ lastResponseMessageId: 'm-card-1', lastResponseAt: stampedAt }),
    );
    await Message.create([
      notifyMessage(),
      completionMessage({
        messageId: 'm-reply-old',
        createdAt: new Date('2026-12-20T08:00:00.000Z'),
      }),
      completionMessage({
        messageId: 'm-reply-new',
        createdAt: new Date('2026-12-20T09:30:00.000Z'),
      }),
      completionMessage({ messageId: 'm-user-1', isCreatedByUser: true, sender: 'User' }),
    ]);

    const result = await cleanup.applyNotifyMessageCleanup();
    expect(result.deleted).toBe(1);
    expect(
      (await Message.find({ conversationId: CONVO_ONE }).lean()).map((m) => m.messageId).sort(),
    ).toEqual(['m-reply-new', 'm-reply-old', 'm-user-1']);

    const convo = await Conversation.findOne({ conversationId: CONVO_ONE }).lean();
    expect(convo.lastResponseMessageId).toBe('m-reply-new');
    expect(convo.lastResponseAt.toISOString()).toBe('2026-12-20T09:30:00.000Z');
  });

  test('with no reply left, clears the reply stamp so nothing reads unread', async () => {
    await Conversation.create(
      conversation({
        lastResponseMessageId: 'm-card-1',
        lastResponseAt: new Date('2026-12-20T13:00:00.000Z'),
      }),
    );
    await Message.create(notifyMessage());

    await cleanup.applyNotifyMessageCleanup();
    expect(await Message.countDocuments({ conversationId: CONVO_ONE })).toBe(0);
    const convo = await Conversation.findOne({ conversationId: CONVO_ONE }).lean();
    expect(convo.lastResponseMessageId).toBeUndefined();
    expect(convo.lastResponseAt).toBeUndefined();
    expect(convo.lastSeenAt).toBeInstanceOf(Date);
  });

  test('is a no-op on a database that holds no pushed card', async () => {
    await Conversation.create(conversation({ lastResponseMessageId: 'm-reply-1' }));
    await Message.create(completionMessage());
    const result = await cleanup.applyNotifyMessageCleanup();
    expect(result.deleted).toBe(0);
    expect(await Message.countDocuments()).toBe(1);
    const convo = await Conversation.findOne({ conversationId: CONVO_ONE }).lean();
    expect(convo.lastResponseMessageId).toBe('m-reply-1');
  });
});

describe('main', () => {
  test('prints the count per conversation and deletes nothing without --apply', async () => {
    await Conversation.create([
      conversation(),
      conversation({ conversationId: CONVO_TWO, title: 'notes', model: 'notes@box1' }),
    ]);
    await Message.create([
      notifyMessage(),
      notifyMessage({ messageId: 'm-card-3', conversationId: CONVO_ONE }),
      notifyMessage({ messageId: 'm-card-2', conversationId: CONVO_TWO }),
    ]);

    const lines = [];
    const log = jest.spyOn(console, 'log').mockImplementation((line) => lines.push(String(line)));
    try {
      await cleanup.main([]);
    } finally {
      log.mockRestore();
    }

    const text = lines.join('\n');
    expect(text).toContain('artifacts (1a2b3c4d-0000-4000-8000-000000000011) — 2 messages');
    expect(text).toContain('notes (1a2b3c4d-0000-4000-8000-000000000012) — 1 message');
    expect(text).toContain('3 messages in 2 conversations (dry run');
    expect(await Message.countDocuments()).toBe(3);
  });

  test('with --apply deletes them and reports what went', async () => {
    await Conversation.create(conversation());
    await Message.create(notifyMessage());

    const lines = [];
    const log = jest.spyOn(console, 'log').mockImplementation((line) => lines.push(String(line)));
    try {
      await cleanup.main(['--apply']);
    } finally {
      log.mockRestore();
    }

    expect(lines.join('\n')).toContain('1 message in 1 conversation, 1 deleted');
    expect(await Message.countDocuments()).toBe(0);
  });
});
