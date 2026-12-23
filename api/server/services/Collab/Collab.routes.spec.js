const http = require('http');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Constants } = require('librechat-data-provider');

const mockMembers = new Map();
const mockUsers = {};
/** A graph that cannot be read: the member list throws instead of answering. */
const mockGraph = { broken: false };

jest.mock('~/server/services/Social', () => {
  class SocialError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }
  const membersOf = (conversationId) => mockMembers.get(conversationId) ?? [];
  return {
    SocialError,
    isEnabled: () => true,
    listMembers: async (conversationId) => {
      if (mockGraph.broken) {
        throw new Error('graph down');
      }
      return membersOf(conversationId);
    },
    isMember: async (conversationId, userId) =>
      membersOf(conversationId).some((m) => String(m.userId) === String(userId)),
    listContacts: async () => [],
    addMember: jest.fn(),
    leave: jest.fn(),
    removeMember: jest.fn(),
  };
});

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
const db = require('~/models');
const { GenerationJobManager } = require('@librechat/api');
const BaseClient = require('~/app/clients/BaseClient');
const Collab = require('./index');

const owner = new mongoose.Types.ObjectId().toString();
const member = new mongoose.Types.ObjectId().toString();
const outsider = new mongoose.Types.ObjectId().toString();
Object.assign(mockUsers, {
  owner: { id: owner, name: 'Dad', username: 'dad', role: 'USER' },
  member: { id: member, name: 'Son', username: 'son', role: 'USER' },
  outsider: { id: outsider, name: 'Eve', username: 'eve', role: 'USER' },
});

const shared = 'c0ffee00-0000-4000-8000-000000000001';
const other = 'c0ffee00-0000-4000-8000-000000000002';

const setMembers = (ids) =>
  mockMembers.set(shared, [
    { userId: owner, role: 'owner' },
    ...ids.map((userId) => ({ userId, role: 'member' })),
  ]);

const app = express();
app.use(express.json());
app.use('/api/messages', require('~/server/routes/messages'));
app.use('/api/convos', require('~/server/routes/convos'));
app.use('/api/social', require('~/server/routes/social'));

/* The chat route's admission chain without the agent run behind it. */
const validateConvoAccess = require('~/server/middleware/validate/convoAccess');
const guardCollabTurn = require('~/server/middleware/validate/collabTurn');
const { fileAccess } = require('~/server/middleware/accessResources/fileAccess');
app.post(
  '/turn',
  (req, _res, next) => {
    req.user = mockUsers[req.headers['x-user']];
    next();
  },
  validateConvoAccess,
  guardCollabTurn,
  (req, res) => res.json({ collab: req.collab ?? null, seat: req.resolvedConversation?.user }),
);
app.get(
  '/file/:file_id',
  (req, _res, next) => {
    req.user = mockUsers[req.headers['x-user']];
    next();
  },
  fileAccess,
  (req, res) => res.json({ file_id: req.fileAccess.file.file_id }),
);

