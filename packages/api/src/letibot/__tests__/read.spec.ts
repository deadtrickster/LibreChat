/**
 * The stored-message read path: a reply that still carries the head's fences in its text is
 * normalised at the boundary with the live stream's own mapper, so the browser is never handed a
 * fence, and a message with no fence comes back as it went in.
 */
import { ContentTypes, ToolCallTypes } from 'librechat-data-provider';
import {
  LETIBOT_FENCE_MARKER,
  letibotPromptParts,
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

  it('maps the tool and a settled card to their parts', () => {
    const settled = card
      .replace('"settled":false', '"settled":true')
      .replace('"note":""', '"note":"answered in this chat"');
    const text = `${fence('tool', tool)}\n${settled}`;
    const normalised = normaliseLetibotMessage(stored(text, []), { backend: 'letibot' });
    expect(normalised.content?.map((part) => part.type)).toEqual([
      ContentTypes.TOOL_CALL,
      ContentTypes.CARD,
    ]);
    expect(normalised.content?.[1]).toMatchObject({
      card: {
        kind: 'question',
        decision: { status: 'answered', note: 'answered in this chat' },
      },
    });
    expect(JSON.stringify(normalised.content)).not.toContain(LETIBOT_FENCE_MARKER);
  });

  it('leaves the legacy headline form in tools mode, which reads only tool fences', () => {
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

/** Every fence kind and the fence-less forms, as a read hands them to the browser. */
describe('old letibot messages read as parts', () => {
  const letibot = (text: string, extra: Record<string, unknown> = {}) => ({
    messageId: 'm-9',
    endpoint: 'letibot',
    model: 'e2e-session@staging',
    isCreatedByUser: false,
    text,
    content: [] as Array<Record<string, unknown>>,
    ...extra,
  });
  const read = (message: ReturnType<typeof letibot>) =>
    normaliseLetibotMessage(message, { backend: 'letibot', userId: 'u-1' });
  const types = (message: { content?: Array<{ type?: string }> | null }) =>
    (message.content ?? []).map((part) => part.type);

  it('reads an open card as the shared card part, named by the id the message carries', () => {
    const normalised = read(
      letibot(`One question.\n${card}`, { metadata: { letibotReqId: 'req-7' } }),
    );
    expect(types(normalised)).toEqual([ContentTypes.TEXT, ContentTypes.CARD]);
    expect(normalised.content?.[1]).toMatchObject({
      type: ContentTypes.CARD,
      card: {
        kind: 'question',
        variant: 'question',
        body: 'which database should the migration target?',
        options: [{ number: 1, label: 'postgres', optionId: null }],
        decision: { id: 'req-7', status: 'open' },
      },
    });
    expect(normalised.text).toBe('One question.');
  });

  it('keeps the guard verdict a permission card carries, and drops one that is not a verdict', () => {
    const advice = {
      consulted: true,
      would: 'refuse',
      by: 'guard',
      basis: 'b',
      cites: [],
      latency_ms: 3,
    };
    const permission = (extra: Record<string, unknown>) =>
      fence('card', {
        version: 1,
        kind: 'permission',
        title: 'T',
        body: 'B',
        options: [],
        ...extra,
      });
    const [kept] = read(letibot(permission({ advice }))).content ?? [];
    expect(kept).toMatchObject({
      card: { advice: { would: 'refuse', latencyMs: 3, unsure: null } },
    });
    const [dropped] = read(letibot(permission({ advice: { basis: 'no verdict' } }))).content ?? [];
    expect((dropped as { card: Record<string, unknown> }).card).not.toHaveProperty('advice');
  });

  it("reads a notice, head-api's code as its kind and a harness note's label kept", () => {
    const notice = fence('notice', {
      version: 1,
      level: 'warn',
      code: 'provider_stall',
      text: 'The provider has not answered for 90 s.',
      label: '#host · sam@box2',
    });
    const normalised = read(letibot(`Working.\n${notice}\nStill here.`));
    expect(types(normalised)).toEqual([ContentTypes.TEXT, ContentTypes.NOTICE, ContentTypes.TEXT]);
    expect(normalised.content?.[1]).toEqual({
      type: ContentTypes.NOTICE,
      notice: {
        level: 'warn',
        kind: 'provider_stall',
        text: 'The provider has not answered for 90 s.',
        label: '#host · sam@box2',
      },
    });
  });

  it('reads the turn_continues notice last, which is what the recovery offer looks for', () => {
    const notice = fence('notice', {
      version: 1,
      level: 'info',
      code: 'turn_continues',
      text: 'the session is still working',
    });
    const normalised = read(letibot(`Working.\n\n${notice}`));
    expect((normalised.content ?? []).slice(-1)[0]).toMatchObject({
      notice: { kind: 'turn_continues' },
    });
  });

  it('reads a files fence as the changed-file part where it stood', () => {
    const files = fence('files', {
      version: 1,
      files: [{ path: 'src/app.ts', added: 3, removed: 1, created: false }],
    });
    const normalised = read(
      letibot(
        `Done.\n${files}\n<!-- letibot:fallback:start -->\nFiles changed\n<!-- letibot:fallback:end -->`,
      ),
    );
    expect(normalised.content).toEqual([
      { type: ContentTypes.TEXT, text: 'Done.' },
      {
        type: ContentTypes.CHANGED_FILES,
        changed_files: [{ path: 'src/app.ts', added: 3, removed: 1, created: false }],
      },
    ]);
  });

  it("reads media fences side by side as one group, streamed from the message's own session", () => {
    const media = (id: string) =>
      fence('media', {
        version: 1,
        call_id: 'call_pic',
        items: [{ id, kind: 'image', mime: 'image/png', name: `${id}.png`, bytes: 10 }],
      });
    const normalised = read(letibot(`${media('m-1')}\n${media('m-2')}\nBetween.\n${media('m-3')}`));
    expect(types(normalised)).toEqual([ContentTypes.MEDIA, ContentTypes.TEXT, ContentTypes.MEDIA]);
    const [group] = normalised.content as Array<{ tool_media: Array<Record<string, unknown>> }>;
    expect(group.tool_media.map((item) => item.file_id)).toEqual(['m-1', 'm-2']);
    expect(group.tool_media[0]).toMatchObject({
      toolCallId: 'call_pic',
      messageId: 'm-9',
      user: 'u-1',
      filepath: expect.stringContaining('e2e-session%40staging'),
    });
  });

  it('reads a fence of a version it does not know as its readable fallback, never as JSON', () => {
    const text = [
      'Look.',
      fence('card', { version: 9, kind: 'question', title: 'Q' }),
      '<!-- letibot:fallback:start -->',
      '**Which one?**',
      '<!-- letibot:fallback:end -->',
    ].join('\n');
    const shown = JSON.stringify(read(letibot(text)).content);
    expect(shown).toContain('**Which one?**');
    expect(shown).not.toContain('"version"');
  });

  it('reads a card cut mid-stream as a streaming card, never as JSON', () => {
    const cut = `Asking.\n\`\`\`letibot-card\n{"version":1,"kind":"question","title":"Pick","body":"which`;
    const normalised = read(letibot(cut));
    expect(types(normalised)).toEqual([ContentTypes.TEXT, ContentTypes.CARD]);
    expect(normalised.content?.[1]).toMatchObject({
      card: { title: 'Pick', body: 'which', decision: { status: 'streaming' } },
    });
  });

  it('reads the stopped marker of a letibot reply as the stopped notice, and nowhere else', () => {
    const normalised = read(letibot('Half a reply.\n_Stopped._'));
    expect(normalised.content).toEqual([
      { type: ContentTypes.TEXT, text: 'Half a reply.' },
      { type: ContentTypes.NOTICE, notice: { level: 'info', text: 'Stopped.', kind: 'stopped' } },
    ]);
    const native = letibot('Half a reply.\n_Stopped._', { endpoint: 'agents' });
    expect(read(native)).toBe(native);
  });

  it('reads a fence-less card of a letibot reply as the card part with the prose before it', () => {
    const legacy = letibot(
      [
        'Before I go on.',
        '**The session needs permission**',
        'run the migration',
        '`psql -f up.sql`',
        '1. Allow once',
        '2. Allow always _(shown; only answerable from a TUI head)_',
        '3. Deny',
        '',
        'Reply with an option number.',
      ].join('\n'),
      { metadata: { letibotReqId: 'req-old' } },
    );
    const normalised = read(legacy);
    expect(types(normalised)).toEqual([ContentTypes.TEXT, ContentTypes.CARD]);
    expect(normalised.content?.[1]).toMatchObject({
      card: {
        kind: 'permission',
        title: 'The session needs permission',
        body: 'run the migration',
        target: 'psql -f up.sql',
        decision: { id: 'req-old', status: 'open' },
      },
    });
    const options = (
      normalised.content?.[1] as { card: { options: Array<Record<string, unknown>> } }
    ).card.options;
    expect(options.map((option) => [option.label, option.disabled])).toEqual([
      ['Allow once', false],
      ['Allow always', true],
      ['Deny', false],
    ]);
    expect(normalised.text).toBe('Before I go on.');
  });

  it('reads a settled fence-less card as answered, and a text part holding one in place', () => {
    const text =
      '**The session asks a question**\nwhich?\n1. postgres\n_(answered in a terminal head)_';
    const normalised = read(letibot(text, { content: [{ type: ContentTypes.TEXT, text }] }));
    expect(normalised.content).toEqual([
      expect.objectContaining({
        type: ContentTypes.CARD,
        card: expect.objectContaining({
          decision: expect.objectContaining({
            status: 'answered',
            note: 'answered in a terminal head',
          }),
        }),
      }),
    ]);
  });

  it('leaves a headline in a chat that is not letibot alone', () => {
    const other = letibot('**The session asks a question**\nwhich?\n1. postgres', {
      endpoint: 'openAI',
    });
    expect(read(other)).toBe(other);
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

describe('letibotPromptParts', () => {
  it('reads a card, a notice, a file list and media as the lines the head writes for them', () => {
    const message = {
      content: [
        { type: ContentTypes.TEXT, text: 'One question.' },
        {
          type: ContentTypes.CARD,
          card: {
            title: 'The session asks a question',
            body: 'which database?',
            decision: { status: 'answered', answer: 'postgres' },
          },
        },
        { type: ContentTypes.NOTICE, notice: { level: 'warn', text: 'Still waiting.' } },
        {
          type: ContentTypes.CHANGED_FILES,
          changed_files: [{ path: 'a.ts', added: 1, removed: 0, created: true }],
        },
        { type: ContentTypes.MEDIA, tool_media: [{ filename: 'a.png' }] },
      ],
    };
    expect(letibotPromptParts(message)).toBe(true);
    expect(message.content).toEqual([
      { type: ContentTypes.TEXT, text: 'One question.' },
      {
        type: ContentTypes.TEXT,
        text: '**The session asks a question**\nwhich database?\n_(answered: postgres)_',
      },
      { type: ContentTypes.TEXT, text: 'Still waiting.' },
      { type: ContentTypes.TEXT, text: 'Files changed: a.ts (+1 -0)' },
      { type: ContentTypes.TEXT, text: 'media: a.png' },
    ]);
    const plain = { content: [{ type: ContentTypes.TEXT, text: 'x' }] };
    expect(letibotPromptParts(plain)).toBe(false);
  });
});
