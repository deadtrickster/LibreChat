import { parseLetibotSegments, settleLetibotCardText } from './letibot';

const toolJson = {
  version: 1,
  id: 'call_read_1',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: '1| 412 passed',
  output: '     1| 412 passed\n',
};

const cardJson = {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'which database should the migration target?',
  because: 'the schema depends on it',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};

const toolBlock = [
  '```letibot-tool',
  JSON.stringify(toolJson),
  '```',
  '<!-- letibot:fallback:start -->',
  '> read: notes.txt - ok, 1| 412 passed',
  '<!-- letibot:fallback:end -->',
].join('\n');

const cardBlock = [
  '```letibot-card',
  JSON.stringify(cardJson),
  '```',
  '<!-- letibot:fallback:start -->',
  '**The session asks a question**',
  'which database should the migration target?',
  '_the schema depends on it_',
  '1. postgres',
  '2. sqlite',
  '',
  'Reply with an option number or its label, or reply in your own words (Reply…).',
  '<!-- letibot:fallback:end -->',
].join('\n');

const OPEN_CARD = {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: '',
  because: '',
  target: '',
  options: [],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
  answer: '',
};

function cardSegment(text: string) {
  const segment = parseLetibotSegments(text).find((s) => s.type === 'card');
  if (!segment || segment.type !== 'card') {
    throw new Error('expected a card segment');
  }
  return segment;
}

function cardOf(text: string) {
  return cardSegment(text).card;
}

describe('letibot message segments', () => {
  test('splits text, a tool row and a card, hiding the comment-delimited fallbacks', () => {
    const text = `checking-marker: \n${toolBlock}\ndone-marker\n${cardBlock}`;
    const segments = parseLetibotSegments(text);
    expect(segments.map((s) => s.type)).toEqual(['text', 'tool', 'text', 'card']);
    expect(segments[0]).toEqual({ type: 'text', text: 'checking-marker:' });
    const tool = segments[1];
    if (tool.type !== 'tool') {
      throw new Error('expected a tool segment');
    }
    expect(tool.tool.name).toBe('read');
    expect(tool.tool.target).toBe('notes.txt');
    expect(tool.tool.outcome).toBe('ok');
    expect(tool.tool.output).toContain('412 passed');
    expect(segments[2]).toEqual({ type: 'text', text: 'done-marker' });
    const card = segments[3];
    if (card.type !== 'card') {
      throw new Error('expected a card segment');
    }
    expect(card.streaming).toBeUndefined();
    expect(card.card.kind).toBe('question');
    expect(card.card.body).toBe('which database should the migration target?');
    expect(card.card.options.map((o) => o.label)).toEqual(['postgres', 'sqlite']);
    expect(card.card.answer).toBe('');
    // The readable fallback is not shown twice.
    expect(text).toContain('1. postgres');
  });

  test('an incomplete tool fence is hidden; a card fence is already its line, filling in as it arrives', () => {
    expect(parseLetibotSegments('before\n```letibot-tool\n{"version":1,"name":"read"')).toEqual([
      { type: 'text', text: 'before' },
    ]);
    // The bare fence tag is a line too: the dock's titles are the card's own until its text lands.
    expect(cardSegment('```letibot-card\n{')).toEqual({
      type: 'card',
      streaming: true,
      card: OPEN_CARD,
    });
    expect(cardSegment('before\n```letibot-card\n{"version":1,"kind":"permission"')).toEqual({
      type: 'card',
      streaming: true,
      card: {
        ...OPEN_CARD,
        kind: 'permission',
        title: 'The session needs permission',
        reply: false,
        free_text: false,
      },
    });
  });

  test('a card fence still streaming carries the text that has arrived so far', () => {
    const segments = parseLetibotSegments(
      'before\n```letibot-card\n{"version":1,"kind":"question","title":"The session asks a question","body":"which database sh',
    );
    expect(segments.map((s) => s.type)).toEqual(['text', 'card']);
    expect(segments[0]).toEqual({ type: 'text', text: 'before' });
    expect(segments[1]).toEqual({
      type: 'card',
      streaming: true,
      card: { ...OPEN_CARD, body: 'which database sh' },
    });
  });

  test('a question that arrives before its kind (keys in any order) still names its line', () => {
    expect(
      cardOf(
        '```letibot-card\n{"body":"wants write access","because":"","free_text":false,"kind":"permi',
      ),
    ).toMatchObject({ body: 'wants write access', kind: 'question' });
    // A question cut inside an escape keeps what is whole.
    expect(cardOf('```letibot-card\n{"body":"line\\nbreak and a \\u00')).toMatchObject({
      body: 'line\nbreak and a ',
    });
  });

  test('keeps a malformed fence as text instead of losing it', () => {
    const text = '```letibot-tool\nnot json\n```';
    const segments = parseLetibotSegments(text);
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe('text');
    expect(segments[0].type === 'text' && segments[0].text).toContain('not json');
    expect(parseLetibotSegments('```letibot-card\nnot json\n```')[0].type).toBe('text');
  });

  test('a plain message without fences is one text segment', () => {
    expect(parseLetibotSegments('hello **world**')).toEqual([
      { type: 'text', text: 'hello **world**' },
    ]);
  });
});

