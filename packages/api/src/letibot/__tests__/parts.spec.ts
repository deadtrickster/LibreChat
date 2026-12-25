/**
 * The mapper against the head's own goldens: the real completion fixtures of the e2e mock, the
 * card and tool shapes the head writes, the v2 contract and the media fence, every fence kind,
 * a fence split across chunks, a half-open card, and the rule that an unknown fence stays readable.
 */
import fs from 'fs';
import path from 'path';
import { ContentTypes, ToolCallTypes, letibotMediaPath } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import {
  bridgeMCPToolName,
  bridgeToolName,
  createLetibotStreamMapper,
  foldLetibotEvents,
  mapLetibotContent,
} from '../parts';
import type { LetibotMapperEvent, LetibotMapperOptions, LetibotMapperResult } from '../parts';

const FIXTURES = path.resolve(__dirname, '../../../../../e2e/staging/mock/fixtures/head_api');
const OPTIONS: LetibotMapperOptions = {
  backend: 'letibot',
  messageId: 'msg-1',
  userId: 'user-0001',
  endpoint: 'letibot',
  model: 'media@staging',
};

const FALLBACK_START = '<!-- letibot:fallback:start -->';
const FALLBACK_END = '<!-- letibot:fallback:end -->';

/** One fence block, the way head-api writes it. */
const fence = (tag: string, contract: unknown): string =>
  `\`\`\`letibot-${tag}\n${JSON.stringify(contract)}\n\`\`\``;

/** The readable block a plain OpenAI client draws instead of the contract. */
const fallback = (...lines: string[]): string =>
  [FALLBACK_START, ...lines, FALLBACK_END].join('\n');

/** The `delta.content` strings of an SSE fixture, in order (the mock's placeholders are inside other fields). */
function sseDeltas(file: string): string[] {
  const raw = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
  const deltas: string[] = [];
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data: ')) {
      continue;
    }
    const payload = line.slice('data: '.length).trim();
    if (payload === '[DONE]') {
      continue;
    }
    const content = /"content":("(?:[^"\\]|\\.)*")/.exec(payload);
    if (content) {
      deltas.push(JSON.parse(content[1]));
    }
  }
  return deltas;
}

function streamParts(
  deltas: string[],
  options: LetibotMapperOptions = OPTIONS,
): LetibotMapperResult {
  const mapper = createLetibotStreamMapper(options);
  const events: LetibotMapperEvent[] = [];
  for (const delta of deltas) {
    events.push(...mapper.push(delta));
  }
  events.push(...mapper.finish());
  return foldLetibotEvents(events);
}

/** Split a string into fixed-size pieces: the arbitrary chunk boundaries a stream may arrive in. */
function chunks(value: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < value.length; i += size) {
    out.push(value.slice(i, i + size));
  }
  return out;
}

/** The mapped text and tool parts are native union parts as they stand. */
const asNative = (part: LetibotMapperResult['parts'][number]): TMessageContentParts | null => {
  if (part.type === ContentTypes.TEXT || part.type === ContentTypes.TOOL_CALL) {
    return part;
  }
  return null;
};

/** Every string a person could read in the result, for the "never JSON" assertions. */
function readableText(result: LetibotMapperResult): string {
  return result.parts
    .map((part) => {
      if (part.type === ContentTypes.TEXT) {
        return part.text;
      }
      if (part.type === ContentTypes.TOOL_CALL) {
        return part.tool_call.output;
      }
      return JSON.stringify(part);
    })
    .join('\n');
}

describe('the head goldens', () => {
  const deltas = sseDeltas('completion-edit-diff.sse');
  const content = deltas.join('');

  it('maps a read, an edit with its structured diff and the turn file list', () => {
    expect(mapLetibotContent(content, OPTIONS)).toEqual({
      parts: [
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            type: ToolCallTypes.TOOL_CALL,
            id: 'call_read_1',
            name: 'read_file',
            rawName: 'read',
            args: { path: 'notes.txt' },
            output: '     1| one\n     2| two\n     3| four\n',
            progress: 1,
            runStepStatus: 'completed',
            outcome: 'ok',
            summary: '1| one',
            target: 'notes.txt',
            bytes: 37,
          },
        },
        {
          type: ContentTypes.TOOL_CALL,
          tool_call: {
            type: ToolCallTypes.TOOL_CALL,
            id: 'call_edit_1',
            name: 'edit_file',
            rawName: 'edit',
            args: {
              path: 'notes.txt',
              old_string: 'two\n',
              new_string: 'TWO\nthree\n',
            },
            output:
              'notes.txt: 1 replacement(s). lines 2–3 differ (1 line(s) replaced by 2); the file went from 3 to 4 lines\n\n     1| one\n     2| TWO\n     3| three\n     4| four\n',
            progress: 1,
            runStepStatus: 'completed',
            outcome: 'ok',
            summary:
              'notes.txt: 1 replacement(s). lines 2–3 differ (1 line(s) replaced by 2); the file went from 3 to 4 lines',
            target: 'notes.txt',
            bytes: 159,
            edits: [
              {
                path: 'notes.txt',
                created: false,
                added: 2,
                removed: 1,
                truncated: false,
                note: '',
                hunks: [
                  {
                    oldStart: 1,
                    oldLines: 3,
                    newStart: 1,
                    newLines: 4,
                    lines: [
                      { op: 'context', old: 1, new: 1, text: 'one' },
                      { op: 'del', old: 2, new: null, text: 'two' },
                      { op: 'add', old: null, new: 2, text: 'TWO' },
                      { op: 'add', old: null, new: 3, text: 'three' },
                      { op: 'context', old: 3, new: 4, text: 'four' },
                    ],
                  },
                ],
              },
            ],
          },
        },
        { type: ContentTypes.TEXT, text: 'done-marker' },
        {
          type: ContentTypes.CHANGED_FILES,
          changed_files: [{ path: 'notes.txt', added: 2, removed: 1, created: false }],
        },
      ],
      changedFiles: [{ path: 'notes.txt', added: 2, removed: 1, created: false }],
      attachments: [],
    });
  });

  it('drops the readable fallback of a known fence rather than drawing it', () => {
    expect(readableText(mapLetibotContent(content, OPTIONS))).not.toContain('read: notes.txt');
    expect(readableText(mapLetibotContent(content, OPTIONS))).not.toContain('Files changed');
  });

  it('maps the same parts from the fixture deltas, fed one at a time', () => {
    expect(streamParts(deltas)).toEqual(mapLetibotContent(content, OPTIONS));
  });

  it('maps the same parts from any chunk boundary, including mid-fence', () => {
    const whole = mapLetibotContent(content, OPTIONS);
    for (const size of [1, 2, 3, 7, 13, 64]) {
      expect(streamParts(chunks(content, size))).toEqual(whole);
    }
    const byLine = content.split(/(?<=\n)/);
    expect(streamParts(byLine)).toEqual(whole);
  });

  it('maps a write to create_file with its file created', () => {
    const write = sseDeltas('completion-write-new-file.sse').join('');
    const mapped = mapLetibotContent(write, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual([
      ContentTypes.TOOL_CALL,
      ContentTypes.TEXT,
      ContentTypes.CHANGED_FILES,
    ]);
    const call = mapped.parts[0];
    if (call.type !== ContentTypes.TOOL_CALL) {
      throw new Error('a tool part');
    }
    expect(call.tool_call.name).toBe('create_file');
    expect(call.tool_call.rawName).toBe('write');
    expect(call.tool_call.args).toEqual({ path: 'new.rs', content: 'fn a() {}\nfn b() {}\n' });
    expect(call.tool_call.edits?.[0]).toMatchObject({ path: 'new.rs', created: true, added: 2 });
    expect(mapped.changedFiles).toEqual([{ path: 'new.rs', added: 2, removed: 0, created: true }]);
    expect(streamParts(chunks(write, 5))).toEqual(mapped);
  });
});

