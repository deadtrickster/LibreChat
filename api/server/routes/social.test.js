const express = require('express');
const request = require('supertest');

jest.mock('~/models', () => {
  const f = jest.requireActual('~/server/services/Social/testUtils');
  return {
    findUser: f.findUser,
    getUserById: f.getUserById,
    getConvo: f.getConvo,
    getFiles: jest.fn(async () => []),
    getMessages: jest.fn(async () => []),
    saveMessage: jest.fn(async (_ctx, message) => ({ ...message, _id: 'saved-oid' })),
  };
});

/* Guardianship lives in Mongo; here Alice guards Carol, the only child. */
let mockKids = {};
jest.mock('~/server/services/Assistant/family', () => ({
  kidsOf: async (id) => mockKids[String(id)] ?? [],
  isGuardianOf: async (g, k) => (mockKids[String(g)] ?? []).includes(String(k)),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => {
    const id = req.headers['x-test-user'];
    if (!id) {
      return res.status(401).json({ message: 'Unauthorized' });
    }
    req.user = { id, _id: id, role: req.headers['x-test-role'] ?? 'ADMIN' };
    next();
  },
}));

jest.mock('~/server/services/Collab', () => {
  const f = jest.requireActual('~/server/services/Social/testUtils');
  return {
    seatAdded: jest.fn(async () => undefined),
    seatRemoved: jest.fn(async () => undefined),
    admitHumanTurn: jest.fn(async () => ({ ok: true })),
    attachAuthors: jest.fn(async (messages) =>
      messages.map((message) => {
        const { user, ...rest } = message;
        return message.isCreatedByUser && user
          ? { ...rest, author: { id: user, kind: 'user', name: 'Author' } }
          : rest;
      }),
    ),
    publish: jest.fn(),
    resolveAccess: jest.fn(async (conversationId, userId) => {
      const owner = f.conversations.get(conversationId);
      if (!owner) {
        return { role: null, shared: false };
      }
      return {
        role: owner === userId ? 'owner' : 'member',
        ownerId: owner,
        ownerConvo: { user: owner, collabAuthors: [] },
        shared: true,
      };
    }),
  };
});

