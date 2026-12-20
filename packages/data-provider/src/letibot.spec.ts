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
    expect(card.card.kind).toBe('question');
    expect(card.card.body).toBe('which database should the migration target?');
    expect(card.card.options.map((o) => o.label)).toEqual(['postgres', 'sqlite']);
    // The readable fallback is not shown twice.
    expect(text).toContain('1. postgres');
  });

  test('hides an incomplete fence while it is still streaming', () => {
    const segments = parseLetibotSegments(
      'before\n```letibot-card\n{"version":1,"kind":"question"',
    );
    expect(segments).toEqual([{ type: 'text', text: 'before' }]);
  });

  test('keeps a malformed fence as text instead of losing it', () => {
    const text = '```letibot-tool\nnot json\n```';
    const segments = parseLetibotSegments(text);
    expect(segments).toHaveLength(1);
    expect(segments[0].type).toBe('text');
    expect(segments[0].type === 'text' && segments[0].text).toContain('not json');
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
    const segments = parseLetibotSegments(settled);
    const card = segments.find((s) => s.type === 'card');
    if (!card || card.type !== 'card') {
      throw new Error('expected a card segment');
    }
    expect(card.card.settled).toBe(true);
    expect(card.card.note).toBe('answered in a terminal head');
    expect(settled).toContain('before');
    expect(settled).toContain('after');
    // Idempotent.
    expect(settleLetibotCardText(settled, 'answered in a terminal head')).toBe(settled);
  });

  test('a legacy card without a fence gets the settled line', () => {
    const legacy =
      '**The session asks a question**\nwhich?\n1. postgres\n\nReply with an option number.';
    const settled = settleLetibotCardText(legacy, 'answered in a terminal head');
    expect(settled).toContain('_(answered in a terminal head)_');
  });
});
