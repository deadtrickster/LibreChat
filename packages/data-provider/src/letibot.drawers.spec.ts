import {
  LETIBOT_TODO_STATUSES,
  parseLetibotChildTranscript,
  parseLetibotChildren,
  parseLetibotTodoWrite,
  parseLetibotTodos,
  parseLetibotSegments,
} from './letibot';

/**
 * The children, transcript and board readers against the shapes head-api answers (its own
 * goldens, `~/parity-fixtures/main/children-200.json`, `child-transcript-200.json`,
 * `todos-200.json` and `todos-post-202.json`, with their placeholders filled).
 */

const CHILDREN = {
  children: [
    {
      id: 's-head-child',
      title: 'survey the tree',
      state: 'done',
      model: 'glm',
      started_ms: 1797947423000,
      last_message_preview: 'eleven crates, three seams.',
    },
    {
      id: 's-head-running',
      title: '',
      state: 'running',
      model: 'glm',
      started_ms: 1797947430000,
      last_message_preview: '',
    },
  ],
};

const TOOL_BLOCK = [
  '```letibot-tool',
  JSON.stringify({
    version: 2,
    id: 'call_kid_read',
    name: 'read',
    target: '',
    outcome: 'ok',
    summary: 'the readme, whole',
    output: 'the readme, whole',
    output_bytes: 17,
    output_truncated: false,
    args: { path: 'README.md' },
    args_bytes: 20,
    args_truncated: false,
    label: 'Read',
  }),
  '```',
  '<!-- letibot:fallback:start -->',
  '> read - ok, the readme, whole',
  '<!-- letibot:fallback:end -->',
].join('\n');

const TRANSCRIPT = {
  child: 's-head-pagekid',
  rows: [
    { kind: 'user', speaker: 'agent', text: 'read the readme', i: 0, ts: 1797947401000 },
    {
      kind: 'assistant',
      text: '',
      truncated: false,
      calls: [{ id: 'call_kid_read', name: 'read' }],
      i: 1,
      ts: 1797947402000,
    },
    { kind: 'tool', call_id: 'call_kid_read', block: TOOL_BLOCK, i: 2, ts: 1797947403000 },
    {
      kind: 'assistant',
      text: 'it says: run the gate.',
      truncated: false,
      i: 3,
      ts: 1797947404000,
    },
    { kind: 'system', text: 'a hole the cursor walks over', i: 4, ts: 1797947405000 },
  ],
  total: 5,
  dropped: 0,
  next_before: null,
};

describe('parseLetibotChildren', () => {
  test('reads every child in head-api order, with its state in its own words', () => {
    expect(parseLetibotChildren(CHILDREN)).toEqual({
      children: [
        {
          id: 's-head-child',
          title: 'survey the tree',
          state: 'done',
          model: 'glm',
          started_ms: 1797947423000,
          last_message_preview: 'eleven crates, three seams.',
        },
        {
          id: 's-head-running',
          title: '',
          state: 'running',
          model: 'glm',
          started_ms: 1797947430000,
          last_message_preview: '',
        },
      ],
    });
  });

  test('a state this reader does not know reads as idle, not as a wrong word', () => {
    const parsed = parseLetibotChildren({
      children: [{ id: 's-1', state: 'paused', title: 'x' }],
    });
    expect(parsed.children[0].state).toBe('idle');
  });

  test("a row without an id is nobody's child, and a shapeless answer is no list", () => {
    expect(parseLetibotChildren({ children: [{ title: 'orphan' }, null, 'x'] })).toEqual({
      children: [],
    });
    expect(parseLetibotChildren(null)).toEqual({ children: [] });
    expect(parseLetibotChildren({ children: 'nope' })).toEqual({ children: [] });
  });
});

