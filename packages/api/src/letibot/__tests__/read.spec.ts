/**
 * The stored-message read path: a reply that still carries the head's fences in its text is
 * normalised at the boundary with the live stream's own mapper, so the browser is never handed a
 * tool fence, and a message with no fence comes back as it went in.
 */
import { ContentTypes, ToolCallTypes } from 'librechat-data-provider';
import {
  LETIBOT_FENCE_MARKER,
  normaliseLetibotMessage,
  normaliseLetibotMessages,
  proseOf,
} from '../read';

const fence = (tag: string, contract: unknown) =>
  `\`\`\`letibot-${tag}\n${JSON.stringify(contract)}\n\`\`\``;

const tool = {
  version: 2,
  id: 'call_read_1',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: '1| one',
  output: '     1| one\n',
  output_bytes: 12,
  output_truncated: false,
  args: { path: 'notes.txt' },
  args_bytes: 20,
  args_truncated: false,
  label: 'Read',
};

const card = fence('card', {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'which database should the migration target?',
  because: 'the schema depends on it',
  target: '',
  options: [{ number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false }],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
  owner: 'session',
});

const stored = (text: string, content?: Array<Record<string, unknown>>) => ({
  messageId: 'm-1',
  text,
  ...(content == null ? {} : { content }),
});

describe('proseOf', () => {
  it('joins the text parts alone, trimmed, and ignores a tool call', () => {
    expect(
      proseOf([
        { type: ContentTypes.TEXT, text: '  First.  ' },
        { type: ContentTypes.TOOL_CALL, tool_call: {} },
        { type: ContentTypes.TEXT, text: 'Second.\n' },
        { type: ContentTypes.TEXT, text: '   ' },
      ]),
    ).toBe('First.\n\nSecond.');
    expect(proseOf([])).toBe('');
  });
});

describe('normaliseLetibotMessage', () => {
  it('maps a text-only tool fence into parts and leaves the prose as the message text', () => {
    const message = stored(`Checking the notes.\n${fence('tool', tool)}\nDone.`);
    const normalised = normaliseLetibotMessage(message, { backend: 'letibot', fences: 'tools' });

    expect(normalised.content?.map((part) => part.type)).toEqual([
      ContentTypes.TEXT,
      ContentTypes.TOOL_CALL,
      ContentTypes.TEXT,
    ]);
    expect(normalised.content?.[0]).toEqual({
      type: ContentTypes.TEXT,
      text: 'Checking the notes.',
    });
    expect(normalised.content?.[1]).toMatchObject({
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        type: ToolCallTypes.TOOL_CALL,
        id: 'call_read_1',
        name: 'read_file',
        rawName: 'read',
        label: 'Read',
        outcome: 'ok',
      },
    });
    expect(normalised.content?.[2]).toEqual({ type: ContentTypes.TEXT, text: 'Done.' });
    expect(normalised.text).toBe('Checking the notes.\n\nDone.');
    expect(normalised.text).not.toContain(LETIBOT_FENCE_MARKER);
  });

  it('maps the fence-bearing part in place and keeps the parts around it', () => {
    const native = {
      type: ContentTypes.TOOL_CALL,
      tool_call: { type: ToolCallTypes.TOOL_CALL, id: 'native-1', name: 'search', progress: 1 },
    };
    const message = stored('', [
      { type: ContentTypes.TEXT, text: `Before.\n${fence('tool', tool)}` },
      native,
    ]);
    const normalised = normaliseLetibotMessage(message, { backend: 'letibot', fences: 'tools' });

    expect(normalised.content).toHaveLength(3);
    expect(normalised.content?.[0]).toEqual({ type: ContentTypes.TEXT, text: 'Before.' });
    expect(normalised.content?.[1]).toMatchObject({
      type: ContentTypes.TOOL_CALL,
      tool_call: { id: 'call_read_1' },
    });
    expect(normalised.content?.[2]).toEqual(native);
    // The row was written before parts existed: its text field is the prose the parts say.
    expect(normalised.text).toBe('');
  });

  it('returns a message with no fence unchanged, the same object', () => {
    const message = stored('Just a plain reply.');
    expect(normaliseLetibotMessage(message, { backend: 'letibot', fences: 'tools' })).toBe(message);
  });

  it('leaves a card fence in the text in tools mode', () => {
    const text = `Before.\n${card}\nAfter.`;
    const message = stored(text, [{ type: ContentTypes.TEXT, text }]);
    const normalised = normaliseLetibotMessage(message, { backend: 'letibot', fences: 'tools' });

    expect(normalised.content).toHaveLength(1);
    expect(normalised.content?.[0]).toMatchObject({ type: ContentTypes.TEXT });
    expect((normalised.content?.[0] as { text: string }).text).toContain('letibot-card');
    expect(normalised.text).toBe(text);
  });
});