/** A refused turn never reaches the handler; the refusal is LibreChat's denial frame. */
async function expectTurnDenied(user, conversationId) {
  const res = await request(app).post('/turn').set('x-user', user).send({ conversationId });
  expect(res.status).not.toBe(500);
  expect(res.body?.collab).toBeUndefined();
  expect(res.text).toMatch(/not authorized/);
}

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
  const { User, Conversation, Message, File } = mongoose.models;
  await User.create([
    { _id: owner, name: 'Dad', username: 'dad', email: 'dad@example.com' },
    { _id: member, name: 'Son', username: 'son', email: 'son@example.com' },
    { _id: outsider, name: 'Eve', username: 'eve', email: 'eve@example.com' },
  ]);
  await Conversation.create([
    /* `always`: these cases are the shared-chat behavior written before the shared "AI
       replies" setting, whose default for two people is `mentions`. */
    {
      conversationId: shared,
      user: owner,
      title: 'Homework',
      endpoint: 'agents',
      collabReplies: 'always',
    },
    { conversationId: other, user: owner, title: 'Private', endpoint: 'agents' },
  ]);
  await Message.create([
    {
      messageId: 'q1',
      parentMessageId: Constants.NO_PARENT,
      conversationId: shared,
      user: owner,
      isCreatedByUser: true,
      sender: 'User',
      text: 'What is 2+2?',
    },
    {
      messageId: 'a1',
      parentMessageId: 'q1',
      conversationId: shared,
      user: owner,
      isCreatedByUser: false,
      sender: 'Tutor',
      text: '4',
    },
    {
      messageId: 'q2',
      parentMessageId: 'a1',
      conversationId: shared,
      user: member,
      isCreatedByUser: true,
      sender: 'User',
      text: 'And 3+3?',
    },
    {
      messageId: 'p1',
      parentMessageId: Constants.NO_PARENT,
      conversationId: other,
      user: owner,
      isCreatedByUser: true,
      text: 'private',
    },
  ]);
  await File.create([
    {
      user: owner,
      file_id: 'f-shared',
      conversationId: shared,
      filename: 'a.png',
      filepath: '/images/a.png',
      type: 'image/png',
      bytes: 1,
      object: 'file',
    },
    {
      user: owner,
      file_id: 'f-other',
      conversationId: other,
      filename: 'b.png',
      filepath: '/images/b.png',
      type: 'image/png',
      bytes: 1,
      object: 'file',
    },
  ]);
  setMembers([member]);
  mockGraph.broken = false;
});

describe('access matrix', () => {
  it('a member reads every participant’s messages with their authors', async () => {
    const res = await request(app).get(`/api/messages/${shared}`).set('x-user', 'member');
    expect(res.status).toBe(200);
    expect(res.body.map((m) => m.messageId).sort()).toEqual(['a1', 'q1', 'q2']);
    const byId = Object.fromEntries(res.body.map((m) => [m.messageId, m]));
    expect(byId.q1.author).toMatchObject({ id: owner, name: 'Dad' });
    expect(byId.q2.author).toMatchObject({ id: member, name: 'Son' });
    expect(byId.a1.author).toBeUndefined();
    expect(byId.q1.user).toBeUndefined();
  });

  it('a member gets nothing from the owner’s other conversations', async () => {
    expect((await request(app).get(`/api/messages/${other}`).set('x-user', 'member')).status).toBe(
      404,
    );
    expect((await request(app).get(`/api/convos/${other}`).set('x-user', 'member')).status).toBe(
      404,
    );
    await expectTurnDenied('member', other);
    expect((await request(app).get('/file/f-other').set('x-user', 'member')).status).toBe(403);
  });

  it('an outsider is refused on the shared conversation', async () => {
    expect(
      (await request(app).get(`/api/messages/${shared}`).set('x-user', 'outsider')).status,
    ).toBe(404);
    await expectTurnDenied('outsider', shared);
    expect((await request(app).get('/file/f-shared').set('x-user', 'outsider')).status).toBe(403);
  });

  it('a member opens the conversation, posts into it and reads its files', async () => {
    const convo = await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    expect(convo.status).toBe(200);
    expect(convo.body).toMatchObject({ conversationId: shared, title: 'Homework' });
    expect(convo.body.collabOwner).toBe(owner);

    const turn = await request(app)
      .post('/turn')
      .set('x-user', 'member')
      .send({ conversationId: shared });
    expect(turn.status).toBe(200);
    expect(turn.body).toMatchObject({
      collab: { role: 'member', ownerId: owner, conversationId: shared },
      seat: member,
    });
    expect(turn.body.collab.authorIds.sort()).toEqual([owner, member].sort());
    expect((await request(app).get('/file/f-shared').set('x-user', 'member')).status).toBe(200);
  });

  it('the owner sees the member’s messages once the conversation is shared', async () => {
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    const res = await request(app).get(`/api/messages/${shared}`).set('x-user', 'owner');
    expect(res.body.map((m) => m.messageId).sort()).toEqual(['a1', 'q1', 'q2']);
    const turn = await request(app).post('/turn').set('x-user', 'owner').send({
      conversationId: shared,
    });
    expect(turn.body.collab).toMatchObject({ role: 'owner', ownerId: owner });
  });

  it('rows other users wrote under the conversation id stay out of the history', async () => {
    await mongoose.models.Message.create({
      messageId: 'junk',
      parentMessageId: 'q2',
      conversationId: shared,
      user: outsider,
      isCreatedByUser: true,
      text: 'injected',
    });
    const res = await request(app).get(`/api/messages/${shared}`).set('x-user', 'member');
    expect(res.body.map((m) => m.messageId).sort()).toEqual(['a1', 'q1', 'q2']);
  });

  it('removing a member cuts every route on the next request', async () => {
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    setMembers([]);
    expect((await request(app).get(`/api/messages/${shared}`).set('x-user', 'member')).status).toBe(
      404,
    );
    await expectTurnDenied('member', shared);
    expect((await request(app).get('/file/f-shared').set('x-user', 'member')).status).toBe(403);
    expect((await request(app).get(`/api/convos/${shared}`).set('x-user', 'member')).status).toBe(
      404,
    );
    expect(
      await mongoose.models.Conversation.exists({ conversationId: shared, user: member }),
    ).toBeNull();
  });

  it('a member deleting the conversation leaves it and keeps the history whole', async () => {
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    const res = await request(app)
      .delete('/api/convos')
      .set('x-user', 'member')
      .send({ arg: { conversationId: shared } });
    expect(res.status).toBe(201);
    expect(await mongoose.models.Message.exists({ messageId: 'q2' })).not.toBeNull();
    expect(
      await mongoose.models.Conversation.exists({ conversationId: shared, user: owner }),
    ).not.toBeNull();
  });

  it('fork and share links are refused for shared conversations', async () => {
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    const fork = await request(app)
      .post('/api/convos/fork')
      .set('x-user', 'owner')
      .send({ conversationId: shared, messageId: 'q2' });
    expect(fork.status).toBe(409);
  });
});