describe('tool fence versions', () => {
  /** The mock's v1 contract (`e2e/staging/mock/server.py` HEAD_TOOL): no args, no sizes, no label. */
  const v1 = {
    version: 1,
    id: 'call_read_1',
    name: 'read',
    target: 'notes.txt',
    outcome: 'ok',
    summary: '1| 412 passed',
    output: '     1| 412 passed\n',
  };

  it('reads a v1 fence: no arguments, no sizes and no label to carry', () => {
    const content = `${fence('tool', v1)}\n${fallback('> read: notes.txt - ok, 1| 412 passed')}\n`;
    const [part] = mapLetibotContent(content, OPTIONS).parts;
    expect(part).toEqual({
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        type: ToolCallTypes.TOOL_CALL,
        id: 'call_read_1',
        name: 'read_file',
        rawName: 'read',
        args: {},
        output: '     1| 412 passed\n',
        progress: 1,
        runStepStatus: 'completed',
        outcome: 'ok',
        summary: '1| 412 passed',
        target: 'notes.txt',
      },
    });
  });

  it('carries the head’s timing as the native run step’s duration and close time', () => {
    const timed = { ...v1, started_ms: 1_766_000_000_000, duration_ms: 2_350 };
    const [part] = mapLetibotContent(fence('tool', timed), OPTIONS).parts;
    expect(part).toMatchObject({
      tool_call: { runStepDurationMs: 2_350, runStepClosedAt: 1_766_000_002_350 },
    });

    // A duration alone still shows; a close time needs both.
    const [durationOnly] = mapLetibotContent(
      fence('tool', { ...v1, duration_ms: 0 }),
      OPTIONS,
    ).parts;
    expect(durationOnly).toMatchObject({ tool_call: { runStepDurationMs: 0 } });
    expect(durationOnly).not.toHaveProperty('tool_call.runStepClosedAt');
  });

  it('reads a missing or unreadable timing as no duration, never as 0', () => {
    for (const timing of [{}, { duration_ms: null }, { duration_ms: '12' }, { duration_ms: -5 }]) {
      const [part] = mapLetibotContent(
        fence('tool', { ...v1, started_ms: 1_766_000_000_000, ...timing }),
        OPTIONS,
      ).parts;
      expect(part).not.toHaveProperty('tool_call.runStepDurationMs');
      expect(part).not.toHaveProperty('tool_call.runStepClosedAt');
    }
  });

  it('reads a v2 fence: label, real arguments and the output size', () => {
    const v2 = {
      version: 2,
      id: 'call_read_pic',
      name: 'read',
      target: 'shot.png',
      outcome: 'ok',
      summary: 'shot.png — image image/png 8×8 · 0 KiB',
      output: 'shot.png — image image/png 8×8 · 0 KiB\n',
      output_bytes: 201,
      output_truncated: false,
      args: { path: 'shot.png' },
      args_bytes: 19,
      args_truncated: false,
      label: 'Read',
    };
    const [part] = mapLetibotContent(`${fence('tool', v2)}\n`, OPTIONS).parts;
    if (part.type !== ContentTypes.TOOL_CALL) {
      throw new Error('a tool part');
    }
    expect(part.tool_call).toMatchObject({
      name: 'read_file',
      rawName: 'read',
      label: 'Read',
      args: { path: 'shot.png' },
      bytes: 201,
    });
    expect(part.tool_call.truncated).toBeUndefined();
    expect(part.tool_call.payloadRef).toBeUndefined();
  });

  it('says a cut call is truncated and names the payload a full read would use', () => {
    const cut = {
      version: 2,
      id: 'call_bash_1',
      name: 'bash',
      target: '',
      outcome: 'ok',
      summary: 'ran',
      output: 'line 1\n',
      output_bytes: 90_000,
      output_truncated: true,
      args: '{"command":"cargo test --workspace --all-targets"',
      args_bytes: 41,
      args_truncated: true,
    };
    const [part] = mapLetibotContent(`${fence('tool', cut)}\n`, OPTIONS).parts;
    if (part.type !== ContentTypes.TOOL_CALL) {
      throw new Error('a tool part');
    }
    expect(part.tool_call).toMatchObject({
      name: 'bash_tool',
      args: '{"command":"cargo test --workspace --all-targets"',
      truncated: true,
      bytes: 90_000,
      payloadRef: 'call_bash_1',
    });
  });

  it('names the head spill locator when the result spilled', () => {
    const spilled = {
      version: 2,
      id: 'call_bash_2',
      name: 'bash',
      outcome: 'ok',
      output: 'preview\n',
      output_bytes: 500,
      output_truncated: true,
      spill: '0123456789abcdef',
    };
    const [part] = mapLetibotContent(`${fence('tool', spilled)}\n`, OPTIONS).parts;
    if (part.type !== ContentTypes.TOOL_CALL) {
      throw new Error('a tool part');
    }
    expect(part.tool_call.payloadRef).toBe('0123456789abcdef');
    expect(part.tool_call.truncated).toBe(true);
  });

  it('reads the outcome into the part’s run step status', () => {
    const statusOf = (outcome: string): string | undefined => {
      const contract = { ...v1, outcome };
      const [part] = mapLetibotContent(`${fence('tool', contract)}\n`, OPTIONS).parts;
      return part.type === ContentTypes.TOOL_CALL ? part.tool_call.runStepStatus : undefined;
    };
    expect(statusOf('ok')).toBe('completed');
    expect(statusOf('abstained')).toBe('completed');
    expect(statusOf('failed')).toBe('failed');
    expect(statusOf('denied')).toBe('failed');
    expect(statusOf('timeout')).toBe('failed');
  });
});

