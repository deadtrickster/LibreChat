const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockMembers = new Map();
const mockUsers = {};

jest.mock('~/server/services/Social', () => ({
  isEnabled: () => true,
  listMembers: async (conversationId) => mockMembers.get(conversationId) ?? [],
  leave: jest.fn(),
  removeMember: jest.fn(),
}));

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUsers[req.headers['x-user']];
  next();
});

jest.mock('~/server/middleware', () => {
  const actual = jest.requireActual('~/server/middleware');
  return {
    ...actual,
    requireJwtAuth: (req, _res, next) => {
      req.user = mockUsers[req.headers['x-user']];
      next();
    },
    configMiddleware: (req, _res, next) => {
      req.config = {};
      next();
    },
  };
});

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);
const Collab = require('./index');

const owner = new mongoose.Types.ObjectId().toString();
const member = new mongoose.Types.ObjectId().toString();
Object.assign(mockUsers, {
  owner: { id: owner, name: 'Alex', username: 'alex', role: 'USER' },
  member: { id: member, name: 'Sam', username: 'sam', role: 'USER' },
});

const shared = '5e77a000-0000-4000-8000-000000000001';
const other = '5e77a000-0000-4000-8000-000000000002';

const setMembers = (ids) =>
  mockMembers.set(shared, [
    { userId: owner, role: 'owner' },
    ...ids.map((userId) => ({ userId, role: 'member' })),
  ]);

const app = express();
app.use(express.json());
app.use('/api/convos', require('~/server/routes/convos'));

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
  jest.restoreAllMocks();
  const { User, Conversation, Message } = mongoose.models;
  await User.create([
    { _id: owner, name: 'Alex', username: 'alex', email: 'alex@example.com' },
    { _id: member, name: 'Sam', username: 'sam', email: 'sam@example.com' },
  ]);
  await Conversation.create([
    {
      conversationId: shared,
      user: owner,
      title: 'Chat',
      endpoint: 'agents',
      model: 'model-a',
      modelLabel: 'Model A',
      collabOwner: owner,
    },
    { conversationId: other, user: owner, title: 'Private', endpoint: 'agents', model: 'm' },
  ]);
  await Message.create([
    {
      messageId: 'm1',
      parentMessageId: '00000000-0000-4000-8000-000000000000',
      conversationId: shared,
      user: owner,
      isCreatedByUser: true,
      text: 'hi',
    },
  ]);
  setMembers([member]);
  await Collab.ensureSeat(await Collab.resolveAccess(shared, owner), member);
});

const modelFields = (doc) => ({
  endpoint: doc.endpoint,
  model: doc.model,
  modelLabel: doc.modelLabel,
});