describe('concurrency', () => {
  it('rejects a member’s post while the owner’s turn generates', async () => {
    jest
      .spyOn(GenerationJobManager, 'getJob')
      .mockResolvedValue({ status: 'running', metadata: { userId: owner } });
    const res = await request(app).post('/turn').set('x-user', 'member').send({
      conversationId: shared,
    });
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('collab_busy');
  });

  it('refuses continuing or editing another participant’s turn', async () => {
    const res = await request(app).post('/turn').set('x-user', 'member').send({
      conversationId: shared,
      isContinued: true,
      responseMessageId: 'a1',
    });
    expect(res.status).toBe(403);
    expect(res.body.type).toBe('collab_foreign_turn');
  });
});

describe('a refused turn leaves a line', () => {
  /** The refusal rows a participant reads, oldest first. */
  const refusedRows = async (user) => {
    const res = await request(app).get(`/api/messages/${shared}`).set('x-user', user);
    expect(res.status).toBe(200);
    return res.body.filter((m) => m.metadata?.collabSystem?.kind === 'refused');
  };

  it('a message the chat does not answer is refused, and both sides read why', async () => {
    await mongoose.models.Conversation.updateOne(
      { conversationId: shared, user: owner },
      { $set: { collabReplies: 'mentions' } },
    );
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    const res = await request(app)
      .post('/turn')
      .set('x-user', 'member')
      .send({ conversationId: shared, text: 'what is the answer?' });
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('collab_not_addressed');

    const saved = await mongoose.models.Message.findOne({
      'metadata.collabSystem.kind': 'refused',
    }).lean();
    /* The model never reads a refusal line: it is there for the people. */
    expect(saved.metadata.humanOnly).toBe(true);

    for (const who of ['owner', 'member']) {
      const [row] = await refusedRows(who);
      expect(row.metadata.collabSystem).toMatchObject({
        kind: 'refused',
        text: 'Son’s message was not sent: this chat answers only when the bot is mentioned.',
        by: { id: member, name: 'Son' },
      });
      expect(row.author).toMatchObject({ id: member, name: 'Son' });
    }
  });

  it('a turn refused while another generates leaves its line', async () => {
    jest
      .spyOn(GenerationJobManager, 'getJob')
      .mockResolvedValue({ status: 'running', metadata: { userId: owner } });
    const res = await request(app)
      .post('/turn')
      .set('x-user', 'member')
      .send({ conversationId: shared, text: 'are you there?' });
    expect(res.status).toBe(409);
    expect(res.body.type).toBe('collab_busy');
    const [row] = await refusedRows('owner');
    expect(row.metadata.collabSystem.text).toBe(
      'Son’s message was not sent: another turn was still generating.',
    );
  });

  it('continuing someone else’s reply leaves its line', async () => {
    const res = await request(app).post('/turn').set('x-user', 'member').send({
      conversationId: shared,
      isContinued: true,
      responseMessageId: 'a1',
    });
    expect(res.status).toBe(403);
    expect(res.body.type).toBe('collab_foreign_turn');
    const [row] = await refusedRows('owner');
    expect(row.metadata.collabSystem.text).toBe(
      'Son tried to change a turn someone else started; nothing was changed.',
    );
  });

  it('a turn from someone outside the chat is stored under the owner, who reads it', async () => {
    const res = await request(app)
      .post('/turn')
      .set('x-user', 'outsider')
      .send({ conversationId: shared, text: 'let me in' });
    expect(res.body?.collab).toBeUndefined();
    expect(res.text).toMatch(/not authorized/);
    const [row] = await refusedRows('owner');
    expect(row.metadata.collabSystem).toMatchObject({
      kind: 'refused',
      text: 'Eve’s message was not sent: they are not part of this chat.',
      by: { id: outsider, name: 'Eve' },
    });
    /* Stored under the owner: a shared history reads only its participants' rows. */
    const saved = await mongoose.models.Message.findOne({
      'metadata.collabSystem.kind': 'refused',
    }).lean();
    expect(String(saved.user)).toBe(owner);
  });

  it('a room post from someone outside the chat answers 404 and leaves its line', async () => {
    const res = await request(app)
      .post(`/api/social/conversations/${shared}/messages`)
      .set('x-user', 'outsider')
      .send({ text: 'hello everyone' });
    expect(res.status).toBe(404);
    const [row] = await refusedRows('owner');
    expect(row.metadata.collabSystem.text).toBe(
      'Eve is not part of this chat; their message was not sent.',
    );
  });

  it('a member list that cannot be read answers 503, not a refusal', async () => {
    /* Shared first: the seat is what makes this a shared chat the graph is asked about. */
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    mockGraph.broken = true;
    const turn = await request(app)
      .post('/turn')
      .set('x-user', 'member')
      .send({ conversationId: shared, text: 'hello' });
    expect(turn.status).toBe(503);
    expect(turn.body.type).toBe('collab_members_unavailable');
    const post = await request(app)
      .post(`/api/social/conversations/${shared}/messages`)
      .set('x-user', 'member')
      .send({ text: 'hello' });
    expect(post.status).toBe(503);
    expect(post.body.error).toBe(
      'This chat’s member list could not be read. Try again in a moment.',
    );
    mockGraph.broken = false;
    expect(await refusedRows('owner')).toEqual([]);
  });
});

