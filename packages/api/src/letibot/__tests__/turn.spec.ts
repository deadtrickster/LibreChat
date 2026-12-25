/**
 * The letibot turn as native run events: prose deltas on the model's own step, a tool fence as a
 * synthetic tool-calls step of its own, and the metadata the SDK's aggregator drops stamped back on.
 */
import { ContentTypes, StepEvents, StepTypes, ToolCallTypes } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import {
  createLetibotTurn,
  finaliseLetibotParts,
  letibotRunStepStatus,
  LETIBOT_TOOL_METADATA_KEYS,
  stampLetibotToolPart,
} from '../turn';
import type { LetibotTurn, LetibotWireEvent } from '../turn';

const RUN = 'response-1';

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

const denied = { ...tool, id: 'call_bash_1', name: 'bash', outcome: 'denied' };

const turnWith = (takeIndex?: () => number): LetibotTurn =>
  createLetibotTurn({ runId: RUN, messageId: RUN, userId: 'user-0001', takeIndex });

const names = (events: LetibotWireEvent[]) => events.map((event) => event.event);

describe('letibotRunStepStatus', () => {
  it('closes failed for the three words the head calls a failure, completed for the rest', () => {
    expect(letibotRunStepStatus('failed')).toBe('failed');
    expect(letibotRunStepStatus('denied')).toBe('failed');
    expect(letibotRunStepStatus('timeout')).toBe('failed');
    expect(letibotRunStepStatus('ok')).toBe('completed');
    expect(letibotRunStepStatus('refused')).toBe('completed');
  });
});

