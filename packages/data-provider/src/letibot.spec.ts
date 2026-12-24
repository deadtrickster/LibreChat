import {
  LETIBOT_MODES,
  formatLetibotBytes,
  formatLetibotChipBytes,
  formatLetibotTokens,
  letibotCachedPct,
  letibotCtxShare,
  letibotModeLabel,
  parseLetibotSegments,
  settleLetibotCardText,
} from './letibot';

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

  test('a tool fence names the call and, when it says so, what to call it', () => {
    const labelled = `x\n\`\`\`letibot-tool\n${JSON.stringify({
      ...toolJson,
      name: 'brave_web_search',
      label: 'Searching the web for letibot',
    })}\n\`\`\``;
    const segment = parseLetibotSegments(labelled).find((s) => s.type === 'tool');
    if (!segment || segment.type !== 'tool') {
      throw new Error('expected a tool segment');
    }
    expect(segment.tool.name).toBe('brave_web_search');
    expect(segment.tool.label).toBe('Searching the web for letibot');
    /** A fence from before the key existed reads as an unlabelled one, never as `undefined`. */
    expect(parseLetibotSegments(toolBlock).find((s) => s.type === 'tool')).toMatchObject({
      type: 'tool',
      tool: { label: '' },
    });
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

  const notice = {
    version: 1,
    level: 'warn',
    kind: 'stall',
    text: 'The provider has not answered for 90 s.',
    since_ms: 1734567890000,
    model: 'e2e-session@staging',
    follow: null,
  };
  const noticeFence = (body: unknown) =>
    ['```letibot-notice', JSON.stringify(body), '```'].join('\n');

  test('a notice fence is its own segment, as head-api wrote it, between the text around it', () => {
    const text = `Working on it.\n\n${noticeFence(notice)}\n\nStill waiting.`;
    expect(parseLetibotSegments(text)).toEqual([
      { type: 'text', text: 'Working on it.' },
      { type: 'notice', notice },
      { type: 'text', text: 'Still waiting.' },
    ]);
  });

  test('a notice fence that is malformed, of another version, or still streaming is no notice', () => {
    const malformed = parseLetibotSegments('```letibot-notice\nnot json\n```');
    expect(malformed[0].type).toBe('text');
    expect(parseLetibotSegments(noticeFence({ ...notice, version: 2 }))[0].type).toBe('text');
    expect(parseLetibotSegments(noticeFence({ ...notice, text: '' }))[0].type).toBe('text');
    expect(parseLetibotSegments('```letibot-notice\n{"version":1,"level":"warn"')).toEqual([]);
  });

  test('a notice of a level this fork does not know reads as info; what it left out is filled in', () => {
    expect(
      parseLetibotSegments(noticeFence({ version: 1, level: 'critical', text: 'Oops' })),
    ).toEqual([
      {
        type: 'notice',
        notice: {
          version: 1,
          level: 'info',
          kind: '',
          text: 'Oops',
          since_ms: 0,
          model: '',
          follow: null,
        },
      },
    ]);
  });

  test("head-api's code is the notice's kind, and the turn_continues notice names its follow route", () => {
    const follow = {
      method: 'POST',
      path: '/v1/chat/completions',
      body: { stream: true, letibot: { follow: true } },
    };
    const turn = {
      version: 1,
      level: 'info',
      code: 'turn_continues',
      text: 'the session is still working; the rest of this turn arrives in the chat',
      model: '',
      since_ms: 1800000,
      follow,
    };
    expect(parseLetibotSegments(noticeFence(turn))).toEqual([
      {
        type: 'notice',
        notice: {
          version: 1,
          level: 'info',
          kind: 'turn_continues',
          text: turn.text,
          since_ms: 1800000,
          model: '',
          follow,
        },
      },
    ]);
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
    expect(toolOf(toolWith({ edits: [edit] })).edits).toEqual([{ ...edit, note: '' }]);
  });

  test("a refused edit carries the head's note, trimmed; an applied one carries none", () => {
    const refused = toolOf(toolWith({ edits: [{ ...edit, note: '  old text not found  ' }] }))
      .edits[0];
    expect(refused.note).toBe('old text not found');
    expect(toolOf(toolWith({ edits: [{ ...edit, note: 7 }] })).edits[0].note).toBe('');
  });

  test('a tool without edits has an empty list, and a bad one is dropped', () => {
    expect(toolOf(toolWith({})).edits).toEqual([]);
    expect(toolOf(toolWith({ edits: 'nope' })).edits).toEqual([]);
    // A record with no path is not a file diff.
    expect(toolOf(toolWith({ edits: [{ added: 2 }, edit] })).edits).toEqual([
      { ...edit, note: '' },
    ]);
  });

  test('a version 2 tool fence reads its edits like a version 1 one and its preview keys beside them', () => {
    const v2 = toolOf(
      toolWith({
        version: 2,
        edits: [edit],
        args: '{"path":"src/app.ts","old":"a","new":"b"}',
        args_bytes: 41,
        args_truncated: false,
        output_bytes: 0,
        output_truncated: false,
        spill: null,
      }),
    );
    expect(v2).toEqual({
      ...toolOf(toolWith({ edits: [edit] })),
      version: 2,
      args: '{"path":"src/app.ts","old":"a","new":"b"}',
      args_bytes: 41,
      output_bytes: 0,
    });
    expect(v2.spill).toBeNull();
  });

  test('a version the reader does not know is no contract: the fence stays text', () => {
    expect(parseLetibotSegments(toolWith({ version: 3 }))[0].type).toBe('text');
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
        note: '',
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

describe('the media fence', () => {
  const picture = {
    id: 'm-3f1a2b4c5d6e7f8091a2b3c4',
    kind: 'image',
    mime: 'image/png',
    name: 'shot.png',
    bytes: 18412,
    width: 1024,
    height: 768,
  };
  const mediaBlock = (payload: unknown) =>
    [
      '```letibot-media',
      JSON.stringify(payload),
      '```',
      '<!-- letibot:fallback:start -->',
      '> media: shot.png - image image/png, 1024×768, 17 KiB',
      '<!-- letibot:fallback:end -->',
    ].join('\n');

  test('after its tool fence, a media fence is its own segment naming the items and their call', () => {
    const text =
      toolBlock +
      '\n' +
      mediaBlock({
        version: 1,
        call_id: 'call_read_1',
        items: [
          picture,
          { id: 'm-b', kind: 'model', mime: 'model/stl', name: 'cube.stl', bytes: 128 },
        ],
      });
    const segments = parseLetibotSegments(text);
    expect(segments.map((s) => s.type)).toEqual(['tool', 'media']);
    expect(segments[1]).toEqual({
      type: 'media',
      media: {
        version: 1,
        call_id: 'call_read_1',
        items: [
          picture,
          {
            id: 'm-b',
            kind: 'model',
            mime: 'model/stl',
            name: 'cube.stl',
            bytes: 128,
            width: null,
            height: null,
          },
        ],
      },
    });
    // The readable fallback is not shown twice.
    expect(text).toContain('> media:');
  });

  test('an absent size or dimension is null, never 0; an item without an id or a known kind is dropped', () => {
    const payload = {
      version: 1,
      call_id: 'call_1',
      items: [
        { id: 'm-clip', kind: 'video', mime: 'video/mp4', name: 'clip.mp4' },
        { kind: 'image', name: 'no-id.png' },
        { id: 'm-x', kind: 'audio', name: 'sound.mp3' },
        'not an item',
        { id: 'm-doc', kind: 'file', mime: 'application/pdf', name: 'report.pdf', bytes: 0 },
      ],
    };
    const segments = parseLetibotSegments(mediaBlock(payload));
    const media = segments[0];
    if (media?.type !== 'media') {
      throw new Error('expected a media segment');
    }
    expect(media.media.items).toEqual([
      {
        id: 'm-clip',
        kind: 'video',
        mime: 'video/mp4',
        name: 'clip.mp4',
        bytes: null,
        width: null,
        height: null,
      },
      {
        id: 'm-doc',
        kind: 'file',
        mime: 'application/pdf',
        name: 'report.pdf',
        bytes: 0,
        width: null,
        height: null,
      },
    ]);
  });

  test('a version this reader does not know, a malformed fence or one with no whole item stays text', () => {
    expect(
      parseLetibotSegments(mediaBlock({ version: 2, call_id: 'c', items: [picture] }))[0].type,
    ).toBe('text');
    expect(parseLetibotSegments('```letibot-media\nnot json\n```')[0].type).toBe('text');
    expect(parseLetibotSegments(mediaBlock({ version: 1, call_id: 'c', items: [] }))[0].type).toBe(
      'text',
    );
    expect(
      parseLetibotSegments(mediaBlock({ version: 1, call_id: 'c', items: [{ kind: 'image' }] }))[0]
        .type,
    ).toBe('text');
    // The fence that stays text keeps its fallback line too: nothing of it is hidden.
    const kept = parseLetibotSegments(mediaBlock({ version: 2, call_id: 'c', items: [picture] }));
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ type: 'text' });
    expect((kept[0] as { text: string }).text).toContain('```letibot-media');
    expect((kept[0] as { text: string }).text).toContain('> media: shot.png');
  });

  test('still streaming, a media fence is hidden until it ends', () => {
    expect(
      parseLetibotSegments(
        'done-marker\n```letibot-media\n{"version":1,"call_id":"call_1","items":[',
      ),
    ).toEqual([{ type: 'text', text: 'done-marker' }]);
  });

  test('a media fence with no tool fence before it is still its segment, between the text around it', () => {
    const text = `before-marker\n${mediaBlock({ version: 1, call_id: '', items: [picture] })}\nafter-marker`;
    expect(parseLetibotSegments(text).map((s) => s.type)).toEqual(['text', 'media', 'text']);
  });
});

describe('formatLetibotTokens', () => {
  test('a window reads the way head-api names it, in thousands', () => {
    expect(formatLetibotTokens(262144)).toBe('262k');
    expect(formatLetibotTokens(41234)).toBe('41k');
    expect(formatLetibotTokens(999)).toBe('999');
    expect(formatLetibotTokens(0)).toBe('0');
  });

  test('a million or more reads in millions with one decimal when it needs one', () => {
    expect(formatLetibotTokens(1_048_576)).toBe('1M');
    expect(formatLetibotTokens(1_250_000)).toBe('1.3M');
    expect(formatLetibotTokens(12_345_678)).toBe('12M');
  });

  test('nothing reported reads as an empty string, never as 0k', () => {
    expect(formatLetibotTokens(null)).toBe('');
    expect(formatLetibotTokens(undefined)).toBe('');
    expect(formatLetibotTokens(Number.NaN)).toBe('');
    expect(formatLetibotTokens(-5)).toBe('');
  });
});

describe('the tool fence preview (version 2)', () => {
  const toolOf = (over: Record<string, unknown>) => {
    const segments = parseLetibotSegments(
      ['```letibot-tool', JSON.stringify({ ...toolJson, ...over }), '```'].join('\n'),
    );
    const tool = segments[0];
    if (tool.type !== 'tool') {
      throw new Error('expected a tool segment');
    }
    return tool.tool;
  };

  test('a version 1 fence carries no preview: its arguments read as nothing and nothing is cut', () => {
    const tool = toolOf({});
    expect(tool.version).toBe(1);
    expect(tool.args).toBeNull();
    expect(tool.args_bytes).toBe(0);
    expect(tool.args_truncated).toBe(false);
    expect(tool.output_bytes).toBe(0);
    expect(tool.output_truncated).toBe(false);
    expect(tool.spill).toBeNull();
  });

  test('a version 2 fence keeps the object the model sent while the whole text fits', () => {
    const tool = toolOf({
      version: 2,
      args: { path: 'big.txt' },
      args_bytes: 18,
      args_truncated: false,
      output_bytes: 10900,
      output_truncated: true,
      spill: '407e653df54b025f',
    });
    expect(tool.version).toBe(2);
    expect(tool.args).toEqual({ path: 'big.txt' });
    expect(tool.args_bytes).toBe(18);
    expect(tool.args_truncated).toBe(false);
    expect(tool.output_bytes).toBe(10900);
    expect(tool.output_truncated).toBe(true);
    expect(tool.spill).toBe('407e653df54b025f');
  });

  test('a cut call is the bounded raw text as a string, never half an object', () => {
    const raw = '{"command":"cargo test -p x","note":"' + 'a'.repeat(40);
    const tool = toolOf({ version: 2, args: raw, args_bytes: 2043, args_truncated: true });
    expect(tool.args).toBe(raw);
    expect(tool.args_truncated).toBe(true);
    expect(tool.args_bytes).toBe(2043);
  });

  test('a call with no arguments reads as an empty object, and no spill is null', () => {
    const tool = toolOf({ version: 2, args: {}, args_bytes: 0, spill: '' });
    expect(tool.args).toEqual({});
    expect(tool.spill).toBeNull();
  });

  test('every version 1 key keeps its meaning beside the new ones', () => {
    const tool = toolOf({ version: 2, args: { path: 'notes.txt' }, summary: '412 passed' });
    expect(tool.id).toBe('call_read_1');
    expect(tool.name).toBe('read');
    expect(tool.target).toBe('notes.txt');
    expect(tool.outcome).toBe('ok');
    expect(tool.summary).toBe('412 passed');
    expect(tool.output).toContain('412 passed');
  });
});

describe('formatLetibotChipBytes', () => {
  test('a size reads in words, a thousand to the kilobyte', () => {
    expect(formatLetibotChipBytes(18)).toBe('18 B');
    expect(formatLetibotChipBytes(999)).toBe('999 B');
    expect(formatLetibotChipBytes(1000)).toBe('1 KB');
    expect(formatLetibotChipBytes(10900)).toBe('11 KB');
    expect(formatLetibotChipBytes(12000)).toBe('12 KB');
    expect(formatLetibotChipBytes(18412)).toBe('18 KB');
  });

  test('a million or more reads in megabytes with one decimal when it needs one', () => {
    expect(formatLetibotChipBytes(1_250_000)).toBe('1.3 MB');
    expect(formatLetibotChipBytes(12_345_678)).toBe('12 MB');
  });

  test('nothing reported reads as an empty string, never as 0 B', () => {
    expect(formatLetibotChipBytes(null)).toBe('');
    expect(formatLetibotChipBytes(undefined)).toBe('');
    expect(formatLetibotChipBytes(Number.NaN)).toBe('');
  });
});

describe('formatLetibotBytes', () => {
  test('a size reads the way the fence fallback writes it, in binary units', () => {
    expect(formatLetibotBytes(0)).toBe('0 B');
    expect(formatLetibotBytes(332)).toBe('332 B');
    expect(formatLetibotBytes(18412)).toBe('17 KiB');
    expect(formatLetibotBytes(1536)).toBe('1.5 KiB');
    expect(formatLetibotBytes(128 * 1024)).toBe('128 KiB');
    expect(formatLetibotBytes(3 * 1024 * 1024 + 350 * 1024)).toBe('3.3 MiB');
    expect(formatLetibotBytes(67108864)).toBe('64 MiB');
  });

  test('a size the head could not measure reads as empty, never as 0 B', () => {
    expect(formatLetibotBytes(null)).toBe('');
    expect(formatLetibotBytes(undefined)).toBe('');
    expect(formatLetibotBytes(-1)).toBe('');
  });
});

describe('letibotModeLabel', () => {
  test('a known mode reads in words, and an unknown one as its id', () => {
    expect(LETIBOT_MODES.map((mode) => mode.id)).toEqual([
      'default',
      'writes-allowed',
      'allow-all',
    ]);
    expect(letibotModeLabel('allow-all')).toBe('Allow all');
    expect(letibotModeLabel('future-mode')).toBe('future-mode');
  });
});

describe('letibotCtxShare', () => {
  const ctx = (resident: number, window: number, cached_pct = 0) => ({
    resident,
    window,
    cached_pct,
  });

  test('the resident share of the window, as a whole percent', () => {
    expect(letibotCtxShare(ctx(41234, 262144))).toBe(16);
    expect(letibotCtxShare(ctx(210000, 262144))).toBe(80);
    expect(letibotCtxShare(ctx(250000, 262144))).toBe(95);
    expect(letibotCtxShare(ctx(262144, 262144))).toBe(100);
  });

  test('nothing measured is no share, not an empty bar', () => {
    /* head-api answers zero for a session that never ran a turn. */
    expect(letibotCtxShare(ctx(0, 0))).toBeNull();
    expect(letibotCtxShare(ctx(0, 262144))).toBe(0);
    expect(letibotCtxShare(null)).toBeNull();
    expect(letibotCtxShare(undefined)).toBeNull();
  });

  test('a reading that overflows the window is clamped, not drawn past full', () => {
    expect(letibotCtxShare(ctx(300000, 262144))).toBe(100);
  });
});

describe('letibotCachedPct', () => {
  const ctx = (resident: number, cached_pct: number) => ({
    resident,
    window: 262144,
    cached_pct,
  });

  test('a real reading reads as a whole percent', () => {
    expect(letibotCachedPct(ctx(41234, 92))).toBe(92);
    expect(letibotCachedPct(ctx(41234, 92.4))).toBe(92);
    expect(letibotCachedPct(ctx(41234, 0))).toBe(0);
  });

  test('no measurement is no figure: `0% cached` would be a claim about a turn that never ran', () => {
    expect(letibotCachedPct(ctx(0, 0))).toBeNull();
    expect(letibotCachedPct(null)).toBeNull();
    expect(letibotCachedPct(undefined)).toBeNull();
    expect(letibotCachedPct({ resident: 41234, window: 262144 } as never)).toBeNull();
  });

  test('a reading above a hundred is head-api being wrong, so it is no reading either', () => {
    expect(letibotCachedPct(ctx(41234, 140))).toBeNull();
    expect(letibotCachedPct(ctx(41234, 100))).toBe(100);
    expect(letibotCachedPct(ctx(41234, -3))).toBe(0);
  });
});

describe('a card fence with the guard verdict', () => {
  const fenced = (card: Record<string, unknown>) =>
    ['```letibot-card', JSON.stringify(card), '```'].join('\n');

  it('keeps a well-formed advice and drops one that is not', () => {
    const advice = {
      consulted: true,
      would: 'refuse',
      by: 'guard',
      basis: 'nobody asked for it',
      cites: [],
      unsure: '',
      latency_ms: 30,
    };
    expect(cardOf(fenced({ ...OPEN_CARD, kind: 'permission', advice })).advice).toEqual({
      ...advice,
      unsure: null,
    });
    expect(cardOf(fenced({ ...OPEN_CARD, advice: { basis: 'no verdict word' } })).advice).toBe(
      undefined,
    );
    expect('advice' in cardOf(fenced(OPEN_CARD))).toBe(false);
  });
});
