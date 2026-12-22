jest.mock('./store', () => {
  const actual = jest.requireActual('./store');
  return {
    ...actual,
    remember: jest.fn(),
    recall: jest.fn(),
    forget: jest.fn(),
    personProfile: jest.fn(),
    personSummaries: jest.fn(async () => ({})),
    resolveThirdParty: jest.fn(async () => null),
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
const { parseOps, extractorConfig } = require('./extract');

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
const MARK = { id: 'u2', kind: 'user', name: 'Mark' };

function fact(id, text, about = [], extra = {}) {
  return {
    type: 'fact',
    id,
    text,
    kind: 'fact',
    about,
    saidBy: [],
    validFrom: '2026-12-01T10:00:00.000Z',
    validTo: null,
    source: null,
    ...extra,
  };
}

beforeEach(() => {
  setDb({});
  store.personSummaries.mockResolvedValue({});
});
afterAll(() => setDb(null));

describe('memory tool definitions', () => {
  test('four tools with JSON schemas', () => {
    expect(memoryToolDefinitions.map((d) => d.name)).toEqual(MEMORY_TOOL_NAMES);
    for (const def of memoryToolDefinitions) {
      expect(def.parameters.type).toBe('object');
      expect(typeof def.description).toBe('string');
    }
    const remember = memoryToolDefinitions[0].parameters;
    expect(remember.required).toEqual(['text']);
    expect(remember.properties.kind.enum).toContain('belief');
    expect(memoryToolDefinitions[2].parameters.properties.mode.enum).toEqual([
      'outdated',
      'delete',
    ]);
  });

  test('memoryTools builds LangChain tools that run the executor', async () => {
    store.forget.mockResolvedValue(true);
    const tools = memoryTools('p1', ctx);
    expect(tools.map((t) => t.name)).toEqual(MEMORY_TOOL_NAMES);
    const out = await tools[2].invoke({ fact_id: 'f1' });
    expect(JSON.parse(out)).toEqual({ forgotten: 'f1', mode: 'outdated' });
    expect(store.forget).toHaveBeenCalledWith('p1', 'f1', {
      mode: 'outdated',
      conversationId: 'c1',
    });
  });

  test('feature off: no tools and no context', async () => {
    setDb(null);
    delete process.env.ARANGO_URL;
    expect(memoryTools('p1', ctx)).toEqual([]);
    expect(await buildMemoryContext('p1', participants)).toBe('');
    expect(store.recall).not.toHaveBeenCalled();
  });
});

describe('executeMemoryTool', () => {
  test('remember resolves names, makes third parties, defaults saidBy to the speaker', async () => {
    store.remember.mockResolvedValue({ factId: 'f1', deduped: false, superseded: false });
    store.resolveThirdParty.mockResolvedValueOnce({ handle: 'people/t1', created: true });
    const out = await executeMemoryTool(
      'memory_remember',
      {
        text: 'Mark likes synthwave',
        about: ['mark', 'Ms. Lee'],
        kind: 'preference',
        importance: 6,
      },
      'p1',
      ctx,
    );
    expect(JSON.parse(out)).toEqual({ remembered: 'f1' });
    expect(store.resolveThirdParty).toHaveBeenCalledWith('p1', 'Ms. Lee', {
      confirm: undefined,
      create: true,
    });
    expect(store.remember).toHaveBeenCalledWith('p1', {
      text: 'Mark likes synthwave',
      kind: 'preference',
      about: [{ id: 'u2', kind: 'user' }, 'people/t1'],
      saidBy: { id: 'u1', kind: 'user' },
      importance: 6,
      validFrom: undefined,
      supersedes: undefined,
      source: { conversationId: 'c1', messageId: 'm1' },
      conversationId: 'c1',
      owner: 'u1',
    });
  });

  test('a speaker who is not a user owns nothing; no conversation names no audience', async () => {
    store.remember.mockResolvedValue({ factId: 'f1', deduped: false, superseded: false });
    await executeMemoryTool('memory_remember', { text: 'Glitch hums in C' }, 'p1', {
      ...ctx,
      conversationId: undefined,
      speaker: { id: 'p9', kind: 'persona' },
    });
    const [, spec] = store.remember.mock.calls[0];
    expect(spec.owner).toBeNull();
    expect(spec).not.toHaveProperty('conversationId');
    expect(spec.saidBy).toEqual({ id: 'p9', kind: 'persona' });
  });

  test('remember reports dedupe and a refused supersede; rejects empty text', async () => {
    store.remember.mockResolvedValue({ factId: 'f1', deduped: true, superseded: false });
    const out = await executeMemoryTool(
      'memory_remember',
      { text: 'x', supersedes: 'f0' },
      'p1',
      ctx,
    );
    expect(JSON.parse(out)).toEqual({ remembered: 'f1', already_known: true, kept_both: true });
    store.remember.mockClear();
    expect(
      JSON.parse(await executeMemoryTool('memory_remember', { text: ' ' }, 'p1', ctx)),
    ).toEqual({
      error: 'text is required',
    });
    expect(store.remember).not.toHaveBeenCalled();
  });

  test('recall seeds the people present and returns dated, attributed entries', async () => {
    store.recall.mockResolvedValue([
      fact('f1', 'Mark likes synthwave', [MARK], {
        saidBy: [{ id: 'u1', kind: 'user', name: 'Ilya' }],
        source: { messageId: 'm0', snippet: 'he loves synthwave' },
      }),
      {
        type: 'message',
        id: 'm5',
        text: 'synth night!',
        speaker: MARK,
        at: '2026-12-02T20:00:00Z',
      },
    ]);
    const out = await executeMemoryTool(
      'memory_recall',
      { query: 'music', about: ['Mark'], limit: 3 },
      'p1',
      ctx,
    );
    expect(JSON.parse(out)).toEqual({
      results: [
        {
          id: 'f1',
          text: 'Mark likes synthwave',
          kind: 'fact',
          about: ['Mark'],
          said_by: 'Ilya',
          since: '2026-12-01',
          source: 'he loves synthwave',
        },
        { type: 'message', id: 'm5', text: 'synth night!', speaker: 'Mark', at: '2026-12-02' },
      ],
    });
    expect(store.recall).toHaveBeenCalledWith('p1', {
      query: 'music',
      about: [{ id: 'u2', kind: 'user' }],
      present: [
        { id: 'u1', kind: 'user' },
        { id: 'u2', kind: 'user' },
        { id: 'p9', kind: 'persona' },
      ],
      limit: 3,
      conversationId: 'c1',
    });
  });

  test('about returns summary and facts; unknown people and facts are errors', async () => {
    store.personProfile.mockResolvedValue({
      person: { id: 'p9', kind: 'persona', name: 'Glitch' },
      summary: 'A noisy one.',
      facts: [],
    });
    expect(
      JSON.parse(await executeMemoryTool('memory_about', { person: 'Glitch' }, 'p1', ctx)),
    ).toEqual({ person: 'Glitch', summary: 'A noisy one.', facts: [] });
    expect(store.personProfile).toHaveBeenCalledWith(
      'p1',
      { id: 'p9', kind: 'persona' },
      {
        limit: undefined,
        conversationId: 'c1',
      },
    );
    expect(
      JSON.parse(await executeMemoryTool('memory_about', { person: 'Nobody' }, 'p1', ctx)),
    ).toEqual({ error: 'unknown person: Nobody' });
    store.forget.mockResolvedValue(false);
    expect(
      JSON.parse(
        await executeMemoryTool('memory_forget', { fact_id: 'f9', mode: 'delete' }, 'p1', ctx),
      ),
    ).toEqual({ error: 'fact not found' });
    expect(store.forget).toHaveBeenCalledWith('p1', 'f9', {
      mode: 'delete',
      conversationId: 'c1',
    });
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
  test('seeds only the people present, never the persona itself', async () => {
    store.recall.mockResolvedValue([fact('f2', 'Mark likes synthwave', [MARK])]);
    store.personSummaries.mockResolvedValue({ 'user:u2': 'Ilya’s son, 13.' });
    const text = await buildMemoryContext('p1', participants);
    expect(text).toBe(
      [
        'Who is here, as you know them:',
        '- Mark: Ilya’s son, 13.',
        'What you remember (ids for memory_forget/supersedes):',
        '- [f2] Mark: Mark likes synthwave (since 2026-12-01)',
      ].join('\n'),
    );
    const [, opts] = store.recall.mock.calls[0];
    expect(opts.present.map((p) => p.id)).toEqual(['u1', 'u2', 'p9']);
  });

  test('without a query, facts about absent people are left out', async () => {
    store.recall.mockResolvedValue([
      fact('f3', 'Anna repairs synths', [{ id: 'u3', kind: 'user', name: 'Anna' }]),
    ]);
    expect(await buildMemoryContext('p1', participants)).toBe('');
    const withQuery = await buildMemoryContext('p1', participants, { query: 'synths' });
    expect(withQuery).toContain('Anna repairs synths');
  });

  test('the conversation of the turn is the audience of the recall', async () => {
    store.recall.mockResolvedValue([]);
    await buildMemoryContext('p1', participants, { query: 'synths', conversationId: 'c7' });
    expect(store.recall).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ conversationId: 'c7' }),
    );
    await buildMemoryContext('p1', participants, { query: 'synths' });
    expect(store.recall.mock.calls[1][1]).not.toHaveProperty('conversationId');
  });

  test('bounded per person, by total entries and by characters', async () => {
    store.recall.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) =>
        fact(`f${i}`, 'x'.repeat(40), [i % 2 ? MARK : { id: 'u1', kind: 'user', name: 'Ilya' }]),
      ),
    );
    const perPerson = (await buildMemoryContext('p1', participants, { perPerson: 2 })).split('\n');
    expect(perPerson.slice(1)).toHaveLength(4);
    const byCount = (await buildMemoryContext('p1', participants, { maxFacts: 3 })).split('\n');
    expect(byCount.slice(1)).toHaveLength(3);
    const byChars = await buildMemoryContext('p1', participants, { maxChars: 200 });
    expect(byChars.length).toBeLessThanOrEqual(200);
    expect(byChars.split('\n').length).toBeGreaterThan(1);
  });
});

describe('extraction parsing and config', () => {
  test('parseOps keeps well-formed ops from fenced or bare JSON, bounded', () => {
    expect(parseOps('```json\n{"ops":[{"op":"add","text":"a"},{"op":"x"}]}\n```')).toEqual([
      { op: 'ADD', text: 'a' },
    ]);
    expect(parseOps('[{"op":"NOOP"}]')).toEqual([{ op: 'NOOP' }]);
    expect(parseOps('no json here')).toEqual([]);
    expect(parseOps('{"ops": [')).toEqual([]);
    const many = JSON.stringify({ ops: Array.from({ length: 50 }, () => ({ op: 'NOOP' })) });
    expect(parseOps(many)).toHaveLength(20);
  });

  test('extractor model and cadence come from env', () => {
    expect(extractorConfig({})).toEqual({ endpoint: null, model: null, every: 1 });
    expect(
      extractorConfig({
        PERSONA_MEMORY_EXTRACTOR_ENDPOINT: 'cheap',
        PERSONA_MEMORY_EXTRACTOR_MODEL: 'small-model',
        PERSONA_MEMORY_EXTRACT_EVERY: '4',
      }),
    ).toEqual({ endpoint: 'cheap', model: 'small-model', every: 4 });
  });
});
