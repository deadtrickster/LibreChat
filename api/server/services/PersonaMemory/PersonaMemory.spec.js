jest.mock('./store', () => {
  const actual = jest.requireActual('./store');
  return {
    ...actual,
    remember: jest.fn(),
    recall: jest.fn(),
    forget: jest.fn(),
    aboutPerson: jest.fn(),
  };
});

const store = require('./store');
const { setDb } = require('./connection');
const {
  memoryToolDefinitions,
  executeMemoryTool,
  memoryTools,
  MEMORY_TOOL_NAMES,
} = require('./tools');
const { buildMemoryContext } = require('./context');

const participants = [
  { id: 'u1', kind: 'user', name: 'Ilya' },
  { id: 'u2', kind: 'user', name: 'Mark' },
  { id: 'p9', kind: 'persona', name: 'Glitch' },
  { id: 'p1', kind: 'persona', name: 'Neon' },
];
const ctx = {
  participants,
  speaker: { id: 'u1', kind: 'user' },
  conversationId: 'c1',
  messageId: 'm1',
};

function fact(id, text, about = [], extra = {}) {
  return { id, text, kind: 'fact', about, saidBy: [], validTo: null, confidence: 0.7, ...extra };
}

beforeEach(() => {
  setDb({});
});
afterAll(() => setDb(null));

describe('memory tool definitions', () => {
  test('four tools with JSON schemas', () => {
    expect(memoryToolDefinitions.map((d) => d.name)).toEqual(MEMORY_TOOL_NAMES);
    for (const def of memoryToolDefinitions) {
      expect(def.parameters.type).toBe('object');
      expect(typeof def.description).toBe('string');
    }
    expect(memoryToolDefinitions[0].parameters.required).toEqual(['text']);
  });

  test('memoryTools builds LangChain tools that run the executor', async () => {
    store.forget.mockResolvedValue(true);
    const tools = memoryTools('p1', ctx);
    expect(tools.map((t) => t.name)).toEqual(MEMORY_TOOL_NAMES);
    const out = await tools[2].invoke({ fact_id: 'f1' });
    expect(JSON.parse(out)).toEqual({ forgotten: 'f1' });
    expect(store.forget).toHaveBeenCalledWith('p1', 'f1');
  });

  test('feature off: no tools and no context', async () => {
    setDb(null);
    delete process.env.ARANGO_URL;
    expect(memoryTools('p1', ctx)).toEqual([]);
    expect(await buildMemoryContext('p1', participants)).toBe('');
    expect(store.aboutPerson).not.toHaveBeenCalled();
  });
});