describe('the tool-name bridge', () => {
  it('routes the head’s names to the native registry’s renderers', () => {
    expect(bridgeToolName('read')).toBe('read_file');
    expect(bridgeToolName('edit')).toBe('edit_file');
    expect(bridgeToolName('write')).toBe('create_file');
    expect(bridgeToolName('bash')).toBe('bash_tool');
    expect(bridgeToolName('set_memory')).toBe('set_memory');
    expect(bridgeToolName('delete_memory')).toBe('delete_memory');
  });

  it('leaves a name the registry already knows, or does not know, unchanged', () => {
    expect(bridgeToolName('read_file')).toBe('read_file');
    expect(bridgeToolName('web_search')).toBe('web_search');
    expect(bridgeToolName('mcp_thing')).toBe('mcp_thing');
  });

  it('reads a mounted MCP id as the registry’s own key, server and all', () => {
    expect(bridgeMCPToolName('mcp__cad__render_scad')).toBe('render_scad_mcp_cad');
    expect(bridgeMCPToolName('mcp__oracle__ask_code')).toBe('ask_code_mcp_oracle');
    /** A server name tool keys escape is normalized the way the registry's keys are. */
    expect(bridgeMCPToolName('mcp__my server__do_it')).toBe('do_it_mcp_my_server');
    expect(bridgeMCPToolName('mcp__cad')).toBeNull();
    expect(bridgeMCPToolName('mcp__cad__')).toBeNull();
    expect(bridgeMCPToolName('read')).toBeNull();
    expect(bridgeToolName('mcp__cad__render_scad')).toBe('render_scad_mcp_cad');
  });

  it('keeps the head’s own id beside the bridged name on the part', () => {
    const contract = {
      version: 2,
      id: 'call_cube_1',
      name: 'mcp__cad__render_scad',
      target: 'cube',
      outcome: 'ok',
      output: 'rendered cube\n',
      args: { name: 'cube' },
      args_bytes: 15,
      args_truncated: false,
      output_bytes: 14,
      output_truncated: false,
    };
    const [part] = mapLetibotContent(`${fence('tool', contract)}\n`, OPTIONS).parts;
    const toolCall = part.type === ContentTypes.TOOL_CALL ? part.tool_call : undefined;
    expect(toolCall?.name).toBe('render_scad_mcp_cad');
    expect(toolCall?.rawName).toBe('mcp__cad__render_scad');
    expect(toolCall?.target).toBe('cube');
  });

  it('draws apply_patch as create_file only when it creates files and removes nothing', () => {
    const patch = {
      path: 'a.rs',
      added: 2,
      removed: 0,
      truncated: false,
      hunks: [],
      note: '',
    };
    expect(bridgeToolName('apply_patch', [{ ...patch, created: true }])).toBe('create_file');
    expect(bridgeToolName('apply_patch', [{ ...patch, created: false }])).toBe('edit_file');
    expect(bridgeToolName('apply_patch', [{ ...patch, created: true, removed: 1 }])).toBe(
      'edit_file',
    );
    expect(bridgeToolName('apply_patch')).toBe('edit_file');
  });

  it('keeps the head’s own name on the part and maps only the name it routes on', () => {
    const contract = {
      version: 2,
      id: 'call_bash_1',
      name: 'bash',
      outcome: 'ok',
      output: 'ok\n',
      args: { command: 'ls' },
    };
    const [part] = mapLetibotContent(`${fence('tool', contract)}\n`, OPTIONS).parts;
    if (part.type !== ContentTypes.TOOL_CALL) {
      throw new Error('a tool part');
    }
    expect(part.tool_call.name).toBe('bash_tool');
    expect(part.tool_call.rawName).toBe('bash');
  });
});

