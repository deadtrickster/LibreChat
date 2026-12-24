const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockUsers = {};
const mockSaved = [];
jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  req.user = mockUsers[req.headers['x-user']];
  return req.user ? next() : res.status(401).end();
});
jest.mock('~/server/middleware', () => ({
  configMiddleware: (req, _res, next) => {
    req.config = {};
    next();
  },
}));
jest.mock('~/models', () => ({
  saveMessage: async (_ctx, message) => {
    const saved = { createdAt: new Date(1e12 + mockSaved.length * 1000), ...message };
    mockSaved.push(saved);
    return saved;
  },
  getMessages: async (filter) =>
    mockSaved.filter((m) => m.conversationId === filter.conversationId),
  saveConvo: async () => ({}),
}));
jest.mock('~/server/services/Personas', () => ({ isEnabled: () => false }));
jest.mock('~/server/services/Social', () => ({ isEnabled: () => false }));
jest.mock('~/server/services/Push', () => ({
  notifyUser: async () => ({ sent: 1, removed: 0, failed: 0 }),
}));

const Assistant = require('~/server/services/Assistant');
const { mintActionToken } = require('~/server/services/Assistant/actionToken');
const router = require('./assistant');

let mongo;
let app;
let ids;
const as = (who, req) => req.set('x-user', who);

beforeAll(async () => {
  process.env.ASSISTANT_ENDPOINT = 'Mock';
  process.env.ASSISTANT_MODEL = 'mock-chat';
  process.env.ASSISTANT_ACTION_SECRET = 'test-secret';
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  app = express();
  app.use(express.json());
  app.use('/api/assistant', router);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  mockSaved.length = 0;
  const User =
    mongoose.models.User ??
    mongoose.model('User', new mongoose.Schema({ name: String, username: String, role: String }));
  const admin = await User.create({ name: 'Admin', username: 'admin', role: 'ADMIN' });
  const mom = await User.create({ name: 'Alex', username: 'alex', role: 'ADULT' });
  const kid = await User.create({ name: 'Kid', username: 'kid', role: 'USER' });
  ids = { admin: String(admin._id), mom: String(mom._id), kid: String(kid._id) };
  mockUsers.admin = { id: ids.admin, name: 'Admin', role: 'ADMIN' };
  mockUsers.mom = { id: ids.mom, name: 'Alex', role: 'ADULT' };
  mockUsers.kid = { id: ids.kid, name: 'Kid', role: 'USER' };
});