describe('createLetibotTurn', () => {
  it('opens a timed call’s close event at its start, so the row reads its duration', () => {
    const turn = turnWith(() => 10);
    const timed = { ...tool, started_ms: 1_766_000_000_000, duration_ms: 1_500 };
    const events = [...turn.onDelta('step-text', 4, `${fence('tool', timed)}\n`), ...turn.finish()];
    const closed = events.find((event) => event.event === StepEvents.ON_RUN_STEP_CLOSED);
    expect(closed?.data).toMatchObject({
      created_at: 1_766_000_000_000,
      closed_at: 1_766_000_001_500,
    });
    const completed = events.find((event) => event.event === StepEvents.ON_RUN_STEP_COMPLETED);
    expect(completed?.data).toMatchObject({
      result: { tool_call: { runStepDurationMs: 1_500, runStepClosedAt: 1_766_000_001_500 } },
    });
  });

  it('keeps prose on the model’s own step and opens, completes and closes a tool step of its own', () => {
    const indices = [10, 11];
    const turn = turnWith(() => indices.shift() as number);
    const events = turn.onDelta(
      'step-text',
      4,
      `Checking the notes.\n${fence('tool', tool)}\nDone.\n`,
    );
    events.push(...turn.finish());

    expect(names(events)).toEqual([
      StepEvents.ON_MESSAGE_DELTA,
      StepEvents.ON_RUN_STEP,
      StepEvents.ON_RUN_STEP_COMPLETED,
      StepEvents.ON_RUN_STEP_CLOSED,
      StepEvents.ON_RUN_STEP,
      StepEvents.ON_MESSAGE_DELTA,
    ]);
    expect(events[0].data).toEqual({
      id: 'step-text',
      delta: { content: [{ type: ContentTypes.TEXT, text: 'Checking the notes.\n' }] },
    });
    // The prose after the tool is written on a step of its own, announced before its first delta.
    expect(events[4].data).toEqual({
      id: `${RUN}:letibot:2`,
      runId: RUN,
      index: 11,
      type: StepTypes.MESSAGE_CREATION,
      stepDetails: {
        type: StepTypes.MESSAGE_CREATION,
        message_creation: { message_id: RUN },
      },
    });
    expect(events[5].data).toEqual({
      id: `${RUN}:letibot:2`,
      delta: { content: [{ type: ContentTypes.TEXT, text: 'Done.\n' }] },
    });

    const opened = events[1].data as Record<string, unknown>;
    expect(opened).toMatchObject({
      id: `${RUN}:letibot:1`,
      runId: RUN,
      index: 10,
      type: StepTypes.TOOL_CALLS,
      stepDetails: {
        type: StepTypes.TOOL_CALLS,
        tool_calls: [
          {
            type: ToolCallTypes.TOOL_CALL,
            id: 'call_read_1',
            name: 'read_file',
            args: { path: 'notes.txt' },
            stepId: `${RUN}:letibot:1`,
          },
        ],
      },
    });
    expect(opened).not.toHaveProperty('created_at');

    const completed = events[2].data as { result: Record<string, unknown> };
    expect(completed.result).toMatchObject({
      id: `${RUN}:letibot:1`,
      index: 10,
      type: 'tool_call',
      completed_at: expect.any(Number),
      tool_call: {
        type: ToolCallTypes.TOOL_CALL,
        id: 'call_read_1',
        name: 'read_file',
        rawName: 'read',
        label: 'Read',
        summary: '1| one',
        target: 'notes.txt',
        outcome: 'ok',
        output: '     1| one\n',
        args: { path: 'notes.txt' },
        bytes: 12,
        progress: 1,
        stepId: `${RUN}:letibot:1`,
      },
    });
    expect(completed.result.tool_call).not.toHaveProperty('argsLength');
    expect(completed.result.tool_call).not.toHaveProperty('payloadRef');

    expect(events[3].data).toMatchObject({
      id: `${RUN}:letibot:1`,
      index: 10,
      type: StepTypes.TOOL_CALLS,
      status: 'completed',
      closed_at: expect.any(Number),
      runId: RUN,
    });
    expect(events[3].data).not.toHaveProperty('created_at');
  });

  it('closes a denied call failed, and carries the bounds a cut call reports', () => {
    const turn = turnWith(() => 3);
    const cut = { ...denied, args_truncated: true, output_truncated: true, spill: 'spill://x' };
    const events = turn.onDelta('step-text', 2, fence('tool', cut));
    events.push(...turn.finish());

    const closed = events.find((event) => event.event === StepEvents.ON_RUN_STEP_CLOSED);
    expect(closed?.data).toMatchObject({ status: 'failed' });
    const completed = events.find((event) => event.event === StepEvents.ON_RUN_STEP_COMPLETED);
    expect(completed?.data).toMatchObject({
      result: {
        tool_call: {
          id: 'call_bash_1',
          outcome: 'denied',
          argsTruncated: true,
          argsLength: 20,
          outputTruncated: true,
          outputLength: 12,
          payloadRef: 'spill://x',
          truncated: true,
        },
      },
    });
  });

  it('flushes the last open fence when the model call ends', () => {
    const turn = turnWith(() => 7);
    expect(turn.onDelta('step-text', 0, 'Only text.\n')).toEqual([
      expect.objectContaining({ event: StepEvents.ON_MESSAGE_DELTA }),
    ]);
    const finished = turn.finish();
    expect(finished).toEqual([]);

    const second = turnWith(() => 8);
    second.onDelta('step-text', 0, 'Before.\n');
    const events = second.onDelta('step-text', 0, fence('tool', tool));
    expect(names(events)).toEqual([]);
    expect(names(second.finish())).toEqual([
      StepEvents.ON_RUN_STEP,
      StepEvents.ON_RUN_STEP_COMPLETED,
      StepEvents.ON_RUN_STEP_CLOSED,
    ]);
  });

  it('gives every synthetic step its own id and index, from the graph’s own counter', () => {
    let counter = 100;
    const turn = turnWith(() => {
      const index = counter;
      counter += 1;
      return index;
    });
    const events = turn.onDelta(
      'step-text',
      3,
      `${fence('tool', tool)}\n${fence('tool', denied)}\nBetween.\n`,
    );
    const opened = events.filter((event) => event.event === StepEvents.ON_RUN_STEP);
    expect(opened.map((event) => event.data.id)).toEqual([
      `${RUN}:letibot:1`,
      `${RUN}:letibot:2`,
      `${RUN}:letibot:3`,
    ]);
    expect(opened.map((event) => event.data.index)).toEqual([100, 101, 102]);
    // The text after the tools opens its own message step, announced before its first delta.
    expect(opened[2].data).toMatchObject({
      type: StepTypes.MESSAGE_CREATION,
      index: 102,
    });
    const delta = events.find((event) => event.event === StepEvents.ON_MESSAGE_DELTA);
    expect(delta?.data.id).toBe(`${RUN}:letibot:3`);
    expect(delta).toBeDefined();
    expect(counter).toBe(103);
  });
});

