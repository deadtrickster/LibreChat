const express = require('express');
const request = require('supertest');

jest.mock('~/models', () => {
  const f = jest.requireActual('~/server/services/Social/testUtils');
  return { findUser: f.findUser, getUserById: f.getUserById, getConvo: f.getConvo };
});

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    const id = req.headers['x-test-user'];
    if (!id) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    req.user = { id, _id: id };
    next();
  },
}));

jest.mock('~/server/services/Collab', () => ({
  seatAdded: jest.fn(async () => undefined),
  seatRemoved: jest.fn(async () => undefined),
}));

const Collab = require('~/server/services/Collab');
const fixtures = require('~/server/services/Social/testUtils');
const Social = require('~/server/services/Social');
const social = require('./social');

const { users, conversations } = fixtures;
const A = users.alice._id;
const B = users.bob._id;
const C = users.carol._id;

const app = express();
app.use(express.json());
app.use('/api/social', social);

const as = (userId) => ({
  get: (url) => request(app).get(url).set('x-test-user', userId),
  post: (url, body) => request(app).post(url).set('x-test-user', userId).send(body),
  delete: (url) => request(app).delete(url).set('x-test-user', userId),
});

describe('/api/social without auth or graph', () => {
  const saved = process.env.ARANGO_URL;
  beforeEach(() => {
    delete process.env.ARANGO_URL;
    Social.resetConnection();
  });
  afterAll(() => {
    if (saved !== undefined) {
      process.env.ARANGO_URL = saved;
    }
  });

  test('401 without auth', async () => {
    const responses = await Promise.all([
      request(app).get('/api/social/contacts'),
      request(app).get('/api/social/enabled'),
      request(app).post('/api/social/conversations/c1/leave'),
    ]);
    expect(responses.map((res) => res.status)).toEqual([401, 401, 401]);
  });

  test('404 when the feature is off, and /enabled says so', async () => {
    const { body } = await as(A).get('/api/social/enabled').expect(200);
    expect(body).toEqual({ enabled: false });
    await as(A).get('/api/social/contacts').expect(404);
    await as(A).post('/api/social/contacts/requests', { to: 'bob' }).expect(404);
    await as(A).get('/api/social/conversations/shared').expect(404);
  });
});

const describeArango = fixtures.testUrl ? describe : describe.skip;

describeArango('/api/social with the graph', () => {
  let dropDatabase;

  beforeEach(() => {
    Social.resetConnection();
    dropDatabase = fixtures.useScratchDatabase();
    conversations.clear();
  });

  afterEach(async () => {
    Social.resetConnection();
    await dropDatabase();
  });

  async function befriend(from, toName) {
    const sent = await as(from).post('/api/social/contacts/requests', { to: toName }).expect(200);
    const target = users[toName]._id;
    await as(target)
      .post(`/api/social/contacts/requests/${sent.body.requestId}`, { accept: true })
      .expect(200);
  }

  test('contacts and requests round trip', async () => {
    const { body } = await as(A).get('/api/social/enabled').expect(200);
    expect(body).toEqual({ enabled: true });
    await as(A)
      .post('/api/social/contacts/requests', { to: 'bob', relation: 'family' })
      .expect(200);
    await as(A).post('/api/social/contacts/requests', { to: 'bob' }).expect(409);
    await as(A).post('/api/social/contacts/requests', {}).expect(400);
    const requests = await as(B).get('/api/social/contacts/requests').expect(200);
    expect(requests.body.incoming).toHaveLength(1);
    await as(B)
      .post(`/api/social/contacts/requests/${requests.body.incoming[0].requestId}`, {
        accept: true,
      })
      .expect(200);
    const contacts = await as(A).get('/api/social/contacts').expect(200);
    expect(contacts.body).toEqual([expect.objectContaining({ userId: B, relation: 'family' })]);
    await as(A).delete(`/api/social/contacts/${B}`).expect(200);
    await as(A).delete(`/api/social/contacts/${B}`).expect(404);
  });

  test('groups over REST, 403 for non-owner', async () => {
    await befriend(A, 'bob');
    const created = await as(A).post('/api/social/groups', { name: 'Family' }).expect(200);
    const { groupId } = created.body;
    await as(A).post(`/api/social/groups/${groupId}/members`, { userId: B }).expect(200);
    await as(C).post(`/api/social/groups/${groupId}/members`, { userId: B }).expect(403);
    await as(C).delete(`/api/social/groups/${groupId}`).expect(403);
    const groups = await as(A).get('/api/social/groups').expect(200);
    expect(groups.body).toEqual([{ groupId, name: 'Family', members: [B] }]);
    await as(A).delete(`/api/social/groups/${groupId}/members/${B}`).expect(200);
    await as(A).delete(`/api/social/groups/${groupId}`).expect(200);
  });

  test('conversation members: owner adds, others get 403', async () => {
    conversations.set('convo-1', A);
    await befriend(A, 'bob');
    await befriend(A, 'carol');

    await as(B).get('/api/social/conversations/convo-1/members').expect(403);
    await as(A).post('/api/social/conversations/convo-1/members', { userId: B }).expect(200);
    await as(A).post('/api/social/conversations/convo-1/members', {}).expect(400);
    await as(B).post('/api/social/conversations/convo-1/members', { userId: C }).expect(403);
    await as(B).delete(`/api/social/conversations/convo-1/members/${A}`).expect(403);

    const members = await as(B).get('/api/social/conversations/convo-1/members').expect(200);
    expect(members.body.map((m) => m.role).sort()).toEqual(['member', 'owner']);

    const shared = await as(B).get('/api/social/conversations/shared').expect(200);
    expect(shared.body).toEqual([
      expect.objectContaining({ conversationId: 'convo-1', owner: A, title: 'title of convo-1' }),
    ]);

    await as(B).post('/api/social/conversations/convo-1/leave').expect(200);
    expect(Collab.seatRemoved).toHaveBeenLastCalledWith('convo-1', B);
    await as(B).get('/api/social/conversations/convo-1/members').expect(403);
  });

  test('a group invite over REST adds every member', async () => {
    conversations.set('convo-1', A);
    await befriend(A, 'bob');
    await befriend(A, 'carol');
    const { body } = await as(A).post('/api/social/groups', { name: 'Team' }).expect(200);
    await as(A).post(`/api/social/groups/${body.groupId}/members`, { userId: B }).expect(200);
    await as(A).post(`/api/social/groups/${body.groupId}/members`, { userId: C }).expect(200);
    const added = await as(A)
      .post('/api/social/conversations/convo-1/members', { groupId: body.groupId })
      .expect(200);
    expect(added.body.added.sort()).toEqual([B, C].sort());
    expect(Collab.seatAdded).toHaveBeenLastCalledWith('convo-1', A, expect.arrayContaining([B, C]));
  });

  test('the owner of an unshared conversation sees only themselves', async () => {
    conversations.set('convo-9', A);
    const { body } = await as(A).get('/api/social/conversations/convo-9/members').expect(200);
    expect(body).toEqual([{ userId: A, role: 'owner' }]);
  });
});