describe('model context', () => {
  it('a member’s turn loads the whole shared history, owner rows included', async () => {
    const req = {
      user: mockUsers.member,
      collab: { conversationId: shared, authorIds: [owner, member] },
      branchLinks: {},
    };
    const client = Object.create(BaseClient.prototype);
    client.options = { req };
    client.user = member;
    client.addPreviousAttachments = (messages) => messages;
    const history = await client.loadHistory(shared, 'q2');
    expect(history.map((m) => m.messageId)).toEqual(['q1', 'a1', 'q2']);
    const authors = await Collab.getAuthors(history.map((m) => m.user));
    const formatted = history
      .filter((m) => m.isCreatedByUser)
      .map((m) =>
        Collab.prependAuthor({ role: 'user', content: m.text }, authors.get(String(m.user)).name),
      );
    expect(formatted.map((m) => m.content)).toEqual(['Dad: What is 2+2?', 'Son: And 3+3?']);
  });

  it('an unshared conversation keeps the caller-only read', async () => {
    const req = { user: mockUsers.member };
    const client = Object.create(BaseClient.prototype);
    client.options = { req };
    client.user = member;
    client.addPreviousAttachments = (messages) => messages;
    expect(await client.loadHistory(shared, 'q2')).toEqual([
      expect.objectContaining({ messageId: 'q2' }),
    ]);
  });
});