describe('a card, a notice, a file list and media in a live turn', () => {
  const card = {
    version: 1,
    kind: 'question',
    title: 'The session asks a question',
    body: 'which database?',
    options: [{ number: 1, label: 'postgres' }],
  };
  const notice = { version: 1, level: 'warn', code: 'provider_stall', text: 'Still waiting.' };
  const files = { version: 1, files: [{ path: 'a.ts', added: 1, removed: 0, created: true }] };
  const media = {
    version: 1,
    call_id: 'call_read_1',
    items: [{ id: 'm-1', kind: 'image', mime: 'image/png', name: 'a.png', bytes: 5 }],
  };

  it('puts each on a message step of its own, the part whole in one delta and placed for the save', () => {
    let counter = 10;
    const turn = turnWith(() => counter++);
    const mediaTurn = createLetibotTurn({
      runId: RUN,
      endpoint: 'letibot',
      model: 'e2e-session@staging',
    });
    const [mediaEvent] = [
      ...mediaTurn.onDelta('s', 0, `${fence('media', media)}\n`),
      ...mediaTurn.finish(),
    ].filter((event) => event.place != null);
    expect(mediaEvent.place?.part).toMatchObject({
      tool_media: [
        {
          filepath: '/api/letibot/media/m-1?endpoint=letibot&model=e2e-session%40staging',
        },
      ],
    });
    const events = [
      ...turn.onDelta('step-text', 0, 'Before.\n'),
      ...turn.onDelta(
        'step-text',
        0,
        `${fence('card', card)}\n${fence('notice', notice)}\n${fence('files', files)}\n${fence('media', media)}\nAfter.\n`,
      ),
      ...turn.finish(),
    ];
    const placed = events.filter((event) => event.place != null);
    expect(placed.map((event) => event.place?.part.type)).toEqual([
      ContentTypes.CARD,
      ContentTypes.NOTICE,
      ContentTypes.CHANGED_FILES,
      ContentTypes.MEDIA,
    ]);
    expect(placed.map((event) => event.place?.index)).toEqual([10, 11, 12, 13]);
    for (const event of placed) {
      expect(event.event).toBe(StepEvents.ON_MESSAGE_DELTA);
      expect(event.data.delta).toEqual({ content: [event.place?.part] });
      const opened = events[events.indexOf(event) - 1];
      expect(opened).toMatchObject({
        event: StepEvents.ON_RUN_STEP,
        data: { id: event.data.id, index: event.place?.index, type: StepTypes.MESSAGE_CREATION },
      });
    }
    expect(placed[0].place?.part).toMatchObject({ card: { title: 'The session asks a question' } });
    expect(placed[1].place?.part).toMatchObject({ notice: { kind: 'provider_stall' } });
    expect(placed[3].place?.part).toMatchObject({
      tool_media: [
        { file_id: 'm-1', toolCallId: 'call_read_1', filepath: expect.stringContaining('m-1') },
      ],
    });
    // The prose after the parts is a step of its own, after them.
    const after = events.filter(
      (event) => event.event === StepEvents.ON_MESSAGE_DELTA && event.place == null,
    );
    expect(after[after.length - 1]?.data).toMatchObject({ id: `${RUN}:letibot:5` });
    expect(JSON.stringify(events)).not.toContain('```letibot-');
  });
});

describe('a thought between calls', () => {
  it('stays on the model’s own step before any prose, then opens a step after the call', () => {
    const indices = [10, 11, 12, 13];
    const turn = turnWith(() => indices.shift() as number);
    expect(turn.onReasoning()).toBeNull();

    turn.onDelta('step-text', 4, `Reading.\n${fence('tool', tool)}\n`);
    const thought = turn.onReasoning();
    expect(thought).not.toBeNull();
    expect(names(thought!.events)).toEqual([StepEvents.ON_RUN_STEP]);
    const announced = thought!.events[0].data as { id: string; index: number; type: string };
    expect(announced).toMatchObject({ id: thought!.id, type: StepTypes.MESSAGE_CREATION });
    // The thought continues on its step until something else is said.
    expect(turn.onReasoning()).toEqual({ id: thought!.id, events: [] });

    // Prose after the thought opens a step below it, and the next thought another one.
    const after = turn.onDelta('step-text', 4, 'Done.\n');
    const prose = after.find((event) => event.event === StepEvents.ON_RUN_STEP)?.data as
      | { index: number }
      | undefined;
    expect(prose?.index).toBeGreaterThan(announced.index);
    const next = turn.onReasoning();
    expect(next?.id).not.toBe(thought!.id);
  });
});

