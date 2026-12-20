const { clusterItems, buildTopics, cosine } = require('./cluster');
const { lexicalEmbedder, resolveEmbedder } = require('./embed');
const { periodFor } = require('./periods');
const { parseJson, transcript } = require('./summarise');

describe('topic clustering', () => {
  test('similar summaries share a topic, unrelated ones do not', async () => {
    const texts = {
      a: 'Kubernetes pods crash looping after the deployment rollout',
      b: 'Debugging a kubernetes deployment: pods stuck, rollout failed',
      c: 'Sourdough bread starter feeding schedule and hydration',
      d: 'Bread dough hydration for a sourdough loaf',
      e: 'Learning guitar barre chords',
    };
    const embedder = lexicalEmbedder();
    const vectors = await embedder.embed(Object.values(texts));
    const items = Object.keys(texts).map((id, i) => ({ id, embedding: vectors[i] }));

    expect(clusterItems(items, embedder.threshold)).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
  });

  test('clustering does not depend on input order', () => {
    const items = [
      { id: 'x', embedding: [1, 0.1, 0] },
      { id: 'y', embedding: [0.9, 0.2, 0] },
      { id: 'z', embedding: [0, 0, 1] },
    ];
    expect(clusterItems([...items].reverse(), 0.8)).toEqual(clusterItems(items, 0.8));
  });

  test('topics carry secondary mentions and related edges', () => {
    const items = [
      { id: 'a', embedding: [1, 0] },
      { id: 'b', embedding: [0.8, 0.6] },
      { id: 'c', embedding: [0, 1] },
    ];
    const groups = [['a'], ['b', 'c']];
    const { topics, related } = buildTopics(items, groups, {
      threshold: 0.75,
      relatedThreshold: 0.3,
    });
    expect(topics[0].mentions).toEqual([
      { id: 'a', primary: true, weight: 1 },
      { id: 'b', primary: false, weight: expect.any(Number) },
    ]);
    expect(related).toEqual([expect.objectContaining({ from: 0, to: 1 })]);
    expect(cosine([1, 0], [0, 1])).toBe(0);
  });
});

describe('periods and helpers', () => {
  test('ISO weeks run Monday to Sunday', () => {
    expect(periodFor('week', '2026-12-20')).toMatchObject({
      id: '2026-W51',
      days: expect.any(Array),
    });
    expect(periodFor('week', '2026-12-20').days[0]).toBe('2026-12-14');
    expect(periodFor('week', '2027-01-01').id).toBe('2026-W53');
    expect(periodFor('day', '2026-02-30')).toBeNull();
  });

  test('model replies with prose around the JSON still parse', () => {
    expect(parseJson('Sure!\n```json\n{"summary": "s", "keyPoints": []}\n```')).toEqual({
      summary: 's',
      keyPoints: [],
    });
    expect(parseJson('no json')).toBeNull();
  });

  test('long transcripts keep head and tail', () => {
    const messages = [
      { isCreatedByUser: true, text: 'first '.repeat(3000) },
      { isCreatedByUser: false, sender: 'GPT', text: 'last' },
    ];
    const out = transcript(messages, 1000);
    expect(out.length).toBeLessThan(1100);
    expect(out.startsWith('User: first')).toBe(true);
    expect(out.endsWith('GPT: last')).toBe(true);
  });

  test('embedder falls back to lexical and honours explicit endpoints', () => {
    expect(resolveEmbedder({}).id).toBe('lexical-512');
    expect(
      resolveEmbedder({
        MINDMAP_EMBEDDINGS_URL: 'http://embed.invalid/v1',
        MINDMAP_EMBEDDINGS_MODEL: 'm',
      }).id,
    ).toBe('openai:m');
    expect(
      resolveEmbedder({ RAG_OPENAI_BASEURL: 'http://rag.invalid/v1', EMBEDDINGS_MODEL: 'e' }).id,
    ).toBe('openai:e');
    expect(resolveEmbedder({ OPENAI_API_KEY: 'k' }).id).toBe('lexical-512');
  });
});