describe('shared chat settings', () => {
  it('a member changes the model: the owner document and every seat follow, one system line', async () => {
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));

    const res = await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'member')
      .send({ endpoint: 'agents', model: 'model-b', modelLabel: 'Model B', modelName: 'Model B' });
    unsubscribe();

    expect(res.status).toBe(200);
    expect(res.body.settings.selection).toMatchObject({
      endpoint: 'agents',
      model: 'model-b',
      modelLabel: 'Model B',
    });
    const ownerDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: owner,
    });
    const seatDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: member,
    });
    expect(modelFields(ownerDoc)).toEqual({
      endpoint: 'agents',
      model: 'model-b',
      modelLabel: 'Model B',
    });
    expect(modelFields(seatDoc)).toEqual(modelFields(ownerDoc));

    const settingsEvents = events.filter((event) => event.type === 'conversation_settings');
    expect(settingsEvents).toHaveLength(1);
    expect(settingsEvents[0]).toMatchObject({
      settings: { selection: { model: 'model-b' } },
      changed: ['model'],
      by: { id: member, name: 'Sam' },
      systemLine: 'Sam switched the model to Model B',
    });
    expect(settingsEvents[0].message).toMatchObject({
      text: 'Sam switched the model to Model B',
      metadata: { collabSystem: { text: 'Sam switched the model to Model B' } },
    });

    const lines = await mongoose.models.Message.find({
      conversationId: shared,
      'metadata.collabSystem.text': /switched the model/,
    });
    expect(lines).toHaveLength(1);
  });

  it('the owner changes it too, and the same change again writes no second line', async () => {
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));

    await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'owner')
      .send({ endpoint: 'agents', model: 'model-c', modelLabel: 'Model C', modelName: 'Model C' });
    await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'member')
      .send({ endpoint: 'agents', model: 'model-c', modelLabel: 'Model C', modelName: 'Model C' });
    unsubscribe();

    const seatDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: member,
    });
    expect(seatDoc.model).toBe('model-c');
    expect(events.filter((event) => event.type === 'conversation_settings')).toHaveLength(1);
    expect(
      await mongoose.models.Message.countDocuments({
        conversationId: shared,
        'metadata.collabSystem': { $exists: true },
      }),
    ).toBe(1);
  });

  it('a plain message gets no settings answer on an unshared chat', async () => {
    const res = await request(app)
      .post(`/api/convos/${other}/settings`)
      .set('x-user', 'owner')
      .send({ model: 'model-x' });
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('collab_not_shared');
  });

  it('who the AI answers defaults to mentions when a second person joins and stays always alone', async () => {
    expect(await Collab.getRepliesMode(other)).toBe('always');
    // shared has a second person (member) and no explicit choice yet
    expect(await Collab.getRepliesMode(shared)).toBe('mentions');

    await mongoose.models.Conversation.updateOne(
      { conversationId: shared, user: owner },
      { $unset: { collabReplies: 1 } },
    );
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));
    await Collab.seatAdded(shared, owner, []);
    unsubscribe();

    const ownerDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: owner,
    });
    const seatDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: member,
    });
    expect(ownerDoc.collabReplies).toBe('mentions');
    expect(seatDoc.collabReplies).toBe('mentions');
    expect(events.some((event) => event.type === 'conversation_settings')).toBe(true);
  });

  it('an AI replies change goes to every seat and leaves one line', async () => {
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));
    const res = await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'owner')
      .send({ replies: 'always' });
    unsubscribe();

    expect(res.status).toBe(200);
    expect(res.body.settings.replies).toBe('always');
    const ownerDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: owner,
    });
    const seatDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: member,
    });
    expect(ownerDoc.collabReplies).toBe('always');
    expect(seatDoc.collabReplies).toBe('always');
    expect(events.filter((event) => event.type === 'conversation_settings')[0]).toMatchObject({
      changed: ['replies'],
      systemLine: 'Alex set AI replies to: every message',
    });
  });

  it('a seat opened later inherits the shared model', async () => {
    await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'owner')
      .send({ endpoint: 'agents', model: 'model-d', modelLabel: 'Model D', modelName: 'Model D' });

    const late = new mongoose.Types.ObjectId().toString();
    setMembers([member, late]);
    await Collab.seatAdded(shared, owner, [late]);
    const lateSeat = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: late,
    });
    expect(lateSeat.model).toBe('model-d');
    expect(lateSeat.modelLabel).toBe('Model D');
  });

  it('a turn carries the shared selection on the request, not the sender’s copy', async () => {
    const validateConvoAccess = require('~/server/middleware/validate/convoAccess');
    const echo = express();
    echo.use(express.json());
    echo.post(
      '/turn',
      (req, _res, next) => {
        req.user = mockUsers[req.headers['x-user']];
        next();
      },
      validateConvoAccess,
      (req, res) => res.json({ selection: req.collab?.selection, replies: req.collab?.replies }),
    );
    await mongoose.models.Conversation.updateOne(
      { conversationId: shared, user: owner },
      { $set: { model: 'model-shared', modelLabel: 'Shared model', collabReplies: 'mentions' } },
    );
    const res = await request(echo)
      .post('/turn')
      .set('x-user', 'member')
      .send({ conversationId: shared });
    expect(res.body).toEqual({
      selection: { endpoint: 'agents', model: 'model-shared', modelLabel: 'Shared model' },
      replies: 'mentions',
    });
  });
});

describe('mentions mode on a model turn', () => {
  const { GenerationJobManager } = require('@librechat/api');
  const guardCollabTurn = require('~/server/middleware/validate/collabTurn');
  const turnApp = express();
  turnApp.use(express.json());
  turnApp.post(
    '/turn',
    (req, _res, next) => {
      req.user = mockUsers[req.headers['x-user']];
      req.collab = {
        role: 'member',
        ownerId: owner,
        conversationId: shared,
        authorIds: [owner, member],
        selection: { endpoint: 'agents', model: 'model-a', modelLabel: 'Model A' },
        replies: req.body.replies ?? 'mentions',
      };
      next();
    },
    guardCollabTurn,
    (_req, res) => res.json({ ok: true }),
  );
  const turn = (body) => request(turnApp).post('/turn').set('x-user', 'member').send(body);

  beforeEach(() => {
    jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue(null);
  });

  it('a plain message runs no model turn', async () => {
    const res = await turn({ conversationId: shared, text: 'nice weather' });
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('collab_not_addressed');
  });

  it('@bot, the bot’s spoken name and a mixed mention all run the turn', async () => {
    for (const text of [
      '@bot what is 2+2',
      'Бот, переведи это',
      'Hey bot what is 2+2',
      '@vega @bot hi',
      '@Model A hi',
    ]) {
      const res = await turn({ conversationId: shared, text });
      expect(res.status).toBe(200);
    }
  });

  it('always mode keeps answering plain messages', async () => {
    const res = await turn({ conversationId: shared, text: 'nice weather', replies: 'always' });
    expect(res.status).toBe(200);
  });

  it('regenerating an answer is still allowed', async () => {
    const res = await turn({ conversationId: shared, isRegenerate: true, text: 'nice weather' });
    expect(res.status).toBe(200);
  });
});