describe('cards', () => {
  /** `crates/bridge/tests/fixtures/head_api/completion-own-question.sse` in the head's own tree. */
  const question = {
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
    owner: 'session',
  };
  const cardFallback = fallback(
    '**The session asks a question**',
    'which database should the migration target?',
    '_the schema depends on it_',
    '1. postgres',
    '2. sqlite',
    '',
    'Answer from the card dock: an option number or its label, or your own words (Reply…).',
  );

  it('maps a question card and drops the readable fallback beside it', () => {
    const mapped = mapLetibotContent(`${fence('card', question)}\n${cardFallback}\n`, OPTIONS);
    expect(mapped).toEqual({
      parts: [
        {
          type: 'card',
          card: {
            kind: 'question',
            variant: 'question',
            title: 'The session asks a question',
            body: 'which database should the migration target?',
            because: 'the schema depends on it',
            target: '',
            options: [
              { number: 1, label: 'postgres', optionId: null, kind: 'choice', disabled: false },
              { number: 2, label: 'sqlite', optionId: null, kind: 'choice', disabled: false },
            ],
            optionsNote: '',
            reply: true,
            freeText: true,
            masked: false,
            decision: { id: '', status: 'open', answer: '' },
          },
        },
      ],
      changedFiles: [],
      attachments: [],
    });
  });

  it('names the card by the message’s req id when the message carries one', () => {
    const mapped = mapLetibotContent(`${fence('card', question)}\n`, {
      ...OPTIONS,
      reqId: 'req-e2e-1',
    });
    const [part] = mapped.parts;
    if (part.type !== 'card') {
      throw new Error('a card part');
    }
    expect(part.card.decision.id).toBe('req-e2e-1');
  });

  it('prefers the fence’s own req_id over the message’s', () => {
    const fenced = { ...question, req_id: 'req-from-fence' };
    const [part] = mapLetibotContent(`${fence('card', fenced)}\n`, {
      ...OPTIONS,
      reqId: 'req-from-metadata',
    }).parts;
    if (part.type !== 'card') {
      throw new Error('a card part');
    }
    expect(part.card.decision.id).toBe('req-from-fence');
  });

  it('reads a settled card: answered, with its answer and the head’s note', () => {
    const settled = {
      ...question,
      settled: true,
      answer: 'postgres',
      note: 'answered in a terminal head',
    };
    const [part] = mapLetibotContent(`${fence('card', settled)}\n`, OPTIONS).parts;
    if (part.type !== 'card') {
      throw new Error('a card part');
    }
    expect(part.card.decision).toEqual({
      id: '',
      status: 'answered',
      answer: 'postgres',
      note: 'answered in a terminal head',
    });
  });

  it('keeps a permission card’s option ids, kinds and disabled rungs', () => {
    const permission = {
      version: 1,
      kind: 'permission',
      title: 'The session needs permission',
      body: 'run `rm -rf build`',
      because: 'it deletes a directory',
      target: 'bash',
      options: [
        { number: 1, label: 'Allow once', option_id: 'allow', kind: 'choice', disabled: false },
        {
          number: 2,
          label: 'Always allow',
          option_id: 'always',
          kind: 'allow_always',
          disabled: true,
        },
      ],
      options_note: '2 adds a rule',
      reply: false,
      free_text: false,
      settled: false,
      note: '',
    };
    const [part] = mapLetibotContent(`${fence('card', permission)}\n`, OPTIONS).parts;
    if (part.type !== 'card') {
      throw new Error('a card part');
    }
    expect(part.card.kind).toBe('permission');
    expect(part.card.optionsNote).toBe('2 adds a rule');
    expect(part.card.options[1]).toEqual({
      number: 2,
      label: 'Always allow',
      optionId: 'always',
      kind: 'allow_always',
      disabled: true,
    });
    expect(part.card.reply).toBe(false);
    expect(part.card.freeText).toBe(false);
  });

  it('reads a value card as masked unless the head says otherwise', () => {
    const valueOf = (kind: string, extra: Record<string, unknown> = {}) => {
      const [part] = mapLetibotContent(
        `${fence('card', { ...question, kind, options: [], ...extra })}\n`,
        OPTIONS,
      ).parts;
      if (part.type !== 'card') {
        throw new Error('a card part');
      }
      return part.card;
    };
    expect(valueOf('sudo')).toMatchObject({ kind: 'value', masked: true });
    expect(valueOf('secret')).toMatchObject({ kind: 'value', masked: true });
    expect(valueOf('text')).toMatchObject({ kind: 'value', masked: false });
    expect(valueOf('text', { masked: true })).toMatchObject({ kind: 'value', masked: true });
  });

  it('drops the marker-less fallback an old card message carries after its fence', () => {
    const legacy = [
      `**${question.title}**`,
      question.body,
      `_${question.because}_`,
      '1. postgres',
      '2. sqlite',
      '',
      'Reply with an option number or its label, or reply in your own words.',
    ].join('\n');
    const content = `${fence('card', question)}\n${legacy}\n\nAfter the card.\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual(['card', ContentTypes.TEXT]);
    expect(mapped.parts[1]).toEqual({ type: ContentTypes.TEXT, text: 'After the card.' });
  });

  it('reads a card still streaming as a streaming card with no dock to hold it', () => {
    const open = `\`\`\`letibot-card\n{"version":1,"kind":"question","title":"The session asks a question","body":"which database`;
    const mapped = mapLetibotContent(`One question before I go on.\n${open}`, {
      ...OPTIONS,
      reqId: 'req-e2e-1',
    });
    expect(mapped.parts).toEqual([
      { type: ContentTypes.TEXT, text: 'One question before I go on.' },
      {
        type: 'card',
        card: {
          kind: 'question',
          variant: 'question',
          title: 'The session asks a question',
          body: 'which database',
          because: '',
          target: '',
          options: [],
          optionsNote: '',
          reply: true,
          freeText: true,
          masked: false,
          decision: { id: 'req-e2e-1', status: 'streaming', answer: '' },
        },
      },
    ]);
  });

  it('fills in the streaming card’s default title before any arrived', () => {
    const [part] = mapLetibotContent(
      '```letibot-card\n{"version":1,"kind":"permission"',
      OPTIONS,
    ).parts;
    if (part.type !== 'card') {
      throw new Error('a card part');
    }
    expect(part.card).toMatchObject({
      kind: 'permission',
      title: 'The session needs permission',
      decision: { status: 'streaming' },
    });
  });

  it('maps the mock’s whole reply in order: prose, tool, prose, card', () => {
    const reply = [
      'Reading the notes first.',
      fence('tool', {
        version: 1,
        id: 'call_read_1',
        name: 'read',
        target: 'notes.txt',
        outcome: 'ok',
        summary: '1| 412 passed',
        output: '     1| 412 passed\n',
      }),
      fallback('> read: notes.txt - ok, 1| 412 passed'),
      '',
      'One question before I go on.',
      fence('card', question),
      cardFallback,
      '',
    ].join('\n');
    const mapped = mapLetibotContent(reply, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual([
      ContentTypes.TEXT,
      ContentTypes.TOOL_CALL,
      ContentTypes.TEXT,
      'card',
    ]);
    expect(streamParts(chunks(reply, 3))).toEqual(mapped);
  });
});

describe('media', () => {
  const readTool = {
    version: 2,
    id: 'call_read_pic',
    name: 'read',
    target: 'shot.png',
    outcome: 'ok',
    summary: 'shot.png — image image/png 8×8 · 0 KiB',
    output: 'shot.png — image image/png 8×8 · 0 KiB\n',
    output_bytes: 201,
    output_truncated: false,
    args: { path: 'shot.png' },
    args_bytes: 19,
    args_truncated: false,
    label: 'Read',
  };
  const imageMedia = {
    version: 1,
    call_id: 'call_read_pic',
    items: [
      {
        id: 'm-1',
        kind: 'image',
        mime: 'image/png',
        name: 'shot.png',
        bytes: 332,
        width: 8,
        height: 8,
      },
    ],
  };

  it('maps a media item to an attachment on the call that made it', () => {
    const content = `${fence('tool', readTool)}\n${fallback('> read: shot.png')}\n${fence('media', imageMedia)}\n${fallback('> media: shot.png - image image/png, 8×8, 332 B')}\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual([
      ContentTypes.TOOL_CALL,
      ContentTypes.MEDIA,
    ]);
    expect(mapped.parts[1]).toEqual({ type: ContentTypes.MEDIA, tool_media: mapped.attachments });
    expect(mapped.attachments).toEqual([
      expect.objectContaining({
        file_id: 'm-1',
        filename: 'shot.png',
        filepath: letibotMediaPath('letibot', 'media@staging', 'm-1'),
        type: 'image/png',
        bytes: 332,
        width: 8,
        height: 8,
        messageId: 'msg-1',
        toolCallId: 'call_read_pic',
        user: 'user-0001',
      }),
    ]);
    expect(streamParts(chunks(content, 4))).toEqual(mapped);
  });

  it('maps a model and a video item without a picture’s pixels', () => {
    const content = [
      fence('media', {
        version: 1,
        call_id: 'call_write_stl',
        items: [{ id: 'm-2', kind: 'model', mime: 'model/stl', name: 'cube.stl', bytes: 128 }],
      }),
      fence('media', {
        version: 1,
        call_id: 'call_write_mp4',
        items: [{ id: 'm-3', kind: 'video', mime: 'video/mp4', name: 'clip.mp4', bytes: 29 }],
      }),
      '',
    ].join('\n');
    const { attachments } = mapLetibotContent(content, OPTIONS);
    expect(attachments).toHaveLength(2);
    expect(attachments[0]).toMatchObject({
      file_id: 'm-2',
      type: 'model/stl',
      toolCallId: 'call_write_stl',
    });
    expect(attachments[0]).not.toHaveProperty('width');
    expect(attachments[0].filepath).toBe(letibotMediaPath('letibot', 'media@staging', 'm-2'));
    expect(attachments[1]).toMatchObject({ file_id: 'm-3', toolCallId: 'call_write_mp4' });
    expect(attachments[1].filepath).toBe(letibotMediaPath('letibot', 'media@staging', 'm-3'));
  });

  it('attaches an item naming no call to the message itself', () => {
    const content = `${fence('media', { ...imageMedia, call_id: '' })}\n`;
    const { attachments } = mapLetibotContent(content, OPTIONS);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].toolCallId).toBe('');
  });

  it('degrades a media fence whose items it cannot read to the readable fallback', () => {
    const content = `${fence('media', { version: 1, call_id: 'c', items: [{ id: 'm-1', kind: 'hologram' }] })}\n${fallback('> media: something - hologram')}\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.attachments).toEqual([]);
    expect(mapped.parts).toEqual([
      { type: ContentTypes.TEXT, text: '> media: something - hologram' },
    ]);
  });
});