describe('parseLetibotChildTranscript', () => {
  test('keeps every row with the ordinal it has in the transcript, and its cursor', () => {
    const page = parseLetibotChildTranscript(TRANSCRIPT);
    expect(page.child).toBe('s-head-pagekid');
    expect(page.total).toBe(5);
    expect(page.dropped).toBe(0);
    expect(page.next_before).toBeNull();
    expect(page.rows.map((row) => [row.i, row.kind])).toEqual([
      [0, 'user'],
      [1, 'assistant'],
      [2, 'tool'],
      [3, 'assistant'],
    ]);
    expect(page.rows[0].speaker).toBe('agent');
    expect(page.rows[1].calls).toEqual([{ id: 'call_kid_read', name: 'read' }]);
    expect(page.rows[2].call_id).toBe('call_kid_read');
    expect(page.rows[2].block).toBe(TOOL_BLOCK);
    expect(page.open_cards).toBeUndefined();
  });

  test("a tool row's block parses with the stream's own reader, so the drawer draws it once", () => {
    const tool = parseLetibotSegments(parseLetibotChildTranscript(TRANSCRIPT).rows[2].block ?? '');
    expect(tool).toHaveLength(1);
    expect(tool[0]).toMatchObject({
      type: 'tool',
      tool: { version: 2, name: 'read', outcome: 'ok' },
    });
  });

  test('a page that has older rows carries the cursor to them; one at the top carries null', () => {
    const older = parseLetibotChildTranscript({ ...TRANSCRIPT, next_before: 4, dropped: 2 });
    expect(older.next_before).toBe(4);
    expect(older.dropped).toBe(2);
    expect(parseLetibotChildTranscript({ ...TRANSCRIPT, next_before: '4' }).next_before).toBeNull();
  });

  test('a child with open cards carries them as the dock lists them', () => {
    const page = parseLetibotChildTranscript({
      ...TRANSCRIPT,
      open_cards: [
        {
          req_id: 'req-kid-1',
          kind: 'permission',
          title: 'Run the gate?',
          body: 'the gate runs for a minute',
          choices: [
            { index: 1, label: 'Allow' },
            { index: 2, label: 'No' },
          ],
          free_reply: false,
          created_ms: 1797947400000,
        },
        { title: 'no id is no card' },
      ],
    });
    expect(page.open_cards).toEqual([
      {
        req_id: 'req-kid-1',
        kind: 'permission',
        title: 'Run the gate?',
        body: 'the gate runs for a minute',
        choices: [
          { index: 1, label: 'Allow', kind: undefined, rule: undefined },
          { index: 2, label: 'No', kind: undefined, rule: undefined },
        ],
        free_reply: false,
        created_ms: 1797947400000,
      },
    ]);
  });

  test('a shapeless answer is an empty page, never a throw', () => {
    expect(parseLetibotChildTranscript(undefined)).toEqual({
      child: '',
      rows: [],
      total: 0,
      dropped: 0,
      next_before: null,
    });
  });
});

describe('parseLetibotTodos', () => {
  test('reads the board with every word the daemon used, and nothing added', () => {
    expect(
      parseLetibotTodos({
        todos: [
          {
            content: 'Draft the route',
            status: 'in_progress',
            by: 'model',
            needs: [{ kind: 'row', content: 'Write the golden' }],
          },
          { content: 'Write the golden', status: 'pending', by: 'operator', needs: [] },
        ],
      }),
    ).toEqual({
      todos: [
        {
          content: 'Draft the route',
          status: 'in_progress',
          by: 'model',
          needs: [{ kind: 'row', content: 'Write the golden' }],
        },
        { content: 'Write the golden', status: 'pending', by: 'operator', needs: [] },
      ],
    });
  });

  test("the five words are the daemon's; a sixth reads as pending", () => {
    expect(LETIBOT_TODO_STATUSES).toEqual([
      'pending',
      'in_progress',
      'completed',
      'postponed',
      'cancelled',
    ]);
    const parsed = parseLetibotTodos({
      todos: [{ content: 'x', status: 'done', by: 'model', needs: [] }],
    });
    expect(parsed.todos[0].status).toBe('pending');
  });

  test('a row without words is no row; needs is always a list', () => {
    expect(parseLetibotTodos({ todos: [{ status: 'pending' }, { content: '   ' }, 'x'] })).toEqual({
      todos: [],
    });
    expect(
      parseLetibotTodos({ todos: [{ content: 'a', status: 'completed' }] }).todos[0].needs,
    ).toEqual([]);
    expect(parseLetibotTodos(null)).toEqual({ todos: [] });
  });
});

describe('parseLetibotTodoWrite', () => {
  test('reads what the write answered, and accepted is only true when head-api said so', () => {
    expect(
      parseLetibotTodoWrite({
        accepted: true,
        content: 'Pin the card dock',
        status: 'pending',
        by: 'operator',
      }),
    ).toEqual({ accepted: true, content: 'Pin the card dock', status: 'pending', by: 'operator' });
    expect(parseLetibotTodoWrite({ content: 'x' }).accepted).toBe(false);
    expect(parseLetibotTodoWrite(null)).toEqual({
      accepted: false,
      content: '',
      status: 'pending',
      by: '',
    });
  });
});
