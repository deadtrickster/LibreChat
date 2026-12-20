const fixtures = require('./testUtils');
const Social = require('~/server/services/Social/db');
const MindMap = require('./index');

const ALICE = 'a00000000000000000000001';
const BOB = 'b00000000000000000000002';
const alice = { id: ALICE };

const describeArango = fixtures.testUrl ? describe : describe.skip;

describe('Mind map switched off', () => {
  const saved = process.env.ARANGO_URL;
  afterAll(() => {
    if (saved !== undefined) {
      process.env.ARANGO_URL = saved;
    }
  });

  test('isEnabled follows ARANGO_URL', () => {
    delete process.env.ARANGO_URL;
    expect(MindMap.isEnabled()).toBe(false);
    process.env.ARANGO_URL = 'http://arango.invalid:8529';
    expect(MindMap.isEnabled()).toBe(true);
  });
});

describeArango('Mind map graph', () => {
  let dropDatabase;
  let store;
  let summariser;
  let embedder;
  let service;

  const count = async (collection) => {
    const db = await Social.getDb();
    return (await db.collection(collection).count()).count;
  };

  beforeEach(() => {
    Social.resetConnection();
    dropDatabase = fixtures.useScratchDatabase();
    store = fixtures.createFixtureStore();
    summariser = fixtures.createCountingSummariser();
    embedder = fixtures.createCountingEmbedder();
    service = MindMap.createMindMap({ store, summariser, embedder });
    store.add(ALICE, {
      conversationId: 'c-k8s-1',
      title: 'Pods crash',
      topic: 'kubernetes',
      day: '2026-12-14',
    });
    store.add(ALICE, {
      conversationId: 'c-k8s-2',
      title: 'Ingress',
      topic: 'kubernetes',
      day: '2026-12-14',
    });
    store.add(ALICE, {
      conversationId: 'c-bread-1',
      title: 'Starter',
      topic: 'bread',
      day: '2026-12-14',
      turns: 12,
    });
    store.add(ALICE, {
      conversationId: 'c-bread-2',
      title: 'Hydration',
      topic: 'bread',
      day: '2026-12-14',
    });
    store.add(ALICE, {
      conversationId: 'c-guitar',
      title: 'Chords',
      topic: 'guitar',
      day: '2026-12-16',
    });
  });

  afterEach(async () => {
    Social.resetConnection();
    await dropDatabase();
  });

  const topicsOf = (graph) =>
    graph.nodes
      .filter((n) => n.type === 'topic')
      .map((topic) => ({
        label: topic.label,
        conversations: graph.edges
          .filter((e) => e.type === 'mentions' && e.source === topic.id && e.primary)
          .map((e) => e.target)
          .sort(),
      }))
      .sort((a, b) => (a.label < b.label ? -1 : 1));

  test('day graph is built from the conversations of that day', async () => {
    const graph = await service.getGraph(alice, 'day', '2026-12-14', { wait: true });

    expect(graph.status).toBe('ready');
    expect(graph.period).toMatchObject({ kind: 'day', id: '2026-12-14' });
    expect(topicsOf(graph)).toEqual([
      { label: 'Topic of Pods crash + Ingress', conversations: ['conv:c-k8s-1', 'conv:c-k8s-2'] },
      {
        label: 'Topic of Starter + Hydration',
        conversations: ['conv:c-bread-1', 'conv:c-bread-2'],
      },
    ]);
    const conversations = graph.nodes.filter((n) => n.type === 'conversation');
    expect(conversations.map((n) => n.conversationId).sort()).toEqual([
      'c-bread-1',
      'c-bread-2',
      'c-k8s-1',
      'c-k8s-2',
    ]);
    expect(conversations.find((n) => n.conversationId === 'c-bread-1')).toMatchObject({
      label: 'Starter',
      summary: 'about bread',
      turnCount: 12,
    });
    expect(graph.edges.filter((e) => e.type === 'covers')).toHaveLength(2);
    expect(summariser.calls.summarise.sort()).toEqual([
      'c-bread-1',
      'c-bread-2',
      'c-k8s-1',
      'c-k8s-2',
    ]);
    expect(summariser.calls.nameTopics).toEqual([2]);
    expect(embedder.calls).toEqual([4]);
  });

  test('rerun is idempotent: no model calls, same graph, same rows', async () => {
    const first = await service.getGraph(alice, 'day', '2026-12-14', { wait: true });
    const rows = await Promise.all(
      ['topics', 'conv_summaries', 'covers', 'mentions', 'related', 'periods'].map(count),
    );

    const again = await service.getGraph(alice, 'day', '2026-12-14', { wait: true });
    await service.buildPeriod(alice, 'day', '2026-12-14', { force: true });
    const forced = await service.getGraph(alice, 'day', '2026-12-14');

    expect(again.nodes).toEqual(first.nodes);
    expect(forced.nodes).toEqual(first.nodes);
    expect(
      await Promise.all(
        ['topics', 'conv_summaries', 'covers', 'mentions', 'related', 'periods'].map(count),
      ),
    ).toEqual(rows);
    expect(summariser.calls.summarise).toHaveLength(4);
    expect(summariser.calls.nameTopics).toEqual([2]);
    expect(embedder.calls).toEqual([4]);
  });

  test('a changed conversation is summarised again, the rest are reused', async () => {
    await service.getGraph(alice, 'day', '2026-12-14', { wait: true });
    const moved = store.convs.find((c) => c.conversationId === 'c-k8s-2');
    moved.topic = 'bread';
    moved.updatedAt = new Date('2026-12-14T18:00:00Z');

    const stale = await service.getGraph(alice, 'day', '2026-12-14');
    expect(stale.status).toBe('building');
    const graph = await service.getGraph(alice, 'day', '2026-12-14', { wait: true });

    expect(summariser.calls.summarise).toEqual(expect.arrayContaining(['c-k8s-2']));
    expect(summariser.calls.summarise).toHaveLength(5);
    expect(embedder.calls).toEqual([4, 1]);
    expect(summariser.calls.nameTopics).toEqual([2, 1]);
    expect(topicsOf(graph).map((t) => t.conversations)).toEqual(
      expect.arrayContaining([
        ['conv:c-bread-1', 'conv:c-bread-2', 'conv:c-k8s-2'],
        ['conv:c-k8s-1'],
      ]),
    );
    expect(topicsOf(graph).find((t) => t.conversations.length === 1).label).toBe('Pods crash');
    expect(await count('topics')).toBe(2);
  });

  test('week rolls up its days without summarising again', async () => {
    await service.getGraph(alice, 'day', '2026-12-14', { wait: true });
    const week = await service.getGraph(alice, 'week', '2026-12-17', { wait: true });

    expect(week.period).toMatchObject({ kind: 'week', id: '2026-W51' });
    expect(week.period.days).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20',
    ]);
    expect(week.days).toHaveLength(7);
    expect(week.days.find((d) => d.date === '2026-12-14').conversations).toBe(4);
    expect(week.days.find((d) => d.date === '2026-12-16').conversations).toBe(1);
    expect(week.nodes.filter((n) => n.type === 'conversation')).toHaveLength(5);
    expect(topicsOf(week).map((t) => t.label)).toEqual(
      expect.arrayContaining(['Topic of Starter + Hydration', 'Chords']),
    );
    expect(summariser.calls.summarise).toHaveLength(5);
    expect(summariser.calls.nameTopics).toEqual([2]);
    expect(await count('rolls_up')).toBe(7);

    const again = await service.getGraph(alice, 'week', '2026-12-20', { wait: true });
    expect(again.nodes).toEqual(week.nodes);
    expect(await count('rolls_up')).toBe(7);
  });

  test('graphs are per owner', async () => {
    store.add(BOB, {
      conversationId: 'c-bob',
      title: 'Bob taxes',
      topic: 'taxes',
      day: '2026-12-14',
    });
    await service.getGraph(alice, 'day', '2026-12-14', { wait: true });
    const bob = await service.getGraph({ id: BOB }, 'day', '2026-12-14', { wait: true });

    expect(bob.nodes.filter((n) => n.type === 'conversation').map((n) => n.conversationId)).toEqual(
      ['c-bob'],
    );
  });

  test('an empty day is empty, and bad input is a 400', async () => {
    const empty = await service.getGraph(alice, 'day', '2026-12-01', { wait: true });
    expect(empty.status).toBe('empty');
    expect(empty.nodes.filter((n) => n.type !== 'period')).toEqual([]);
    await expect(service.getGraph(alice, 'month', '2026-12-01')).rejects.toMatchObject({
      status: 400,
    });
    await expect(service.getGraph(alice, 'day', '2026-13-01')).rejects.toMatchObject({
      status: 400,
    });
  });
});