describe('settleLetibotCardText', () => {
  test('marks the JSON card settled and records the note', () => {
    const text = `before\n${cardBlock}\nafter`;
    const settled = settleLetibotCardText(text, 'answered in a terminal head');
    const card = cardOf(settled);
    expect(card.settled).toBe(true);
    expect(card.note).toBe('answered in a terminal head');
    expect(settled).toContain('before');
    expect(settled).toContain('after');
    // Idempotent, and a card settled elsewhere carries no answer at all.
    expect(settleLetibotCardText(settled, 'answered in a terminal head')).toBe(settled);
    expect(settled).not.toContain('"answer"');
  });

  test('a settled card carries the answer given in this chat, and only then', () => {
    const settled = settleLetibotCardText(
      `before\n${cardBlock}\nafter`,
      'answered in this chat',
      'postgres',
    );
    expect(cardOf(settled)).toMatchObject({
      settled: true,
      note: 'answered in this chat',
      answer: 'postgres',
    });
    expect(settled).toContain('before');
    expect(settled).toContain('after');
    expect(settleLetibotCardText(settled, 'answered in this chat', 'postgres')).toBe(settled);
  });

  test('settles the one card that matches when a message holds two', () => {
    const second = cardBlock.replace('which database', 'which port').replace('migration', 'server');
    const settled = settleLetibotCardText(
      `${cardBlock}\n${second}`,
      'answered in this chat',
      '5432',
      (card) => card.body.startsWith('which port'),
    );
    const cards = parseLetibotSegments(settled).filter((s) => s.type === 'card');
    expect(cards.map((s) => s.type === 'card' && [s.card.settled, s.card.answer])).toEqual([
      [false, ''],
      [true, '5432'],
    ]);
  });

  test('a legacy card without a fence gets the settled line', () => {
    const legacy =
      '**The session asks a question**\nwhich?\n1. postgres\n\nReply with an option number.';
    const settled = settleLetibotCardText(legacy, 'answered in a terminal head');
    expect(settled).toContain('_(answered in a terminal head)_');
  });
});

describe('the diff contract', () => {
  const hunk = {
    old_start: 10,
    old_lines: 3,
    new_start: 10,
    new_lines: 4,
    lines: [
      { op: 'context', old: 10, new: 10, text: 'const a = 1;' },
      { op: 'del', old: 11, new: null, text: 'const b = 2;' },
      { op: 'add', old: null, new: 11, text: 'const b = 3;' },
      { op: 'context', old: 12, new: 12, text: 'const c = 4;' },
    ],
  };

  const edit = {
    path: 'src/app.ts',
    created: false,
    added: 1,
    removed: 1,
    truncated: false,
    hunks: [hunk],
  };

  const toolWith = (over: Record<string, unknown>) =>
    [
      '```letibot-tool',
      JSON.stringify({ ...toolJson, name: 'edit', target: 'src/app.ts', ...over }),
      '```',
      '<!-- letibot:fallback:start -->',
      '> edit: src/app.ts - ok',
      '<!-- letibot:fallback:end -->',
    ].join('\n');

  const toolOf = (text: string) => {
    const segment = parseLetibotSegments(text).find((s) => s.type === 'tool');
    if (!segment || segment.type !== 'tool') {
      throw new Error('expected a tool segment');
    }
    return segment.tool;
  };

  test('an edit tool carries its file diffs with hunks and lines', () => {
    expect(toolOf(toolWith({ edits: [edit] })).edits).toEqual([edit]);
  });

  test('a tool without edits has an empty list, and a bad one is dropped', () => {
    expect(toolOf(toolWith({})).edits).toEqual([]);
    expect(toolOf(toolWith({ edits: 'nope' })).edits).toEqual([]);
    // A record with no path is not a file diff.
    expect(toolOf(toolWith({ edits: [{ added: 2 }, edit] })).edits).toEqual([edit]);
  });

  test('a diff fills in what the head left out and reads an unknown op as context', () => {
    expect(
      toolOf(
        toolWith({
          edits: [
            {
              path: 'a.md',
              hunks: [{ lines: [{ text: 'x' }, { op: 'weird', text: 'y' }, 'nope'] }],
            },
          ],
        }),
      ).edits,
    ).toEqual([
      {
        path: 'a.md',
        created: false,
        added: 0,
        removed: 0,
        truncated: false,
        hunks: [
          {
            old_start: 0,
            old_lines: 0,
            new_start: 0,
            new_lines: 0,
            lines: [
              { op: 'context', old: null, new: null, text: 'x' },
              { op: 'context', old: null, new: null, text: 'y' },
            ],
          },
        ],
      },
    ]);
    // A hunk with no lines is not drawn.
    expect(
      toolOf(toolWith({ edits: [{ path: 'a.md', hunks: [{}, { lines: [] }] }] })).edits[0],
    ).toMatchObject({ hunks: [] });
  });

  test('a files fence is its own segment and its fallback is not shown twice', () => {
    const text = [
      'Done.',
      '```letibot-files',
      JSON.stringify({ version: 1, files: [{ path: 'src/app.ts', added: 1, removed: 1 }] }),
      '```',
      '<!-- letibot:fallback:start -->',
      '- src/app.ts (+1 -1)',
      '<!-- letibot:fallback:end -->',
    ].join('\n');
    expect(parseLetibotSegments(text)).toEqual([
      { type: 'text', text: 'Done.' },
      {
        type: 'files',
        files: {
          version: 1,
          files: [{ path: 'src/app.ts', added: 1, removed: 1, created: false }],
        },
      },
    ]);
  });

  test('a files fence that is not whole, or not a contract, stays text or hidden', () => {
    // Still streaming: hidden, as a tool fence is.
    expect(parseLetibotSegments('Done.\n```letibot-files\n{"version":1,"files":[')).toEqual([
      { type: 'text', text: 'Done.' },
    ]);
    expect(parseLetibotSegments('```letibot-files\nnot json\n```')[0].type).toBe('text');
    expect(parseLetibotSegments('```letibot-files\n{"version":2,"files":[]}\n```')[0].type).toBe(
      'text',
    );
    // A contract with no rows is still not drawn as an empty card.
    expect(parseLetibotSegments('```letibot-files\n{"version":1,"files":[]}\n```')[0].type).toBe(
      'text',
    );
  });
});
