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
      /* A route that reads the deployment config is driven per request here. */
      req.config = req.headers['x-config'] ? JSON.parse(req.headers['x-config']) : {};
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
      systemLine: 'Sam switched the model: Model A → Model B',
    });
    expect(settingsEvents[0].message).toMatchObject({
      text: 'Sam switched the model: Model A → Model B',
      metadata: {
        collabSystem: {
          kind: 'model',
          text: 'Sam switched the model: Model A → Model B',
          switch: { reason: 'operator', from: 'Model A', to: 'Model B' },
        },
      },
    });

    const lines = await mongoose.models.Message.find({
      conversationId: shared,
      'metadata.collabSystem.text': /switched the model/,
    });
    expect(lines).toHaveLength(1);
  });

  it('a switch never creates a user message: the one new row is the event row', async () => {
    const before = await mongoose.models.Message.find({ conversationId: shared }).lean();
    await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'member')
      .send({ endpoint: 'agents', model: 'model-b', modelLabel: 'Model B', modelName: 'Model B' });

    const after = await mongoose.models.Message.find({ conversationId: shared }).lean();
    const added = after.filter((m) => !before.some((b) => b.messageId === m.messageId));
    expect(added).toHaveLength(1);
    expect(added[0].metadata.collabSystem).toMatchObject({ kind: 'model' });
    expect(added[0].metadata.humanOnly).toBe(true);
    expect(added[0].isUserSubmitted).toBe(false);
    expect(added[0].sender).toBe('System');
  });

  it('a side nothing names is left out, never written as “another model”', async () => {
    const res = await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'member')
      .send({ endpoint: 'Ollama', model: null, modelLabel: null });

    expect(res.status).toBe(200);
    const line = await mongoose.models.Message.findOne({
      conversationId: shared,
      'metadata.collabSystem.kind': 'model',
    }).lean();
    expect(line.text).toBe('Sam switched the model: Model A → Ollama');
    expect(line.text).not.toContain('another model');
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

  it('a saved turn’s bookkeeping agent id is no switch: no second line, no `model` in the event', async () => {
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));

    await request(app).post(`/api/convos/${shared}/settings`).set('x-user', 'member').send({
      endpoint: 'Broke',
      endpointType: 'custom',
      model: 'broke-402',
      modelName: 'broke-402',
    });
    /* The first turn saves the sender's copy with the custom endpoint's ephemeral agent id. */
    const echoed = await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'member')
      .send({ agent_id: 'Broke__broke-402___Broke', modelName: 'broke-402' });
    unsubscribe();

    expect(echoed.status).toBe(200);
    expect(echoed.body.message).toBeNull();
    const settingsEvents = events.filter((event) => event.type === 'conversation_settings');
    expect(settingsEvents).toHaveLength(2);
    expect(settingsEvents[0].systemLine).toBe('Sam switched the model: Model A → broke-402');
    expect(settingsEvents[1].changed).toEqual([]);
    expect(settingsEvents[1].systemLine).toBeUndefined();
    expect(
      await mongoose.models.Message.countDocuments({
        conversationId: shared,
        'metadata.collabSystem': { $exists: true },
      }),
    ).toBe(1);
  });

  it('a switch to an agent names the agent, not “another model”', async () => {
    await mongoose.models.Agent.create({
      id: 'agent_broke',
      name: 'Broke Agent',
      provider: 'Broke',
      model: 'broke-402',
      author: owner,
    });
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));

    const res = await request(app)
      .post(`/api/convos/${shared}/settings`)
      .set('x-user', 'member')
      .send({ endpoint: 'agents', model: null, modelLabel: null, agent_id: 'agent_broke' });
    unsubscribe();

    expect(res.status).toBe(200);
    const [event] = events.filter((e) => e.type === 'conversation_settings');
    expect(event.systemLine).toBe('Sam switched the model: Model A → Broke Agent');
    expect(event.message.metadata.collabSystem.switch).toEqual({
      reason: 'operator',
      from: 'Model A',
      to: 'Broke Agent',
    });
  });

  it('a model spec is named by its label in the endpoint’s config', async () => {
    const endpointsConfig = {
      openai: {
        models: {
          specs: [
            { name: 'gpt-4o-mini-fast', label: 'GPT-4o mini, fast' },
            { name: 'gpt-4o-mini-vision' },
          ],
        },
      },
    };
    const first = await Collab.updateSettings({
      conversationId: shared,
      user: mockUsers.member,
      patch: {
        endpoint: 'openai',
        endpointType: 'openai',
        model: 'gpt-4o-mini',
        spec: 'gpt-4o-mini-fast',
      },
      endpointsConfig,
    });
    const second = await Collab.updateSettings({
      conversationId: shared,
      user: mockUsers.member,
      patch: { spec: 'gpt-4o-mini-vision' },
      endpointsConfig,
    });

    expect(first.message.text).toBe('Sam switched the model: Model A → GPT-4o mini, fast');
    expect(second.message.text).toBe(
      'Sam switched the model: GPT-4o mini, fast → gpt-4o-mini-vision',
    );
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
    /* The answer that flips replies also names the chat's selection: a page applies it onto its
     * own conversation, and a selection with nothing in it would leave the composer no model.
     */
    expect(
      events.filter((event) => event.type === 'conversation_settings')[0].settings,
    ).toMatchObject({
      replies: 'mentions',
      selection: { endpoint: 'agents', model: 'model-a', modelLabel: 'Model A' },
    });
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

describe('a model change nobody in the chat made', () => {
  const stored = () =>
    mongoose.models.Message.find({
      conversationId: shared,
      'metadata.collabSystem.switch': { $exists: true },
      user: { $in: [owner, member] },
    }).sort({ createdAt: 1 });

  it('a fallback and a provider out of balance each leave one event row in the shared history', async () => {
    const fallback = await Collab.recordModelSwitch(shared, {
      reason: 'fallback',
      from: 'Mock Assistant',
      to: 'Local Qwen',
      by: { id: member, name: 'letibot' },
    });
    const balance = await Collab.recordModelSwitch(shared, {
      reason: 'out_of_balance',
      from: 'DeepSeek cloud',
      to: 'Local Qwen',
      by: { id: member, name: 'letibot' },
    });

    expect(fallback.text).toBe('Mock Assistant is out - now on Local Qwen');
    expect(balance.text).toBe('DeepSeek cloud is out of balance - now on Local Qwen');
    const rows = await stored();
    expect(rows.map((row) => row.metadata.collabSystem.switch)).toEqual([
      { reason: 'fallback', from: 'Mock Assistant', to: 'Local Qwen' },
      { reason: 'out_of_balance', from: 'DeepSeek cloud', to: 'Local Qwen' },
    ]);
    expect(rows.every((row) => row.metadata.humanOnly === true)).toBe(true);
  });

  it('an operator switch, an unknown reason, or a row with nobody to store it under writes nothing', async () => {
    const by = { id: member, name: 'letibot' };
    expect(
      await Collab.recordModelSwitch(shared, { reason: 'operator', from: 'A', to: 'B', by }),
    ).toBeNull();
    expect(
      await Collab.recordModelSwitch(shared, { reason: 'mood', from: 'A', to: 'B', by }),
    ).toBeNull();
    expect(
      await Collab.recordModelSwitch(shared, { reason: 'fallback', from: 'A', to: 'B' }),
    ).toBeNull();
    expect(await stored()).toHaveLength(0);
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

describe('switching a chat onto the deployment fallback', () => {
  const fallbackConfig = JSON.stringify({
    letibot: { fallbackModelSpec: 'local-fallback' },
    modelSpecs: {
      list: [
        {
          name: 'local-fallback',
          label: 'Workstation',
          preset: { endpoint: 'Healthy', model: 'healthy-chat', spec: 'local-fallback' },
        },
      ],
    },
  });

  const switchIn = (who, config = fallbackConfig) =>
    request(app)
      .post(`/api/convos/${shared}/fallback-switch`)
      .set('x-user', who)
      .set('x-config', config)
      .send({});

  const systemRows = async () =>
    mongoose.models.Message.find({
      conversationId: shared,
      'metadata.collabSystem': { $exists: true },
    }).sort({ createdAt: 1 });

  it('a participant moves the chat: owner document and every seat follow, one fallback row', async () => {
    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));
    const res = await switchIn('member');
    unsubscribe();

    expect(res.status).toBe(200);
    const selection = {
      endpoint: 'Healthy',
      model: 'healthy-chat',
      spec: 'local-fallback',
      modelLabel: 'Workstation',
    };
    /* Nothing of the old selection survives: the ids and the endpoint type are cleared too,
     * and a field the chat no longer carries is absent rather than null. */
    expect(res.body.selection).toEqual(selection);
    const fields = async (userId) => {
      const doc = await mongoose.models.Conversation.findOne({
        conversationId: shared,
        user: userId,
      });
      return {
        endpoint: doc.endpoint,
        model: doc.model,
        spec: doc.spec,
        modelLabel: doc.modelLabel,
      };
    };
    expect(await fields(owner)).toEqual(selection);
    expect(await fields(member)).toEqual(selection);

    /* One row, and it says the provider is out rather than naming the person who clicked. */
    const rows = await systemRows();
    expect(rows.map((row) => row.metadata.collabSystem.switch)).toEqual([
      { reason: 'fallback', from: 'Model A', to: 'Workstation' },
    ]);
    expect(rows[0].text).toBe('Model A is out - now on Workstation');

    const settingsEvents = events.filter((event) => event.type === 'conversation_settings');
    expect(settingsEvents).toHaveLength(1);
    expect(settingsEvents[0]).toMatchObject({
      changed: ['model'],
      by: { id: member },
      systemLine: 'Model A is out - now on Workstation',
    });
  });

  it('a private chat moves too, with the same single row', async () => {
    await mongoose.models.Conversation.updateOne(
      { conversationId: other, user: owner },
      { $set: { modelLabel: 'Model M' } },
    );
    const res = await request(app)
      .post(`/api/convos/${other}/fallback-switch`)
      .set('x-user', 'owner')
      .set('x-config', fallbackConfig)
      .send({});

    expect(res.status).toBe(200);
    const doc = await mongoose.models.Conversation.findOne({ conversationId: other, user: owner });
    expect({ endpoint: doc.endpoint, model: doc.model, spec: doc.spec }).toEqual({
      endpoint: 'Healthy',
      model: 'healthy-chat',
      spec: 'local-fallback',
    });
    const rows = await mongoose.models.Message.find({
      conversationId: other,
      'metadata.collabSystem.switch.reason': 'fallback',
    });
    expect(rows.map((row) => row.text)).toEqual(['Model M is out - now on Workstation']);
  });

  /** No key in librechat.yaml means no button and nothing for the route to apply. */
  it('refuses when the deployment names no fallback', async () => {
    const res = await switchIn('member', '{}');
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('fallback_not_configured');
    expect(await systemRows()).toHaveLength(0);
  });

  it('writes nothing when the chat already runs the fallback', async () => {
    await mongoose.models.Conversation.updateOne(
      { conversationId: shared, user: owner },
      { $set: { endpoint: 'Healthy', model: 'healthy-chat', spec: 'local-fallback' } },
    );
    const res = await switchIn('member');
    expect(res.status).toBe(200);
    expect(res.body.unchanged).toBe(true);
    expect(await systemRows()).toHaveLength(0);
  });

  /** A plain fallback replaces the agent and the spec the chat ran: nothing of them stays beside it. */
  it('moves a chat that ran an agent onto a plain model, and leaves the agent and spec behind', async () => {
    await mongoose.models.Conversation.updateOne(
      { conversationId: other, user: owner },
      {
        $set: {
          endpoint: 'agents',
          agent_id: 'agent_broke',
          modelLabel: 'Broke Agent',
          spec: null,
        },
      },
    );
    const res = await request(app)
      .post(`/api/convos/${other}/fallback-switch`)
      .set('x-user', 'owner')
      .set(
        'x-config',
        JSON.stringify({
          letibot: { fallbackModelSpec: 'Broke::broke-401' },
          endpoints: { custom: [{ name: 'Broke' }] },
        }),
      )
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.selection).toEqual({
      endpoint: 'Broke',
      endpointType: 'custom',
      model: 'broke-401',
      modelLabel: 'broke-401',
    });
    const doc = await mongoose.models.Conversation.findOne({ conversationId: other, user: owner });
    expect(doc).toMatchObject({
      endpoint: 'Broke',
      endpointType: 'custom',
      model: 'broke-401',
    });
    expect(doc.agent_id).toBeUndefined();
    expect(doc.spec).toBeUndefined();
    const rows = await mongoose.models.Message.find({
      conversationId: other,
      'metadata.collabSystem.switch.reason': 'fallback',
    });
    expect(rows.map((row) => row.text)).toEqual(['Broke Agent is out - now on broke-401']);
  });

  it('a stranger to the chat moves nothing', async () => {
    const res = await request(app)
      .post(`/api/convos/${shared}/fallback-switch`)
      .set('x-user', 'nobody')
      .set('x-config', fallbackConfig)
      .send({});
    expect(res.status).toBe(404);
    expect(await systemRows()).toHaveLength(0);
  });
});
