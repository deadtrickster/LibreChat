/**
 * The selection store over its route: one list per (user, conversation), a rev that grows on
 * each write, malformed lists refused, a stranger's conversation hidden, and each write
 * announced on the live stream without its entries (S10, S11).
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = { id, _id: id };
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = { endpoints: { custom: [] } };
  next();
});

jest.mock('~/server/services/Collab', () => ({
  ...jest.requireActual('~/server/services/Collab'),
  enabled: jest.fn(() => true),
  listMembers: jest.fn(async () => []),
}));

const Collab = require('~/server/services/Collab');
const Selection = require('~/server/services/Selection');
const selection = require('./selection');

const ALEX = new mongoose.Types.ObjectId().toString();
const SAM = new mongoose.Types.ObjectId().toString();
const CONVO = '1a2b3c4d-0000-4000-8000-000000000020';

const node = (path, label) => ({
  ref: {
    type: 'mermaid',
    container: { message: 'msg-1', part: 0, block: 0 },
    version: 1,
    path,
  },
  kind: 'node',
  label,
});

let mongo;
let app;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  app = express();
  app.use(express.json());
  app.use('/api/selection', selection);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.connection.db.collection('selections').deleteMany({});
  await mongoose.models.Conversation.deleteMany({});
  await mongoose.models.Conversation.create({
    conversationId: CONVO,
    user: ALEX,
    endpoint: 'openAI',
    title: 'flow',
  });
});

const as = (user) => ({
  get: () => request(app).get(`/api/selection/${CONVO}`).set('x-test-user', user),
  put: (body) => request(app).put(`/api/selection/${CONVO}`).set('x-test-user', user).send(body),
  del: () => request(app).delete(`/api/selection/${CONVO}`).set('x-test-user', user),
});

test('an empty selection reads as rev 0', async () => {
  const res = await as(ALEX).get();
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ v: 1, rev: 0, entries: [] });
});

test('a write replaces the list and bumps the rev; a clear keeps the rev growing', async () => {
  const one = await as(ALEX).put({ entries: [node('node/B', 'Check password')] });
  expect(one.status).toBe(200);
  expect(one.body.rev).toBe(1);
  expect(one.body.entries[0].ref.path).toBe('node/B');

  const two = await as(ALEX).put({
    entries: [node('node/A', 'Login'), node('node/C', 'Home')],
  });
  expect(two.body.rev).toBe(2);
  expect((await as(ALEX).get()).body.entries.map((e) => e.ref.path)).toEqual(['node/A', 'node/C']);

  const cleared = await as(ALEX).del();
  expect(cleared.body).toEqual({ v: 1, rev: 3, entries: [] });
});

test('a stale entry is kept as stale', async () => {
  await as(ALEX).put({ entries: [{ ...node('node/Gone', 'Old step'), stale: true }] });
  const read = await Selection.getSelection(ALEX, CONVO);
  expect(read.entries[0].stale).toBe(true);
});

test('a malformed list is refused and the stored one is unchanged', async () => {
  await as(ALEX).put({ entries: [node('node/B', 'Check password')] });
  const bad = await as(ALEX).put({ entries: [{ ...node('node/X', 'x'), kind: 'blob' }] });
  expect(bad.status).toBe(400);
  const noList = await as(ALEX).put({ items: [] });
  expect(noList.status).toBe(400);
  expect((await as(ALEX).get()).body.rev).toBe(1);
});

test('a list over the byte cap is refused', async () => {
  const big = Array.from({ length: 200 }, (_, i) => ({
    ...node(`node/N${i}`, 'x'.repeat(200)),
    ref: {
      ...node(`node/N${i}`, '').ref,
      selector: { type: 'SvgSelector', value: 'p'.repeat(3000) },
    },
  }));
  const res = await as(ALEX).put({ entries: big });
  expect(res.status).toBe(413);
});

test('someone who cannot open the conversation sees nothing', async () => {
  await as(ALEX).put({ entries: [node('node/B', 'Check password')] });
  expect((await as(SAM).get()).status).toBe(404);
  expect((await as(SAM).put({ entries: [] })).status).toBe(404);
});

test('a write is announced with the writer and rev, not the entries', async () => {
  const heard = [];
  const off = Collab.subscribe(CONVO, (event) => heard.push(event));
  try {
    await as(ALEX).put({ entries: [node('node/B', 'Check password')] });
    await as(ALEX).del();
  } finally {
    off();
  }
  expect(heard.map((e) => [e.type, e.userId, e.rev])).toEqual([
    ['selection', ALEX, 1],
    ['selection', ALEX, 2],
  ]);
  expect(heard[0].entries).toBeUndefined();
});

describe('the versions of an edited diagram over the route (S12)', () => {
  const MESSAGE = 'msg-diagram';
  beforeEach(async () => {
    await mongoose.models.Message.deleteMany({});
    await mongoose.models.Message.create({
      messageId: MESSAGE,
      conversationId: CONVO,
      user: ALEX,
      isCreatedByUser: false,
      text: '```mermaid\ngraph TD\n  A --> B\n```',
      metadata: {
        mermaidVersions: {
          '0:0': {
            versions: [
              {
                text: 'graph TD\n  A --> B\n  style B fill:red',
                by: 'model',
                from: 1,
                changed: ['node/B'],
              },
            ],
          },
        },
      },
    });
  });

  test('reads the versions back, and a stranger cannot', async () => {
    const res = await request(app)
      .get(`/api/selection/${CONVO}/content/${MESSAGE}`)
      .set('x-test-user', ALEX);
    expect(res.status).toBe(200);
    expect(res.body.metadata.mermaidVersions['0:0'].versions).toHaveLength(1);
    const missing = await request(app)
      .get(`/api/selection/${CONVO}/content/nope`)
      .set('x-test-user', ALEX);
    expect(missing.status).toBe(404);
    const stranger = await request(app)
      .get(`/api/selection/${CONVO}/content/${MESSAGE}`)
      .set('x-test-user', SAM);
    expect(stranger.status).toBe(404);
  });

  test('Restore copies v1 forward as v3, and refuses a version that is not older', async () => {
    const target = `mermaid:m:${MESSAGE}:0:0`;
    const res = await request(app)
      .post(`/api/selection/${CONVO}/restore`)
      .set('x-test-user', ALEX)
      .send({ target, version: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ target, version: 3, restoredFrom: 1 });
    const stored = await mongoose.models.Message.findOne({ messageId: MESSAGE }).lean();
    const versions = stored.metadata.mermaidVersions['0:0'].versions;
    expect(versions[1]).toMatchObject({
      text: 'graph TD\n  A --> B',
      by: 'person',
      restoredFrom: 1,
    });
    const again = await request(app)
      .post(`/api/selection/${CONVO}/restore`)
      .set('x-test-user', ALEX)
      .send({ target, version: 3 });
    expect(again.status).toBe(400);
  });
});

test('askEdits is set on its own route, read back with the selection, and leaves the rev', async () => {
  const before = (await as(ALEX).get()).body.rev;
  const on = await request(app)
    .put(`/api/selection/${CONVO}/settings`)
    .set('x-test-user', ALEX)
    .send({ askEdits: true });
  expect(on.status).toBe(200);
  expect(on.body).toMatchObject({ askEdits: true, rev: before });
  expect((await as(ALEX).get()).body.askEdits).toBe(true);
  const bad = await request(app)
    .put(`/api/selection/${CONVO}/settings`)
    .set('x-test-user', ALEX)
    .send({ askEdits: 'yes' });
  expect(bad.status).toBe(400);
  const off = await request(app)
    .put(`/api/selection/${CONVO}/settings`)
    .set('x-test-user', ALEX)
    .send({ askEdits: false });
  expect(off.body.askEdits).toBeUndefined();
});
