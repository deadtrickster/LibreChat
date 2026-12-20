const express = require('express');
const request = require('supertest');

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

const fixtures = require('~/server/services/MindMap/testUtils');
const Social = require('~/server/services/Social/db');
const MindMap = require('~/server/services/MindMap');
const mindmap = require('./mindmap');

const ALICE = 'a00000000000000000000001';

const app = express();
app.use(express.json());
app.use('/api/mindmap', mindmap);

const get = (url, user = ALICE) => request(app).get(url).set('x-test-user', user);

describe('/api/mindmap without auth or graph', () => {
  const saved = process.env.ARANGO_URL;
  beforeEach(() => {
    delete process.env.ARANGO_URL;
  });
  afterAll(() => {
    if (saved !== undefined) {
      process.env.ARANGO_URL = saved;
    }
  });

  test('401 without auth', async () => {
    const res = await request(app).get('/api/mindmap/day/2026-12-14');
    expect(res.status).toBe(401);
  });

  test('404 when the feature is off, and /enabled says so', async () => {
    expect((await get('/api/mindmap/day/2026-12-14')).status).toBe(404);
    expect((await get('/api/mindmap/enabled')).body).toEqual({ enabled: false });
  });
});

(fixtures.testUrl ? describe : describe.skip)('/api/mindmap with a graph', () => {
  let dropDatabase;

  beforeAll(() => {
    Social.resetConnection();
    dropDatabase = fixtures.useScratchDatabase();
    const store = fixtures.createFixtureStore();
    store.add(ALICE, {
      conversationId: 'c-1',
      title: 'Pods',
      topic: 'kubernetes',
      day: '2026-12-14',
    });
    store.add(ALICE, {
      conversationId: 'c-2',
      title: 'Ingress',
      topic: 'kubernetes',
      day: '2026-12-14',
    });
    const service = MindMap.createMindMap({
      store,
      summariser: fixtures.createCountingSummariser(),
      embedder: fixtures.createCountingEmbedder(),
    });
    jest.spyOn(MindMap, 'getService').mockReturnValue(service);
  });

  afterAll(async () => {
    Social.resetConnection();
    await dropDatabase();
  });

  test('returns topic and conversation nodes that link to the chats', async () => {
    const res = await get('/api/mindmap/day/2026-12-14?wait=1');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    const conversations = res.body.nodes.filter((n) => n.type === 'conversation');
    expect(conversations.map((n) => n.conversationId).sort()).toEqual(['c-1', 'c-2']);
    expect(res.body.nodes.filter((n) => n.type === 'topic')).toEqual([
      expect.objectContaining({ label: 'Topic of Pods + Ingress', summary: expect.any(String) }),
    ]);
    expect(res.body.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'mentions',
          target: 'conv:c-1',
          weight: expect.any(Number),
        }),
      ]),
    );
  });

  test('another user gets an empty map of the same day', async () => {
    const res = await get('/api/mindmap/day/2026-12-14?wait=1', 'b00000000000000000000002');
    expect(res.body.status).toBe('empty');
  });

  test('400 for a bad period', async () => {
    expect((await get('/api/mindmap/month/2026-12-14')).status).toBe(400);
    expect((await get('/api/mindmap/day/yesterday')).status).toBe(400);
  });
});