describe('notices', () => {
  const notice = {
    version: 1,
    level: 'warn',
    kind: 'stall',
    text: 'The provider has not answered for 90 s; the turn is parked until it does.',
    since_ms: 1_734_567_890_000,
    model: 'e2e-session@staging/box',
  };

  it('maps a notice fence to a notice part', () => {
    const content = `${fence('notice', notice)}\n\nStill waiting on the provider.\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts).toEqual([
      {
        type: 'notice',
        notice: {
          level: 'warn',
          kind: 'stall',
          text: notice.text,
          sinceMs: notice.since_ms,
          model: notice.model,
        },
      },
      { type: ContentTypes.TEXT, text: 'Still waiting on the provider.' },
    ]);
    expect(streamParts(chunks(content, 6))).toEqual(mapped);
  });

  it('counts an age back from when the stream arrived, and drops it from stored text', () => {
    const aged = { ...notice, since_ms: 90_000 };
    const content = `${fence('notice', aged)}\n`;
    const live = mapLetibotContent(content, { ...OPTIONS, receivedAt: 1_800_000_000_000 });
    expect(live.parts[0]).toMatchObject({ notice: { sinceMs: 1_800_000_000_000 - 90_000 } });
    const stored = mapLetibotContent(content, OPTIONS);
    expect(stored.parts[0]).not.toHaveProperty('notice.sinceMs');
    const zero = mapLetibotContent(`${fence('notice', { ...notice, since_ms: 0 })}\n`, {
      ...OPTIONS,
      receivedAt: 1_800_000_000_000,
    });
    expect(zero.parts[0]).not.toHaveProperty('notice.sinceMs');
  });

  it('reads a level it does not know as info', () => {
    const [part] = mapLetibotContent(
      `${fence('notice', { ...notice, level: 'loud' })}\n`,
      OPTIONS,
    ).parts;
    expect(part).toMatchObject({ type: 'notice', notice: { level: 'info' } });
  });

  it('leaves out a since time or model the notice did not carry', () => {
    const [part] = mapLetibotContent(
      `${fence('notice', { version: 1, level: 'info', text: 'Resumed.' })}\n`,
      OPTIONS,
    ).parts;
    expect(part).toEqual({ type: 'notice', notice: { level: 'info', text: 'Resumed.' } });
  });

  it('maps the stop marker to an info notice instead of italic text', () => {
    const mapped = mapLetibotContent('Stopped mid-turn.\n\n_Stopped._', OPTIONS);
    expect(mapped.parts).toEqual([
      { type: ContentTypes.TEXT, text: 'Stopped mid-turn.' },
      { type: 'notice', notice: { level: 'info', kind: 'stopped', text: 'Stopped.' } },
    ]);
  });

  it('keeps prose that merely starts like the marker or a fence', () => {
    const content = '_Stopped here._\n```js\nconst a = 1;\n```\n';
    expect(mapLetibotContent(content, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: '_Stopped here._\n```js\nconst a = 1;\n```' },
    ]);
  });
});

describe('files', () => {
  it('carries a files fence as a changed-files part where it arrived', () => {
    const content = `Done.\n${fence('files', {
      version: 1,
      files: [
        { path: 'cube.stl', added: 9, removed: 0, created: true },
        { path: 'clip.mp4', added: 1, removed: 0, created: true },
      ],
    })}\n${fallback('Files changed: `cube.stl` (+9 -0), `clip.mp4` (+1 -0)')}\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts).toEqual([
      { type: ContentTypes.TEXT, text: 'Done.' },
      { type: ContentTypes.CHANGED_FILES, changed_files: mapped.changedFiles },
    ]);
    expect(mapped.changedFiles).toEqual([
      { path: 'cube.stl', added: 9, removed: 0, created: true },
      { path: 'clip.mp4', added: 1, removed: 0, created: true },
    ]);
  });

  it('collects every files fence of a turn in order', () => {
    const content = `${fence('files', { version: 1, files: [{ path: 'a', added: 1, removed: 0, created: true }] })}\n${fence('files', { version: 1, files: [{ path: 'b', added: 2, removed: 1, created: false }] })}\n`;
    expect(mapLetibotContent(content, OPTIONS).changedFiles.map((file) => file.path)).toEqual([
      'a',
      'b',
    ]);
  });

  it('drops the marker-less fallback line of an old tool fence', () => {
    const content = [
      fence('tool', {
        version: 1,
        id: 'call_read_1',
        name: 'read',
        target: 'notes.txt',
        outcome: 'ok',
        summary: '1| 412 passed',
        output: '     1| 412 passed\n',
      }),
      '> read: notes.txt - ok, 1| 412 passed',
      'Next line.',
      '',
    ].join('\n');
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual([
      ContentTypes.TOOL_CALL,
      ContentTypes.TEXT,
    ]);
    expect(mapped.parts[1]).toEqual({ type: ContentTypes.TEXT, text: 'Next line.' });
  });
});