describe('executeMemoryTool', () => {
  test('remember resolves names, defaults saidBy to the speaker and stamps the source', async () => {
    store.remember.mockResolvedValue({ factId: 'f1', deduped: false });
    const out = await executeMemoryTool(
      'memory_remember',
      { text: 'Mark likes synthwave', about: ['mark', 'Stranger'], kind: 'preference' },
      'p1',
      ctx,
    );
    expect(JSON.parse(out)).toEqual({ remembered: 'f1', unknown_people: ['Stranger'] });
    expect(store.remember).toHaveBeenCalledWith('p1', {
      text: 'Mark likes synthwave',
      kind: 'preference',
      about: [{ id: 'u2', kind: 'user' }],
      saidBy: { id: 'u1', kind: 'user' },
      confidence: undefined,
      supersedes: undefined,
      source: { conversationId: 'c1', messageId: 'm1' },
    });
  });

  test('remember reports a dedupe and rejects empty text without calling the module', async () => {
    store.remember.mockResolvedValue({ factId: 'f1', deduped: true });
    const out = await executeMemoryTool('memory_remember', { text: 'x' }, 'p1', ctx);
    expect(JSON.parse(out)).toEqual({ remembered: 'f1', already_known: true });
    store.remember.mockClear();
    expect(
      JSON.parse(await executeMemoryTool('memory_remember', { text: '  ' }, 'p1', ctx)),
    ).toEqual({ error: 'text is required' });
    expect(store.remember).not.toHaveBeenCalled();
  });

  test('recall returns compact facts', async () => {
    store.recall.mockResolvedValue([
      fact('f1', 'Mark likes synthwave', [{ id: 'u2', kind: 'user', name: 'Mark' }], {
        saidBy: [{ id: 'u1', kind: 'user', name: 'Ilya' }],
        createdAt: 'x',
        sourceMessageId: 'm0',
      }),
    ]);
    const out = await executeMemoryTool(
      'memory_recall',
      { query: 'music', about: ['Mark'], limit: 3 },
      'p1',
      ctx,
    );
    expect(JSON.parse(out)).toEqual({
      facts: [
        { id: 'f1', text: 'Mark likes synthwave', kind: 'fact', about: ['Mark'], said_by: 'Ilya' },
      ],
    });
    expect(store.recall).toHaveBeenCalledWith('p1', {
      query: 'music',
      about: [{ id: 'u2', kind: 'user' }],
      limit: 3,
    });
  });

  test('about and forget', async () => {
    store.aboutPerson.mockResolvedValue([]);
    expect(
      JSON.parse(await executeMemoryTool('memory_about', { person: 'Glitch' }, 'p1', ctx)),
    ).toEqual({ facts: [] });
    expect(store.aboutPerson).toHaveBeenCalledWith(
      'p1',
      { id: 'p9', kind: 'persona' },
      {
        limit: undefined,
      },
    );
    expect(
      JSON.parse(await executeMemoryTool('memory_about', { person: 'Nobody' }, 'p1', ctx)),
    ).toEqual({ error: 'unknown person: Nobody' });
    store.forget.mockResolvedValue(false);
    expect(
      JSON.parse(await executeMemoryTool('memory_forget', { fact_id: 'f9' }, 'p1', ctx)),
    ).toEqual({ error: 'fact not found' });
  });

  test('module validation errors come back as tool errors', async () => {
    store.recall.mockRejectedValue(new store.MemoryError(400, 'invalid id'));
    expect(JSON.parse(await executeMemoryTool('memory_recall', { query: 'x' }, 'p1', ctx))).toEqual(
      { error: 'invalid id' },
    );
    expect(JSON.parse(await executeMemoryTool('memory_nope', {}, 'p1', ctx))).toEqual({
      error: 'unknown tool memory_nope',
    });
  });
});

describe('buildMemoryContext', () => {
  test('only people present, never the persona itself', async () => {
    store.aboutPerson.mockImplementation(async (_p, person) =>
      person.id === 'u2' ? [fact('f2', 'Mark likes synthwave')] : [],
    );
    const text = await buildMemoryContext('p1', participants);
    expect(text).toBe(
      'What you remember about the people here (ids in brackets, for memory_forget/supersedes):\n' +
        '- Mark: Mark likes synthwave [f2]',
    );
    const asked = store.aboutPerson.mock.calls.map((c) => c[1]);
    expect(asked).toEqual([
      { id: 'u1', kind: 'user' },
      { id: 'u2', kind: 'user' },
      { id: 'p9', kind: 'persona' },
    ]);
    expect(store.aboutPerson.mock.calls[0][2]).toEqual({ limit: 5 });
  });

  test('bounded by fact count and characters, shared facts listed once', async () => {
    store.aboutPerson.mockImplementation(async (_p, person) =>
      Array.from({ length: 5 }, (_, i) =>
        fact(i === 0 ? 'shared' : `${person.id}-${i}`, 'x'.repeat(40)),
      ),
    );
    const byCount = await buildMemoryContext('p1', participants, { maxFacts: 6 });
    const lines = byCount.split('\n').slice(1);
    expect(lines).toHaveLength(6);
    expect(lines.filter((l) => l.endsWith('[shared]'))).toHaveLength(1);

    const byChars = await buildMemoryContext('p1', participants, { maxChars: 120 });
    expect(byChars.split('\n').slice(1).join('\n').length).toBeLessThanOrEqual(120);
    expect(byChars.split('\n').length).toBeGreaterThan(1);
  });

  test('nothing known: empty string', async () => {
    store.aboutPerson.mockResolvedValue([]);
    expect(await buildMemoryContext('p1', participants)).toBe('');
  });
});