/** Stored rows as messages written before P2 look in the database. */
describe('old letibot messages', () => {
  const v1 = {
    version: 1,
    id: 'call_old_1',
    name: 'bash',
    target: 'cargo test',
    outcome: 'ok',
    summary: '412 passed',
    output: 'test result: ok. 412 passed\n',
  };
  const textOf = (part: unknown) => (part as { text?: string }).text ?? '';

  it('maps a text-only row whose content is the schema default, an empty list', () => {
    const message = stored(`Running the tests.\n${fence('tool', tool)}\nAll green.`, []);
    const normalised = normaliseLetibotMessage(message, { backend: 'letibot', fences: 'tools' });
    expect(normalised.content?.map((part) => part.type)).toEqual([
      ContentTypes.TEXT,
      ContentTypes.TOOL_CALL,
      ContentTypes.TEXT,
    ]);
    expect(normalised.text).toBe('Running the tests.\n\nAll green.');
  });

  it('reads a version 1 fence and drops the readable line an older head wrote under it', () => {
    const text = `Testing.\n${fence('tool', v1)}\n> bash: cargo test - ok, 412 passed\nDone.`;
    const normalised = normaliseLetibotMessage(stored(text, []), {
      backend: 'letibot',
      fences: 'tools',
    });
    const call = normalised.content?.find((part) => part.type === ContentTypes.TOOL_CALL);
    expect(call).toMatchObject({
      tool_call: { id: 'call_old_1', name: 'bash_tool', rawName: 'bash', outcome: 'ok' },
    });
    const prose = (normalised.content ?? []).map(textOf).join('\n');
    expect(prose).not.toContain('> bash:');
    expect(prose).not.toContain(LETIBOT_FENCE_MARKER);
  });

  it('maps the tool and keeps a settled card for the card line that still reads it', () => {
    const settled = card.replace('"settled":false', '"settled":true');
    const text = `${fence('tool', tool)}\n${settled}`;
    const normalised = normaliseLetibotMessage(stored(text, []), {
      backend: 'letibot',
      fences: 'tools',
    });
    expect(normalised.content?.[0]).toMatchObject({ type: ContentTypes.TOOL_CALL });
    const rest = (normalised.content ?? []).slice(1).map(textOf).join('\n');
    expect(rest).toContain('letibot-card');
    expect(rest).toContain('"settled":true');
    expect(rest).not.toContain('letibot-tool');
  });

  it('returns the legacy headline form, which has no fence, as it went in', () => {
    const legacy = stored(
      '**The session asks a question**\nwhich?\n1. postgres\n\nReply with an option number.',
      [],
    );
    expect(normaliseLetibotMessage(legacy, { backend: 'letibot', fences: 'tools' })).toBe(legacy);
  });

  it('never hands a fence that was cut mid-stream to the browser as text', () => {
    const cut = `Reading.\n\`\`\`letibot-tool\n{"version":2,"id":"call_cut","name":"read","outp`;
    const normalised = normaliseLetibotMessage(stored(cut, []), {
      backend: 'letibot',
      fences: 'tools',
    });
    const shown = (normalised.content ?? []).map(textOf).join('\n');
    expect(shown).toContain('Reading.');
    expect(shown).not.toContain(LETIBOT_FENCE_MARKER);
    expect(shown).not.toContain('"version"');
  });
});

describe('normaliseLetibotMessages', () => {
  it('maps every message of a read, and an absent read is no messages', () => {
    const one = stored(`A.\n${fence('tool', tool)}`);
    const two = stored('Plain.');
    const mapped = normaliseLetibotMessages([one, two], { fences: 'tools' });
    expect(mapped).toHaveLength(2);
    expect(mapped[0].content?.some((part) => part.type === ContentTypes.TOOL_CALL)).toBe(true);
    expect(mapped[1]).toBe(two);
    expect(normaliseLetibotMessages(null)).toEqual([]);
    expect(normaliseLetibotMessages(undefined)).toEqual([]);
  });
});