describe('live events', () => {
  it('delivers another participant’s typing to a member’s event stream', async () => {
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    const server = http.createServer(app).listen(0);
    const { port } = server.address();
    try {
      const received = await new Promise((resolve, reject) => {
        const chunks = [];
        const req = http.get(
          {
            port,
            path: `/api/convos/${shared}/events`,
            headers: { 'x-user': 'member' },
          },
          (res) => {
            res.setEncoding('utf8');
            res.on('data', async (chunk) => {
              chunks.push(chunk);
              const text = chunks.join('');
              if (text.includes('event: ready') && !text.includes('event: typing')) {
                await request(app).post(`/api/convos/${shared}/typing`).set('x-user', 'owner');
              }
              if (text.includes('event: typing')) {
                req.destroy();
                resolve(text);
              }
            });
          },
        );
        req.on('error', (error) => (error.code === 'ECONNRESET' ? null : reject(error)));
        setTimeout(() => reject(new Error('no event')), 5000);
      });
      const frame = received.split('event: typing\ndata: ')[1].split('\n')[0];
      expect(JSON.parse(frame).actor).toMatchObject({ kind: 'user', id: owner, name: 'Dad' });
    } finally {
      server.close();
    }
  });

  it('closes a removed member’s stream', async () => {
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member');
    const server = http.createServer(app).listen(0);
    const { port } = server.address();
    try {
      const text = await new Promise((resolve, reject) => {
        let body = '';
        http
          .get(
            { port, path: `/api/convos/${shared}/events`, headers: { 'x-user': 'member' } },
            (res) => {
              res.setEncoding('utf8');
              res.on('data', (chunk) => {
                body += chunk;
                if (chunk.includes('event: ready')) {
                  Collab.publish(shared, { type: 'member_removed', userId: member });
                }
              });
              res.on('end', () => resolve(body));
            },
          )
          .on('error', reject);
        setTimeout(() => reject(new Error('stream stayed open')), 5000);
      });
      expect(text).toContain('event: revoked');
    } finally {
      server.close();
    }
  });

  it('refuses the event stream to non-participants', async () => {
    const res = await request(app).get(`/api/convos/${other}/events`).set('x-user', 'member');
    expect(res.status).toBe(404);
  });

  it('lets the owner of an unshared conversation follow its own live messages', async () => {
    const server = http.createServer(app).listen(0);
    const { port } = server.address();
    try {
      const text = await new Promise((resolve, reject) => {
        let body = '';
        const req = http.get(
          { port, path: `/api/convos/${other}/events`, headers: { 'x-user': 'owner' } },
          (res) => {
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              body += chunk;
              if (chunk.includes('event: ready') && !body.includes('event: message')) {
                Collab.publish(other, {
                  type: 'message',
                  message: { messageId: 'm-letibot', text: 'card' },
                });
              }
              if (body.includes('event: message')) {
                req.destroy();
                resolve(body);
              }
            });
          },
        );
        req.on('error', (error) => (error.code === 'ECONNRESET' ? null : reject(error)));
        setTimeout(() => reject(new Error('no event')), 5000);
      });
      expect(text).toContain('event: message');
    } finally {
      server.close();
    }
  });
});