describe('the degradation rule', () => {
  const tool = {
    version: 2,
    id: 'call_1',
    name: 'read',
    target: 'a.txt',
    outcome: 'ok',
    output: 'x\n',
    args: { path: 'a.txt' },
  };
  const readableLine = '> read: a.txt - ok, x';
  const json = JSON.stringify(tool);

  it('keeps the readable fallback of a fence version it does not know, and drops the JSON', () => {
    const content = `${fence('tool', { ...tool, version: 3 })}\n${fallback(readableLine)}\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts).toEqual([{ type: ContentTypes.TEXT, text: readableLine }]);
    expect(readableText(mapped)).not.toContain(json);
    expect(readableText(mapped)).not.toContain('"version"');
  });

  it('degrades a card fence of an unknown version the same way', () => {
    const content = `${fence('card', { version: 2, kind: 'question', title: 'Ask' })}\n${fallback('**Ask**', 'Which one?')}\n`;
    expect(mapLetibotContent(content, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: '**Ask**\nWhich one?' },
    ]);
  });

  it('degrades an unknown letibot-* fence tag', () => {
    const content = `${fence('diagram', { version: 1, nodes: [1, 2] })}\n${fallback('> diagram: three nodes')}\n`;
    expect(mapLetibotContent(content, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: '> diagram: three nodes' },
    ]);
  });

  it('degrades a contract it cannot read: a tool without a name, or with no JSON at all', () => {
    const unnamed = `${fence('tool', { version: 2, id: 'call_1' })}\n${fallback(readableLine)}\n`;
    expect(mapLetibotContent(unnamed, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: readableLine },
    ]);
    const broken = `\`\`\`letibot-tool\n{"version":2,"name":\n\`\`\`\n${fallback(readableLine)}\n`;
    expect(mapLetibotContent(broken, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: readableLine },
    ]);
  });

  it('drops an unreadable fence that carries no fallback rather than letting JSON reach the reply', () => {
    const content = `Before.\n${fence('tool', { ...tool, version: 9 })}\nAfter.\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts).toEqual([{ type: ContentTypes.TEXT, text: 'Before.\nAfter.' }]);
    expect(readableText(mapped)).not.toContain('"version"');
  });

  it('degrades a notice whose text is empty', () => {
    const content = `${fence('notice', { version: 1, level: 'warn', text: '   ' })}\n${fallback('The provider said something.')}\n`;
    expect(mapLetibotContent(content, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: 'The provider said something.' },
    ]);
  });

  it('keeps the readable fallback of an unreadable fence whose markers never closed', () => {
    const content = `${fence('tool', { ...tool, version: 3 })}\n${FALLBACK_START}\n${readableLine}\n`;
    expect(mapLetibotContent(content, OPTIONS).parts).toEqual([
      { type: ContentTypes.TEXT, text: readableLine },
    ]);
  });
});

describe('the streaming boundary', () => {
  it('passes prose through as it arrives', () => {
    const mapper = createLetibotStreamMapper(OPTIONS);
    expect(mapper.push('Reading ')).toEqual([{ type: 'text', text: 'Reading ' }]);
    expect(mapper.push('the notes.')).toEqual([{ type: 'text', text: 'the notes.' }]);
    expect(mapper.finish()).toEqual([]);
  });

  it('holds only a line that may still become a fence opener', () => {
    const mapper = createLetibotStreamMapper(OPTIONS);
    expect(mapper.push('```leti')).toEqual([]);
    expect(mapper.push('bot-tool\n{"version":1,"name":"read"}\n```\n')).toHaveLength(1);
    expect(mapper.finish()).toEqual([]);
  });

  it('maps the same parts when the fence opener itself is split across deltas', () => {
    const content = `Done.\n${fence('files', { version: 1, files: [{ path: 'a', added: 1, removed: 0, created: true }] })}\n`;
    const split = [
      'Don',
      'e.\n``',
      '`letib',
      'ot-files\n',
      content.slice(content.indexOf('{"version"')),
    ];
    const expected = mapLetibotContent(content, OPTIONS);
    expect(streamParts(split)).toEqual(expected);
  });

  it('maps CRLF content exactly as LF', () => {
    const lf = `Reading.\n${fence('tool', { version: 1, id: 'c1', name: 'read', outcome: 'ok', output: 'x\n' })}\n${fallback('> read: a - ok')}\nAfter.\n`;
    const crlf = lf.replace(/\n/g, '\r\n');
    expect(mapLetibotContent(crlf, OPTIONS)).toEqual(mapLetibotContent(lf, OPTIONS));
    expect(streamParts(chunks(crlf, 3))).toEqual(mapLetibotContent(lf, OPTIONS));
  });

  it('does not eat the reply when a tool fence opens and never closes', () => {
    const content = 'Here is what I found.\n```letibot-tool\n{"version":1,"id":"c1","name":"read"';
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts).toEqual([{ type: ContentTypes.TEXT, text: 'Here is what I found.' }]);
    expect(readableText(mapped)).not.toContain('"version"');
    expect(streamParts(chunks(content, 2))).toEqual(mapped);
  });

  it('reads consecutive fences with nothing between them', () => {
    const content = `${fence('tool', { version: 1, id: 'c1', name: 'read', outcome: 'ok', output: 'x' })}\n${fence('files', { version: 1, files: [{ path: 'a', added: 1, removed: 0, created: true }] })}\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual([
      ContentTypes.TOOL_CALL,
      ContentTypes.CHANGED_FILES,
    ]);
    expect(mapped.changedFiles).toHaveLength(1);
  });

  it('reads prose after a fence that carries no fallback', () => {
    const content = `${fence('tool', { version: 1, id: 'c1', name: 'read', outcome: 'ok', output: 'x' })}\n\nAfter it.\n`;
    const mapped = mapLetibotContent(content, OPTIONS);
    expect(mapped.parts).toEqual([
      expect.objectContaining({ type: ContentTypes.TOOL_CALL }),
      { type: ContentTypes.TEXT, text: 'After it.' },
    ]);
  });

  it('reads a stream that ends inside a line, a fence and a fallback block', () => {
    expect(streamParts(['Hello', ' world'])).toEqual(mapLetibotContent('Hello world', OPTIONS));
    expect(
      streamParts(['```letibot-files\n{"version":1', ',"files":[{"path":"a","added":1']),
    ).toEqual(
      mapLetibotContent('```letibot-files\n{"version":1,"files":[{"path":"a","added":1', OPTIONS),
    );
    const openFallback = `${fence('tool', { version: 3, name: 'read' })}\n${FALLBACK_START}\nLine`;
    expect(streamParts([openFallback.slice(0, 40), openFallback.slice(40)])).toEqual(
      mapLetibotContent(openFallback, OPTIONS),
    );
  });
});