describe('/api/assistant', () => {
  it('is absent when no model is configured', async () => {
    const saved = process.env.ASSISTANT_ENDPOINT;
    delete process.env.ASSISTANT_ENDPOINT;
    const res = await as('mom', request(app).get('/api/assistant/me'));
    process.env.ASSISTANT_ENDPOINT = saved;
    expect(res.status).toBe(404);
  });

  it('creates the pinned chat on first call and keeps it', async () => {
    const first = (
      await as('mom', request(app).get('/api/assistant/me?tz=Europe/Berlin')).expect(200)
    ).body;
    const again = (await as('mom', request(app).get('/api/assistant/me')).expect(200)).body;
    expect(first.profile).toMatchObject({ name: 'Assistant', tz: 'Europe/Berlin' });
    expect(again.profile.conversationId).toBe(first.profile.conversationId);
    expect(first.canRename).toBe(true);
  });

  it('lets an admin set guardians, a guardian set the level and name, and not the kid', async () => {
    await as(
      'mom',
      request(app)
        .put(`/api/assistant/family/${ids.kid}/guardianship`)
        .send({ guardians: [ids.mom] }),
    ).expect(403);
    await as(
      'admin',
      request(app)
        .put(`/api/assistant/family/${ids.kid}/guardianship`)
        .send({ guardians: [ids.mom], ageBand: 'child8' }),
    ).expect(200);
    await as(
      'kid',
      request(app).put(`/api/assistant/family/${ids.kid}/settings`).send({ level: 'relaxed' }),
    ).expect(403);
    const kidView = (
      await as(
        'mom',
        request(app).put(`/api/assistant/family/${ids.kid}/settings`).send({ level: 'strict' }),
      ).expect(200)
    ).body;
    expect(kidView.safety.level).toBe('strict');
    await as('kid', request(app).put('/api/assistant/me/name').send({ name: 'Robo' })).expect(403);
    await as(
      'mom',
      request(app).put(`/api/assistant/family/${ids.kid}/assistant`).send({ name: 'Robo' }),
    ).expect(200);
    const me = (await as('kid', request(app).get('/api/assistant/me')).expect(200)).body;
    expect(me).toMatchObject({
      canRename: false,
      profile: { name: 'Robo' },
      family: { role: 'kid', supervised: true, safety: { level: 'strict' } },
    });
  });

  it('shows a guardian the kid chat read-only, and nobody else', async () => {
    await as(
      'admin',
      request(app)
        .put(`/api/assistant/family/${ids.kid}/guardianship`)
        .send({ guardians: [ids.mom] }),
    ).expect(200);
    await as(
      'kid',
      request(app)
        .post('/api/assistant/talk')
        .send({ text: 'what time is it', tz: 'Europe/Berlin' }),
    ).expect(200);
    const chat = (
      await as('mom', request(app).get(`/api/assistant/family/${ids.kid}/chat`)).expect(200)
    ).body;
    expect(chat.readOnly).toBe(true);
    expect(chat.messages.map((m) => m.isCreatedByUser)).toEqual([true, false]);
    await as('admin', request(app).get(`/api/assistant/family/${ids.kid}/chat`)).expect(403);
    await as('mom', request(app).get(`/api/assistant/family/${ids.kid}/searches`)).expect(200);
  });

  it('answers talk as JSON and as an event stream', async () => {
    const json = (
      await as(
        'mom',
        request(app).post('/api/assistant/talk').send({ text: 'timer 5 min', tz: 'Europe/Berlin' }),
      ).expect(200)
    ).body;
    expect(json).toMatchObject({ route: { tier: 0 }, text: 'Timer set for 5 min.' });
    expect(json.timings.msServer).toBeGreaterThanOrEqual(0);
    const sse = await as(
      'mom',
      request(app)
        .post('/api/assistant/talk')
        .set('Accept', 'text/event-stream')
        .send({ text: 'what time is it', tz: 'Europe/Berlin' }),
    ).expect(200);
    expect(sse.text.match(/^event: (\w+)/gm)).toEqual([
      'event: route',
      'event: context',
      'event: delta',
      'event: done',
    ]);
  });

  it('takes a notification button with its token and no session', async () => {
    const reminder = (
      await as(
        'mom',
        request(app).post('/api/assistant/reminders').send({ text: 'Tea', inMinutes: 1 }),
      ).expect(201)
    ).body;
    await Assistant.reminders
      .model()
      .updateOne({ _id: reminder.id }, { $set: { state: 'delivered', rungAt: new Date() } });
    const token = mintActionToken({
      reminderId: reminder.id,
      occurrence: 0,
      expiresAt: Date.now() + 60_000,
    });
    await request(app)
      .post('/api/assistant/reminders/action')
      .send({ token: 'forged.x', action: 'done' })
      .expect(403);
    const res = (
      await request(app)
        .post('/api/assistant/reminders/action')
        .send({ token, action: 'snooze' })
        .expect(200)
    ).body;
    expect(res.reminder.state).toBe('snoozed');
    const stale = mintActionToken({
      reminderId: reminder.id,
      occurrence: 7,
      expiresAt: Date.now() + 60_000,
    });
    await request(app)
      .post('/api/assistant/reminders/action')
      .send({ token: stale, action: 'done' })
      .expect(409);
  });

  it('lets a parent set a kid reminder and the kid see it, not cancel it', async () => {
    await as(
      'admin',
      request(app)
        .put(`/api/assistant/family/${ids.kid}/guardianship`)
        .send({ guardians: [ids.mom] }),
    ).expect(200);
    const r = (
      await as(
        'mom',
        request(app)
          .post('/api/assistant/reminders')
          .send({ text: 'Piano', inMinutes: 30, forUserId: ids.kid }),
      ).expect(201)
    ).body;
    const list = (await as('kid', request(app).get('/api/assistant/reminders')).expect(200)).body;
    expect(list.reminders.map((x) => [x.text, x.createdBy])).toEqual([['Piano', ids.mom]]);
    await as('kid', request(app).delete(`/api/assistant/reminders/${r.id}`)).expect(403);
    await as('mom', request(app).delete(`/api/assistant/reminders/${r.id}`)).expect(200);
  });
});

describe('topics', () => {
  it('shows the current topic and N, and N is set per person within 1-240', async () => {
    let res = await as('mom', request(app).get('/api/assistant/context')).expect(200);
    expect(res.body).toEqual({ current: null, newAfterMin: 10, defaultMode: 'new' });
    res = await as(
      'mom',
      request(app).post('/api/assistant/talk').send({ text: 'new topic', tz: 'Europe/Berlin' }),
    ).expect(200);
    expect(res.body.route.rule).toBe('context');
    expect(res.body.context).toMatchObject({ mode: 'new', by: 'voice' });
    res = await as(
      'mom',
      request(app).put('/api/assistant/me/settings').send({ newAfterMin: 999 }),
    );
    expect(res.body).toEqual({ newAfterMin: 240 });
    res = await as('mom', request(app).get('/api/assistant/me')).expect(200);
    expect(res.body.profile.newAfterMin).toBe(240);
  });

  it('takes the shown choice from a multipart-style body and a locked flag', async () => {
    const res = await as(
      'mom',
      request(app).post('/api/assistant/talk').send({
        text: 'what do you know about me',
        locked: 'true',
        context: 'new',
        contextBy: 'tap',
      }),
    ).expect(200);
    expect(res.body.route.rule).toBe('locked');
    expect(res.body.context).toMatchObject({ mode: 'new', by: 'tap' });
  });
});