/** Opens a participant's live stream, waits for `ready` and hands the text reader over. */
async function withEvents(userId, run) {
  await Collab.markShared(shared, owner);
  const server = http.createServer(app).listen(0);
  const { port } = server.address();
  let body = '';
  let markReady;
  const ready = new Promise((resolve) => (markReady = resolve));
  const req = http.get(
    { port, path: `/api/convos/${shared}/events`, headers: { 'x-user': userId } },
    (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        markReady(new Error(`events answered ${res.statusCode}`));
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.includes('event: ready')) {
          markReady();
        }
      });
    },
  );
  try {
    const failure = await ready;
    if (failure instanceof Error) {
      throw failure;
    }
    await run(() => body);
  } finally {
    req.destroy();
    server.close();
  }
}

/** Polls the collected SSE text until `predicate` holds. */
async function waitFor(read, predicate, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (predicate(read())) {
      return read();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for the event: ${read().slice(-400)}`);
}

describe('live message events', () => {
  const messageEvents = (text) =>
    text
      .split('\n\n')
      .filter((frame) => frame.startsWith('event: message'))
      .map((frame) => JSON.parse(frame.split('data: ')[1]));

  it('a member’s human message, the assistant reply and a persona reply reach the owner', async () => {
    await withEvents('owner', async (read) => {
      await db.saveMessage(
        { userId: member },
        {
          messageId: 'h-member',
          parentMessageId: 'q2',
          conversationId: shared,
          user: member,
          isCreatedByUser: true,
          sender: 'User',
          text: 'from Alex',
        },
        { context: 'test - member message' },
      );
      await db.saveMessage(
        { userId: member },
        {
          messageId: 'a-member',
          parentMessageId: 'h-member',
          conversationId: shared,
          user: member,
          isCreatedByUser: false,
          sender: 'AI',
          text: 'the reply to his turn',
        },
        { context: 'test - member reply' },
      );
      await db.saveMessage(
        { userId: owner },
        {
          messageId: 'p-owner',
          parentMessageId: 'a-member',
          conversationId: shared,
          user: owner,
          isCreatedByUser: false,
          sender: 'Vega',
          text: 'a persona answer',
          metadata: { personaId: 'p1' },
        },
        { context: 'test - persona reply' },
      );
      const text = await waitFor(read, (body) =>
        ['h-member', 'a-member', 'p-owner'].every((id) => body.includes(`"messageId":"${id}"`)),
      );
      const events = messageEvents(text);
      const byId = Object.fromEntries(
        events.map((event) => [event.message.messageId, event.message]),
      );
      expect(byId['h-member']).toMatchObject({
        conversationId: shared,
        isCreatedByUser: true,
        text: 'from Alex',
        author: { id: member, name: 'Son', kind: 'user' },
      });
      expect(byId['h-member'].user).toBeUndefined();
      expect(byId['a-member']).toMatchObject({
        isCreatedByUser: false,
        text: 'the reply to his turn',
      });
      expect(byId['p-owner']).toMatchObject({ sender: 'Vega', text: 'a persona answer' });
    });
  });

  it('the owner’s human message, the assistant reply and a persona reply reach the member', async () => {
    await withEvents('member', async (read) => {
      await db.saveMessage(
        { userId: owner },
        {
          messageId: 'h-owner',
          parentMessageId: 'q2',
          conversationId: shared,
          user: owner,
          isCreatedByUser: true,
          sender: 'User',
          text: 'from Dad',
        },
        { context: 'test - owner message' },
      );
      await db.saveMessage(
        { userId: owner },
        {
          messageId: 'a-owner',
          parentMessageId: 'h-owner',
          conversationId: shared,
          user: owner,
          isCreatedByUser: false,
          sender: 'AI',
          text: 'the reply to his turn',
        },
        { context: 'test - owner reply' },
      );
      const text = await waitFor(read, (body) =>
        ['h-owner', 'a-owner'].every((id) => body.includes(`"messageId":"${id}"`)),
      );
      const events = messageEvents(text);
      const byId = Object.fromEntries(
        events.map((event) => [event.message.messageId, event.message]),
      );
      expect(byId['h-owner']).toMatchObject({
        text: 'from Dad',
        author: { id: owner, name: 'Dad' },
      });
      expect(byId['a-owner']).toMatchObject({ text: 'the reply to his turn' });
    });
  });

  it('a message saved outside any shared conversation is not announced there', async () => {
    await withEvents('owner', async (read) => {
      await db.saveMessage(
        { userId: owner },
        {
          messageId: 'h-other',
          parentMessageId: 'p1',
          conversationId: other,
          user: owner,
          isCreatedByUser: true,
          sender: 'User',
          text: 'private note',
        },
        { context: 'test - other conversation' },
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(read()).not.toContain('h-other');
    });
  });
});

describe('shared files', () => {
  const { File, Message } = mongoose.models;

  it('a member reads files attached to the shared chat, and nothing outside it', async () => {
    await File.create([
      {
        user: owner,
        file_id: 'f-gen',
        filename: 'gen.png',
        filepath: `/images/${owner}/gen.png`,
        type: 'image/png',
        bytes: 1,
        object: 'file',
      },
      {
        user: owner,
        file_id: 'f-up',
        filename: 'up.png',
        filepath: `/images/${owner}/f-up__up.png`,
        type: 'image/png',
        bytes: 1,
        object: 'file',
      },
    ]);
    await Message.create([
      {
        messageId: 'gen-msg',
        parentMessageId: 'q2',
        conversationId: shared,
        user: owner,
        isCreatedByUser: false,
        sender: 'AI',
        text: 'an image',
        attachments: [
          { file_id: 'f-gen', filename: 'gen.png', filepath: `/images/${owner}/gen.png` },
        ],
      },
      {
        messageId: 'up-msg',
        parentMessageId: 'gen-msg',
        conversationId: shared,
        user: owner,
        isCreatedByUser: true,
        sender: 'User',
        text: 'my upload',
        files: [
          {
            file_id: 'f-up',
            filename: 'up.png',
            filepath: `/images/${owner}/f-up__up.png`,
            type: 'image/png',
          },
        ],
      },
    ]);
    expect((await request(app).get('/file/f-gen').set('x-user', 'member')).status).toBe(200);
    expect((await request(app).get('/file/f-up').set('x-user', 'member')).status).toBe(200);
    expect((await request(app).get('/file/f-gen').set('x-user', 'outsider')).status).toBe(403);
    expect((await request(app).get('/file/f-up').set('x-user', 'outsider')).status).toBe(403);

    const history = await request(app).get(`/api/messages/${shared}`).set('x-user', 'member');
    expect(history.status).toBe(200);
    const gen = history.body.find((m) => m.messageId === 'gen-msg');
    expect(gen.attachments[0].filepath).toBe(`/images/${owner}/gen.png`);
    const up = history.body.find((m) => m.messageId === 'up-msg');
    expect(up.files[0].filepath).toBe(`/images/${owner}/f-up__up.png`);
  });

  it('an image path is readable for a shared chat only, and only under its author’s id', async () => {
    await Message.create([
      {
        messageId: 'img-shared',
        parentMessageId: 'q2',
        conversationId: shared,
        user: owner,
        isCreatedByUser: false,
        sender: 'AI',
        text: 'shared image',
        attachments: [{ file_id: 'f-gen', filepath: `/images/${owner}/gen.png` }],
      },
      {
        messageId: 'img-other',
        parentMessageId: 'p1',
        conversationId: other,
        user: owner,
        isCreatedByUser: false,
        sender: 'AI',
        text: 'private image',
        attachments: [{ file_id: 'f-priv', filepath: `/images/${owner}/private.png` }],
      },
    ]);
    const path = `/images/${owner}/gen.png`;
    expect(
      await Collab.sharedFileAccess({ userId: member, ownerId: owner, filepaths: [path] }),
    ).toMatchObject({ conversationId: shared, authorId: owner });
    expect(
      await Collab.sharedFileAccess({
        userId: member,
        ownerId: owner,
        filepaths: [`/images/${owner}/private.png`],
      }),
    ).toBeNull();
    expect(
      await Collab.sharedFileAccess({ userId: outsider, ownerId: owner, filepaths: [path] }),
    ).toBeNull();

    /** A member naming the owner’s path in a message of their own does not open it. */
    await Message.create({
      messageId: 'img-spoof',
      parentMessageId: 'img-shared',
      conversationId: shared,
      user: member,
      isCreatedByUser: true,
      sender: 'User',
      text: 'look',
      attachments: [{ file_id: 'f-spoof', filepath: `/images/${owner}/secret.png` }],
    });
    expect(
      await Collab.sharedFileAccess({
        userId: member,
        ownerId: owner,
        filepaths: [`/images/${owner}/secret.png`],
      }),
    ).toBeNull();
  });

  it('a persona’s image saved under the owner is readable by a member', async () => {
    await Message.create({
      messageId: 'persona-img',
      parentMessageId: 'q2',
      conversationId: shared,
      user: owner,
      isCreatedByUser: false,
      sender: 'Vega',
      text: 'here is a picture',
      metadata: { personaId: 'p1' },
      attachments: [{ file_id: 'f-persona', filepath: `/images/${owner}/persona.png` }],
    });
    expect(
      await Collab.sharedFileAccess({
        userId: member,
        ownerId: owner,
        filepaths: [`/images/${owner}/persona.png`],
      }),
    ).toMatchObject({ conversationId: shared, authorId: owner });
  });

  it('a photo posted to the room reaches everyone, and only them', async () => {
    const path = `/images/${member}/f-kid__kid.png`;
    await File.create({
      user: member,
      file_id: 'f-kid',
      filename: 'kid.png',
      filepath: path,
      type: 'image/png',
      bytes: 4,
      object: 'file',
      width: 32,
      height: 32,
    });
    /** The member opens the chat first: their seat and the shared marker exist. */
    await request(app).get(`/api/convos/${shared}`).set('x-user', 'member').expect(200);

    const posted = await request(app)
      .post(`/api/social/conversations/${shared}/messages`)
      .set('x-user', 'member')
      .send({
        text: '',
        messageId: 'm-photo',
        parentMessageId: 'q2',
        files: [{ file_id: 'f-kid', filepath: path, filename: 'kid.png', type: 'image/png' }],
      });
    expect(posted.status).toBe(200);
    expect(posted.body.message).toMatchObject({
      messageId: 'm-photo',
      text: '',
      files: [expect.objectContaining({ file_id: 'f-kid', filepath: path, type: 'image/png' })],
    });
    const saved = await Message.findOne({ messageId: 'm-photo' }).lean();
    expect(saved).toMatchObject({
      conversationId: shared,
      user: member,
      isCreatedByUser: true,
      text: '',
      metadata: { humanOnly: true },
    });
    expect(saved.files).toEqual([
      expect.objectContaining({ file_id: 'f-kid', filepath: path, type: 'image/png' }),
    ]);

    /** The owner downloads the member's file and opens its image path. */
    expect((await request(app).get('/file/f-kid').set('x-user', 'owner')).status).toBe(200);
    expect((await request(app).get('/file/f-kid').set('x-user', 'member')).status).toBe(200);
    expect((await request(app).get('/file/f-kid').set('x-user', 'outsider')).status).toBe(403);
    expect(
      await Collab.sharedFileAccess({ userId: owner, ownerId: member, filepaths: [path] }),
    ).toMatchObject({ conversationId: shared, authorId: member });
    expect(
      await Collab.sharedFileAccess({ userId: outsider, ownerId: member, filepaths: [path] }),
    ).toBeNull();

    /** And the post itself reaches the other participant live, with its file. */
    await withEvents('owner', async (read) => {
      await request(app)
        .post(`/api/social/conversations/${shared}/messages`)
        .set('x-user', 'member')
        .send({
          text: 'look',
          messageId: 'm-live-photo',
          parentMessageId: 'm-photo',
          files: [{ file_id: 'f-kid', filepath: path, type: 'image/png' }],
        })
        .expect(200);
      const body = await waitFor(read, (text) => text.includes('"messageId":"m-live-photo"'));
      expect(body).toContain(`"filepath":"${path}"`);
    });
  });
});