describe('the backend input', () => {
  const fenceLooking = `A fence:\n${fence('tool', { version: 2, id: 'c1', name: 'read' })}\n_Stopped._\n`;

  it('leaves a native agent chat’s prose untouched, fence and all', () => {
    const mapped = mapLetibotContent(fenceLooking, { backend: 'native-agent' });
    expect(mapped).toEqual({
      parts: [{ type: ContentTypes.TEXT, text: fenceLooking }],
      changedFiles: [],
      attachments: [],
    });
  });

  it('passes a native agent chat’s deltas through unchanged', () => {
    const mapper = createLetibotStreamMapper({ backend: 'native-agent' });
    expect(mapper.push(fenceLooking)).toEqual([{ type: 'text', text: fenceLooking }]);
    expect(mapper.finish()).toEqual([]);
  });
});

describe('the union shapes', () => {
  it('slots the mapped text and tool parts into the native content union', () => {
    const mapped = mapLetibotContent(
      `Done.\n${fence('tool', { version: 2, id: 'c1', name: 'edit', outcome: 'ok', output: 'x', args: { path: 'a' } })}\n`,
      OPTIONS,
    );
    const native = mapped.parts.map(asNative).filter((part) => part !== null);
    expect(native).toHaveLength(2);
    expect(native[1]).toMatchObject({
      type: ContentTypes.TOOL_CALL,
      tool_call: { type: ToolCallTypes.TOOL_CALL, name: 'edit_file' },
    });
  });
});