describe('stampLetibotToolPart', () => {
  it('copies every mapped field onto the aggregated part and sets the run-step status', () => {
    const parts = [
      { type: ContentTypes.TEXT, text: 'hi' },
      {
        type: ContentTypes.TOOL_CALL,
        tool_call: {
          type: ToolCallTypes.TOOL_CALL,
          id: 'call_bash_1',
          name: 'bash_tool',
          args: {},
          output: '',
          progress: 0.5,
        },
      },
    ] as unknown as TMessageContentParts[];
    const edits = [
      {
        path: 'a.ts',
        created: false,
        added: 1,
        removed: 1,
        truncated: false,
        note: '',
        hunks: [],
      },
    ];

    stampLetibotToolPart(parts, {
      id: 'call_bash_1',
      label: 'Delete the cache',
      summary: 'done',
      target: '/tmp',
      outcome: 'denied',
      rawName: 'bash',
      edits,
      truncated: true,
      bytes: 4096,
      payloadRef: 'spill://a',
      argsTruncated: true,
      argsLength: 20,
      outputTruncated: true,
      outputLength: 12,
      runStepDurationMs: 1_500,
      runStepClosedAt: 1_766_000_001_500,
    });

    const toolCall = (parts[1] as { tool_call: Record<string, unknown> }).tool_call;
    for (const key of LETIBOT_TOOL_METADATA_KEYS) {
      expect(toolCall[key]).toBeDefined();
    }
    expect(toolCall).toMatchObject({
      label: 'Delete the cache',
      summary: 'done',
      target: '/tmp',
      outcome: 'denied',
      rawName: 'bash',
      edits,
      truncated: true,
      bytes: 4096,
      payloadRef: 'spill://a',
      argsTruncated: true,
      argsLength: 20,
      outputTruncated: true,
      outputLength: 12,
      runStepStatus: 'failed',
      progress: 1,
    });
    expect(parts[0]).toEqual({ type: ContentTypes.TEXT, text: 'hi' });
  });

  it('does nothing when the part is absent or there are no parts at all', () => {
    const parts = [{ type: ContentTypes.TEXT, text: 'hi' }] as unknown as TMessageContentParts[];
    stampLetibotToolPart(parts, { id: 'call_missing', outcome: 'failed' });
    expect(parts).toEqual([{ type: ContentTypes.TEXT, text: 'hi' }]);
    expect(() => stampLetibotToolPart(undefined, { id: 'x' })).not.toThrow();
  });
});

describe('finaliseLetibotParts, media', () => {
  it('joins media parts side by side into one group before the save', () => {
    const shot = (id: string) => ({ file_id: id }) as never;
    const parts = [
      { type: ContentTypes.MEDIA, tool_media: [shot('m-1')] },
      { type: ContentTypes.MEDIA, tool_media: [shot('m-2')] },
      { type: ContentTypes.TEXT, text: 'x' },
      { type: ContentTypes.MEDIA, tool_media: [shot('m-3')] },
    ] as TMessageContentParts[];
    expect(finaliseLetibotParts(parts)).toEqual([
      { type: ContentTypes.MEDIA, tool_media: [shot('m-1'), shot('m-2')] },
      { type: ContentTypes.TEXT, text: 'x' },
      { type: ContentTypes.MEDIA, tool_media: [shot('m-3')] },
    ]);
  });
});

describe('finaliseLetibotParts', () => {
  it('trims the text parts, drops empty ones, and leaves the tool calls as they arrived', () => {
    const toolPart = {
      type: ContentTypes.TOOL_CALL,
      tool_call: {
        type: ToolCallTypes.TOOL_CALL,
        id: 'c1',
        name: 'read_file',
        args: {},
        output: 'x',
      },
    } as unknown as TMessageContentParts;
    const parts = finaliseLetibotParts([
      { type: ContentTypes.TEXT, text: '  Checking.  ' } as TMessageContentParts,
      { type: ContentTypes.TEXT, text: '   \n ' } as TMessageContentParts,
      toolPart,
      { type: ContentTypes.TEXT, text: '\nDone.\n' } as TMessageContentParts,
    ]);

    expect(parts).toEqual([
      { type: ContentTypes.TEXT, text: 'Checking.' },
      toolPart,
      { type: ContentTypes.TEXT, text: 'Done.' },
    ]);
    expect(parts[1]).toBe(toolPart);
  });

  it('reads the text of a part whose text is an object, as a stored part may hold it', () => {
    const parts = finaliseLetibotParts([
      { type: ContentTypes.TEXT, text: { value: '  Hello.  ' } } as unknown as TMessageContentParts,
    ]);
    expect(parts).toEqual([{ type: ContentTypes.TEXT, text: 'Hello.' }]);
  });
});