const Collab = require('~/server/services/Collab');
const models = require('~/models');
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

  test("a child's role neither sends nor answers; its guardian answers for it", async () => {
    mockKids = { [String(A)]: [String(C)] };
    const kid = (url, body) =>
      request(app).post(url).set('x-test-user', C).set('x-test-role', 'KID').send(body);
    await kid('/api/social/contacts/requests', { to: 'bob' }).expect(403);
    const sent = await as(B).post('/api/social/contacts/requests', { to: 'carol' }).expect(200);
    const seen = await request(app)
      .get('/api/social/contacts/requests')
      .set('x-test-user', C)
      .set('x-test-role', 'KID')
      .expect(200);
    expect(seen.body).toEqual({ incoming: [], outgoing: [] });
    await kid(`/api/social/contacts/requests/${sent.body.requestId}`, { accept: true }).expect(403);
    const guardian = await as(A).get('/api/social/contacts/requests').expect(200);
    expect(guardian.body.incoming).toEqual([
      expect.objectContaining({ requestId: sent.body.requestId, forKid: String(C) }),
    ]);
    await as(B)
      .post(`/api/social/contacts/requests/${sent.body.requestId}`, {
        accept: true,
        forKid: String(C),
      })
      .expect(403);
    await as(A)
      .post(`/api/social/contacts/requests/${sent.body.requestId}`, {
        accept: true,
        forKid: String(C),
      })
      .expect(200);
    mockKids = {};
  });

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

  describe('a typed @mention sent to the room', () => {
    const message = '/api/social/conversations/convo-1/messages';

    beforeEach(() => {
      jest.clearAllMocks();
      Collab.admitHumanTurn.mockResolvedValue({ ok: true });
      models.getMessages.mockResolvedValue([]);
    });

    test('the owner naming a contact posts one human-only message and brings him in', async () => {
      conversations.set('convo-1', A);
      await befriend(A, 'bob');

      const res = await as(A)
        .post(message, { text: '@Bob hi', messageId: 'm-1', parentMessageId: 'm-0' })
        .expect(200);

      expect(res.body.invited).toEqual([B]);
      expect(res.body.notices).toEqual([]);
      expect(res.body.message).toMatchObject({ messageId: 'm-1', text: '@Bob hi' });
      expect(Collab.seatAdded).toHaveBeenCalledWith('convo-1', A, [B]);
      expect(Collab.admitHumanTurn).toHaveBeenCalledWith({
        conversationId: 'convo-1',
        user: expect.objectContaining({ id: A }),
      });
      expect(models.saveMessage).toHaveBeenCalledTimes(1);
      expect(models.saveMessage.mock.calls[0][1]).toMatchObject({
        messageId: 'm-1',
        parentMessageId: 'm-0',
        conversationId: 'convo-1',
        isCreatedByUser: true,
        sender: 'User',
        text: '@Bob hi',
        user: A,
        metadata: { humanOnly: true },
      });
      expect(Collab.publish).toHaveBeenCalledWith('convo-1', {
        type: 'message',
        message: expect.objectContaining({ messageId: 'm-1' }),
      });

      const shared = await as(B).get('/api/social/conversations/shared').expect(200);
      expect(shared.body.map((row) => row.conversationId)).toContain('convo-1');
    });

    test('a member naming a contact who is not in the chat gets a note, nobody is added', async () => {
      conversations.set('convo-1', A);
      await befriend(A, 'bob');
      await befriend(B, 'carol');
      await as(A).post('/api/social/conversations/convo-1/members', { userId: B }).expect(200);
      Collab.seatAdded.mockClear();

      const res = await as(B).post(message, { text: '@Carol come here' }).expect(200);

      expect(res.body.invited).toEqual([]);
      expect(res.body.notices).toEqual([
        { code: 'only_owner_can_invite', userId: C, name: 'Carol' },
      ]);
      expect(Collab.seatAdded).not.toHaveBeenCalled();
      expect(models.saveMessage.mock.calls[0][1]).toMatchObject({
        user: B,
        text: '@Carol come here',
      });
      await as(C).get('/api/social/conversations/convo-1/members').expect(403);
    });

    test('naming someone already in the chat invites nobody and notes nothing', async () => {
      conversations.set('convo-1', A);
      await befriend(A, 'bob');
      await as(A).post('/api/social/conversations/convo-1/members', { userId: B }).expect(200);
      Collab.seatAdded.mockClear();

      const res = await as(A).post(message, { text: '@Bob куку' }).expect(200);

      expect(res.body.invited).toEqual([]);
      expect(res.body.notices).toEqual([]);
      expect(Collab.seatAdded).not.toHaveBeenCalled();
      expect(models.saveMessage).toHaveBeenCalledTimes(1);
    });

    test('a persona mention is left to the floor: the message is not marked human-only', async () => {
      conversations.set('convo-1', A);
      await befriend(A, 'bob');
      await as(A).post('/api/social/conversations/convo-1/members', { userId: B }).expect(200);
      const db = await Social.ensureSchema();
      await Social.ensureCollection('personas');
      await db.query(
        `UPSERT { _key: 'p-1' } INSERT { _key: 'p-1', name: 'Vega' } UPDATE {} IN personas`,
      );
      await db.collection('member_of').save({
        _from: 'personas/p-1',
        _to: 'conversations/convo-1',
        role: 'persona',
        addedBy: A,
        at: new Date().toISOString(),
      });

      const res = await as(A).post(message, { text: '@Vega how are you?' }).expect(200);

      expect(res.status).toBe(200);
      expect(models.saveMessage.mock.calls[0][1].metadata).toBeUndefined();

      await as(A).post(message, { text: '@Bob ты тут?' }).expect(200);
      expect(models.saveMessage.mock.calls[1][1]).toMatchObject({
        text: '@Bob ты тут?',
        metadata: { humanOnly: true },
      });
    });

    test('the parent defaults to the last message; empty, outsider and busy are refused', async () => {
      conversations.set('convo-1', A);
      await befriend(A, 'bob');
      models.getMessages.mockResolvedValueOnce([{ messageId: 'm-last', createdAt: '2026-01-01' }]);
      await as(A).post(message, { text: 'hi @Bob' }).expect(200);
      expect(models.saveMessage.mock.calls[0][1].parentMessageId).toBe('m-last');
      expect(models.saveMessage.mock.calls[0][1].messageId).toMatch(/^[\w-]{8,}$/);

      await as(A).post(message, { text: '   ' }).expect(400);
      await as(C).post(message, { text: '@Alice hi' }).expect(404);

      Collab.admitHumanTurn.mockResolvedValueOnce({
        ok: false,
        status: 409,
        body: { type: 'collab_busy', error: 'collab_busy' },
      });
      models.saveMessage.mockClear();
      const busy = await as(A).post(message, { text: 'later @Bob' });
      expect(busy.status).toBe(409);
      expect(busy.body.type).toBe('collab_busy');
      expect(models.saveMessage).not.toHaveBeenCalled();
    });
  });

  describe('a photo or a file sent to the room', () => {
    const message = '/api/social/conversations/convo-1/messages';
    const photo = {
      user: A,
      file_id: 'f-cat',
      filename: 'cat.png',
      filepath: `/images/${A}/f-cat__cat.png`,
      type: 'image/png',
      bytes: 2048,
      width: 640,
      height: 480,
      object: 'file',
    };

    beforeEach(async () => {
      jest.clearAllMocks();
      Collab.admitHumanTurn.mockResolvedValue({ ok: true });
      models.getMessages.mockResolvedValue([]);
      models.getFiles.mockResolvedValue([]);
      conversations.set('convo-1', A);
      await befriend(A, 'bob');
      await as(A).post('/api/social/conversations/convo-1/members', { userId: B }).expect(200);
    });

    test('a photo with no mention posts as one human message with its file, no turn', async () => {
      models.getFiles.mockResolvedValueOnce([photo]);

      const res = await as(A)
        .post(message, {
          text: '',
          messageId: 'm-photo',
          parentMessageId: 'm-0',
          files: [
            { file_id: 'f-cat', filepath: photo.filepath, filename: 'cat.png', type: 'image/png' },
          ],
        })
        .expect(200);

      expect(models.getFiles).toHaveBeenCalledWith({ file_id: { $in: ['f-cat'] }, user: A });
      expect(res.body.message).toMatchObject({
        messageId: 'm-photo',
        text: '',
        files: [
          expect.objectContaining({
            file_id: 'f-cat',
            filepath: photo.filepath,
            filename: 'cat.png',
            type: 'image/png',
            width: 640,
            height: 480,
          }),
        ],
      });
      const saved = models.saveMessage.mock.calls[0][1];
      expect(saved).toMatchObject({
        conversationId: 'convo-1',
        isCreatedByUser: true,
        sender: 'User',
        text: '',
        user: A,
        metadata: { humanOnly: true },
      });
      expect(saved.files).toEqual([
        expect.objectContaining({ file_id: 'f-cat', filepath: photo.filepath }),
      ]);
      expect(Collab.publish).toHaveBeenCalledWith('convo-1', {
        type: 'message',
        message: expect.objectContaining({
          messageId: 'm-photo',
          files: [expect.objectContaining({ file_id: 'f-cat' })],
        }),
      });
    });

    test('a caption rides the photo, and a member’s own file is saved under the member', async () => {
      models.getFiles.mockResolvedValueOnce([{ ...photo, user: B, file_id: 'f-kid' }]);
      await as(B)
        .post(message, {
          text: 'смотри, кот',
          messageId: 'm-kid',
          parentMessageId: 'm-photo',
          files: [{ file_id: 'f-kid', filepath: photo.filepath, type: 'image/png' }],
        })
        .expect(200);

      expect(models.getFiles).toHaveBeenCalledWith({ file_id: { $in: ['f-kid'] }, user: B });
      const saved = models.saveMessage.mock.calls[0][1];
      expect(saved).toMatchObject({ user: B, text: 'смотри, кот' });
      expect(saved.files).toEqual([expect.objectContaining({ file_id: 'f-kid' })]);
    });

    test('another person’s file id is dropped, and an empty post is then refused', async () => {
      models.getFiles.mockResolvedValue([{ ...photo, user: B }]);

      await as(A)
        .post(message, { text: '', files: [{ file_id: 'f-cat' }] })
        .expect(400);
      expect(models.saveMessage).not.toHaveBeenCalled();

      const res = await as(A)
        .post(message, { text: 'без картинки', files: [{ file_id: 'f-cat' }] })
        .expect(200);
      expect(res.body.message.files).toBeUndefined();
      expect(models.saveMessage.mock.calls[0][1].files).toBeUndefined();
    });

    test('a text-only post looks no files up and keeps its shape', async () => {
      const res = await as(A).post(message, { text: 'привет @Bob' }).expect(200);

      expect(models.getFiles).not.toHaveBeenCalled();
      expect(res.body.message.files).toBeUndefined();
      expect(models.saveMessage.mock.calls[0][1]).toMatchObject({
        text: 'привет @Bob',
        metadata: { humanOnly: true },
      });
    });
  });
});