describe('the tools fence mode', () => {
  const toolsOnly: LetibotMapperOptions = { ...OPTIONS, fences: 'tools' };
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
  const notice = fence('notice', {
    version: 1,
    level: 'warn',
    kind: 'stall',
    text: 'The provider has not answered for 90 s; the turn is parked until it does.',
    since_ms: 1_734_567_890_000,
    model: 'e2e-session@staging/box',
  });
  const media = fence('media', {
    version: 1,
    call_id: 'call_read_1',
    items: [{ id: 'm-1', kind: 'image', mime: 'image/png', name: 'shot.png', bytes: 332 }],
  });
  const files = fence('files', {
    version: 1,
    files: [{ path: 'notes.txt', added: 1, removed: 0, created: false }],
  });

  it('maps the tool fence and leaves every other fence in the text, verbatim', () => {
    const content = `Before.\n${card}\nBetween.\n${fence('tool', tool)}\nAfter.\n${notice}\n${files}\n${media}\n_Stopped._\n`;
    const mapped = mapLetibotContent(content, toolsOnly);

    expect(mapped.parts.map((part) => part.type)).toEqual([
      ContentTypes.TEXT,
      ContentTypes.TOOL_CALL,
      ContentTypes.TEXT,
    ]);
    const [before, toolPart, after] = mapped.parts;
    expect(before).toEqual({ type: ContentTypes.TEXT, text: `Before.\n${card}\nBetween.` });
    expect(toolPart).toMatchObject({
      type: ContentTypes.TOOL_CALL,
      tool_call: { id: 'call_read_1', name: 'read_file', rawName: 'read', label: 'Read' },
    });
    expect(after).toEqual({
      type: ContentTypes.TEXT,
      text: `After.\n${notice}\n${files}\n${media}\n_Stopped._`,
    });
    expect(mapped.changedFiles).toEqual([]);
    expect(mapped.attachments).toEqual([]);
  });

  it('matches a whole mapping when the same reply arrives in arbitrary chunks', () => {
    const content = `Checking.\n${fence('tool', tool)}\n${card}\nDone.\n`;
    expect(streamParts(chunks(content, 7), toolsOnly)).toEqual(
      mapLetibotContent(content, toolsOnly),
    );
  });

  it('never emits a tool fence as text, with the stream cut at every position', () => {
    const content = sseDeltas('completion-edit-diff.sse').join('');
    const whole = mapLetibotContent(content, toolsOnly);
    for (let cut = 1; cut < content.length; cut++) {
      const mapper = createLetibotStreamMapper(toolsOnly);
      const events = [...mapper.push(content.slice(0, cut))];
      const live = events.map((event) => (event.type === 'text' ? event.text : '')).join('');
      // What the chat draws mid-stream: no raw tool fence, and no fallback of a mapped one.
      expect({ cut, live }).toEqual({
        cut,
        live: expect.not.stringMatching(/```letibot-tool|> (read|edit): notes\.txt/),
      });
      events.push(...mapper.push(content.slice(cut)), ...mapper.finish());
      expect(foldLetibotEvents(events)).toEqual(whole);
    }
  });

  it('still maps every fence kind when the mode is left at the default', () => {
    const mapped = mapLetibotContent(`${fence('tool', tool)}\n${notice}\n`, OPTIONS);
    expect(mapped.parts.map((part) => part.type)).toEqual([ContentTypes.TOOL_CALL, 'notice']);
  });
});

/** The per-file diff a tool fence carries, read the way the client parser read it before P3. */
describe('the tool fence diff', () => {
  const hunk = {
    old_start: 10,
    old_lines: 3,
    new_start: 10,
    new_lines: 4,
    lines: [
      { op: 'context', old: 10, new: 10, text: 'const a = 1;' },
      { op: 'add', old: null, new: 11, text: 'const b = 3;' },
    ],
  };
  const edit = { path: 'src/app.ts', created: false, added: 1, removed: 0, truncated: false };
  const editsOf = (edits: unknown) => {
    const tool = { version: 2, id: 'call_edit_1', name: 'edit', target: 'src/app.ts', edits };
    const [part] = mapLetibotContent(`${fence('tool', tool)}\n`, OPTIONS).parts;
    if (part?.type !== ContentTypes.TOOL_CALL) {
      throw new Error('expected a tool_call part');
    }
    return part.tool_call.edits ?? [];
  };

  it("trims a refused edit's note and drops a note that is not text", () => {
    expect(editsOf([{ ...edit, hunks: [hunk], note: '  old text not found  ' }])[0].note).toBe(
      'old text not found',
    );
    expect(editsOf([{ ...edit, hunks: [hunk], note: 7 }])[0].note).toBe('');
  });

  it('drops edits that are not a list, and records with no path', () => {
    expect(editsOf('nope')).toEqual([]);
    expect(editsOf([{ added: 2 }, { ...edit, hunks: [] }]).map((e) => e.path)).toEqual([
      'src/app.ts',
    ]);
  });

  it('fills in what the head left out, reads an unknown op as context, and drops empty hunks', () => {
    const [read] = editsOf([
      {
        path: 'a.md',
        hunks: [{ lines: [{ text: 'x' }, { op: 'weird', text: 'y' }, 'nope'] }, {}, { lines: [] }],
      },
    ]);
    expect(read).toMatchObject({ path: 'a.md', created: false, added: 0, removed: 0, note: '' });
    expect(read.hunks).toHaveLength(1);
    expect(read.hunks[0].lines).toEqual([
      { op: 'context', old: null, new: null, text: 'x' },
      { op: 'context', old: null, new: null, text: 'y' },
    ]);
  });
});

describe('harness notes in the session text', () => {
  const TEXT = [
    'Nothing pending.',
    '',
    '[monitor] beyond the ask: wrote /tmp/spill/a.js outside the worktree, and 3 more',
    '',
    '#7471 [host] from letibot@box1 (external) to all, evidence 535414944, announce',
    '> "stack 10 deployed fleet-wide, head-api restarted."',
    '',
    'Nothing pending.',
  ].join('\n');

  it('maps each note to a notice part of its kind, the quote under a room line as its body', () => {
    const result = mapLetibotContent(TEXT, OPTIONS);
    const notices = result.parts.filter((part) => part.type === ContentTypes.NOTICE);
    expect(notices.map((part) => (part as { notice: { kind?: string } }).notice.kind)).toEqual([
      'monitor',
      'room',
    ]);
    // Labelled by room and sender, as the stored reply is lifted on read.
    expect(notices[1]).toEqual({
      type: ContentTypes.NOTICE,
      notice: {
        level: 'info',
        kind: 'room',
        text: '"stack 10 deployed fleet-wide, head-api restarted."',
        label: '#host · letibot@box1',
      },
    });
    for (const size of [1, 7]) {
      const deltas: string[] = [];
      for (let i = 0; i < TEXT.length; i += size) {
        deltas.push(TEXT.slice(i, i + size));
      }
      expect(streamParts(deltas)).toEqual(result);
    }
    const prose = result.parts.filter((part) => part.type === ContentTypes.TEXT);
    expect(prose.map((part) => (part as { text: string }).text)).toEqual([
      'Nothing pending.',
      'Nothing pending.',
    ]);
  });

  it('in tools mode writes the notice fence the client draws as a note, from any chunk size', () => {
    for (const size of [1, 7, TEXT.length]) {
      const mapper = createLetibotStreamMapper({ ...OPTIONS, fences: 'tools' });
      const events: LetibotMapperEvent[] = [];
      for (let i = 0; i < TEXT.length; i += size) {
        events.push(...mapper.push(TEXT.slice(i, i + size)));
      }
      events.push(...mapper.finish());
      const text = foldLetibotEvents(events)
        .parts.map((part) => (part as { text?: string }).text ?? '')
        .join('\n');
      expect(text).toContain('```letibot-notice\n{"version":1,"level":"info","code":"monitor"');
      expect(text).toContain('"code":"room"');
      // The same labelled fence a stored reply is lifted to on read.
      expect(text).toContain('"label":"#host · letibot@box1"');
      expect(text).not.toMatch(/^\[monitor\]/m);
      expect(text).not.toMatch(/^#7471/m);
    }
  });

  it('leaves a markdown heading and a link line as prose', () => {
    const result = mapLetibotContent('# Plan\n\n[the spec](https://example.test) says so', OPTIONS);
    expect(result.parts).toEqual([
      { type: ContentTypes.TEXT, text: '# Plan\n\n[the spec](https://example.test) says so' },
    ]);
  });
});
