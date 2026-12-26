/**
 * The letibot turn as native run events: one model reply's text deltas in, the step events a
 * native agent turn would have emitted out, so the stream and the transcript hold content parts.
 *
 * A tool fence becomes an `on_run_step` / `on_run_step_completed` / `on_run_step_closed` triplet
 * for a synthetic tool-calls step, and every prose block around it becomes a `message_creation`
 * step of its own: a part's position in the message is its step index, and nothing splices
 * content mid-stream. A card, a notice, a changed-file list and a call's media each become a part
 * on a step of their own, so no fence reaches the browser.
 */
import { ContentTypes, StepEvents, StepTypes, ToolCallTypes } from 'librechat-data-provider';
import type { Agents, PartMetadata, TMessageContentParts } from 'librechat-data-provider';
import { createLetibotStreamMapper, joinLetibotMedia } from './parts';
import type { LetibotMapperEvent, LetibotPart, LetibotToolPart } from './parts';

/**
 * One event of the wire the agent stream already carries, by its `StepEvents` name. `place` is
 * for the server only: the SDK's aggregator keeps text, thinking and tool calls, so a part of
 * another type is written into the saved content at its index by the caller.
 */
export type LetibotWireEvent = {
  event: string;
  data: Record<string, unknown>;
  place?: { index: number; part: LetibotPart };
};

/** The metadata a letibot tool part carries beyond what a native run step stamps. */
const TOOL_META_KEYS = [
  'label',
  'summary',
  'target',
  'outcome',
  'rawName',
  'edits',
  'truncated',
  'bytes',
  'payloadRef',
  'argsTruncated',
  'argsLength',
  'outputTruncated',
  'outputLength',
  'runStepDurationMs',
  'runStepClosedAt',
] as const;

/**
 * The part-level outcome as the run-step verdict: the same three words the head calls a failure
 * (`failed`, `denied`, `timeout`) close the step failed, and everything else closes completed.
 */
export function letibotRunStepStatus(outcome: string): 'completed' | 'failed' {
  return outcome === 'failed' || outcome === 'denied' || outcome === 'timeout'
    ? 'failed'
    : 'completed';
}

/** The tool call a synthetic step announces, with every metadata field a renderer reads. */
function wireToolCall(part: LetibotToolPart, stepId: string): Record<string, unknown> {
  const tc = part.tool_call;
  return {
    type: ToolCallTypes.TOOL_CALL,
    id: tc.id,
    name: tc.name,
    args: tc.args ?? {},
    output: tc.output ?? '',
    progress: 1,
    stepId,
    outcome: tc.outcome,
    ...(tc.label !== undefined && { label: tc.label }),
    ...(tc.summary !== undefined && { summary: tc.summary }),
    ...(tc.target !== undefined && { target: tc.target }),
    rawName: tc.rawName,
    ...(tc.edits !== undefined && { edits: tc.edits }),
    ...(tc.truncated !== undefined && { truncated: tc.truncated }),
    ...(tc.bytes !== undefined && { bytes: tc.bytes }),
    ...(tc.payloadRef !== undefined && { payloadRef: tc.payloadRef }),
    ...(tc.argsTruncated !== undefined && { argsTruncated: tc.argsTruncated }),
    ...(tc.argsLength !== undefined && { argsLength: tc.argsLength }),
    ...(tc.outputTruncated !== undefined && { outputTruncated: tc.outputTruncated }),
    ...(tc.outputLength !== undefined && { outputLength: tc.outputLength }),
    ...(tc.runStepDurationMs !== undefined && { runStepDurationMs: tc.runStepDurationMs }),
    ...(tc.runStepClosedAt !== undefined && { runStepClosedAt: tc.runStepClosedAt }),
  };
}

export type LetibotTurnOptions = {
  /** The response message id: the run's `run_id`, which every synthetic step carries. */
  runId: string;
  messageId?: string;
  userId?: string;
  reqId?: string;
  /** The chat's endpoint and session: where a media item's bytes are read from. */
  endpoint?: string;
  model?: string;
  /**
   * Reserves the content index the next synthetic step takes. The graph hands one out of its own
   * counter, so a step the SDK dispatches afterwards cannot collide with a fence's step.
   */
  takeIndex?: () => number;
};

export type LetibotTurn = {
  /** One delta of the reply's text: the wire events it settles, in order. */
  onDelta(stepId: string, stepIndex: number, text: string): LetibotWireEvent[];
  /**
   * A reasoning delta's step. Thinking that follows prose or a call is a part of its own, after
   * them, so the rail reads in the order the session worked; `null` keeps the model's own step.
   */
  onReasoning(): { id: string; events: LetibotWireEvent[] } | null;
  /** The reply ended: whatever the last fence or line still held. */
  finish(): LetibotWireEvent[];
};

/** How many steps an id needs: a run-unique prefix, then a counter. */
function stepIdFor(runId: string, count: number): string {
  return `${runId}:letibot:${count}`;
}

export function createLetibotTurn(options: LetibotTurnOptions): LetibotTurn {
  const mapper = createLetibotStreamMapper({
    backend: 'letibot',
    messageId: options.messageId,
    userId: options.userId,
    reqId: options.reqId,
    endpoint: options.endpoint,
    model: options.model,
  });

  let count = 0;
  /** The step the model's own deltas arrived on; the first prose block stays on it. */
  let original: { id: string; index: number } | null = null;
  /** The message step the next text delta extends; null once a tool part has closed it. */
  let textStep: { id: string; index: number; announced: boolean } | null = null;
  /** The step reasoning extends; null once prose or a tool part has followed it. */
  let thinkStep: { id: string; index: number } | null = null;
  /** Where a synthetic step's index comes from, when no allocator was given. */
  let nextIndex = 0;

  const takeIndex = (): number => {
    if (options.takeIndex) {
      return options.takeIndex();
    }
    const index = nextIndex;
    nextIndex += 1;
    return index;
  };

  const textStepFor = (): { id: string; index: number; announced: boolean } => {
    if (textStep === null) {
      textStep = {
        id: stepIdFor(options.runId, ++count),
        index: takeIndex(),
        announced: false,
      };
    }
    return textStep;
  };

  const textEvent = (stepId: string, text: string): LetibotWireEvent => ({
    event: StepEvents.ON_MESSAGE_DELTA,
    data: { id: stepId, delta: { content: [{ type: ContentTypes.TEXT, text }] } },
  });

  /**
   * The message step a prose block after a tool part is written on. A delta whose step no
   * `on_run_step` announced is dropped by the aggregator and buffered forever by the client, so
   * the step is announced here, at the slot the graph's counter reserved.
   */
  const messageStepEvent = (stepId: string, index: number): LetibotWireEvent => ({
    event: StepEvents.ON_RUN_STEP,
    data: {
      id: stepId,
      runId: options.runId,
      index,
      type: StepTypes.MESSAGE_CREATION,
      stepDetails: {
        type: StepTypes.MESSAGE_CREATION,
        message_creation: { message_id: options.messageId ?? options.runId },
      },
    },
  });

  const toolEvents = (part: LetibotToolPart): LetibotWireEvent[] => {
    const stepId = stepIdFor(options.runId, ++count);
    const index = takeIndex();
    const toolCall = wireToolCall(part, stepId);
    const status = letibotRunStepStatus(part.tool_call.outcome ?? 'ok');
    // `created_at` only when the head measured the call: the client reads the duration off the
    // close event, and an absent one is honest where an invented one is not.
    const duration = part.tool_call.runStepDurationMs;
    const closedAt = part.tool_call.runStepClosedAt ?? Date.now();
    return [
      {
        event: StepEvents.ON_RUN_STEP,
        data: {
          id: stepId,
          runId: options.runId,
          index,
          type: StepTypes.TOOL_CALLS,
          stepDetails: {
            type: StepTypes.TOOL_CALLS,
            tool_calls: [
              {
                type: ToolCallTypes.TOOL_CALL,
                id: toolCall.id,
                name: toolCall.name,
                args: toolCall.args,
                stepId,
              },
            ],
          },
        },
      },
      {
        event: StepEvents.ON_RUN_STEP_COMPLETED,
        data: {
          result: {
            id: stepId,
            index,
            type: 'tool_call',
            tool_call: toolCall,
            completed_at: Date.now(),
          },
        },
      },
      {
        event: StepEvents.ON_RUN_STEP_CLOSED,
        data: {
          id: stepId,
          index,
          type: StepTypes.TOOL_CALLS,
          status,
          ...(duration != null ? { created_at: closedAt - duration } : {}),
          closed_at: closedAt,
          runId: options.runId,
        },
      },
    ];
  };

  /** A card, notice, file list or media part: a message step of its own, holding only the part. */
  const partEvents = (part: LetibotPart): LetibotWireEvent[] => {
    const stepId = stepIdFor(options.runId, ++count);
    const index = takeIndex();
    return [
      messageStepEvent(stepId, index),
      {
        event: StepEvents.ON_MESSAGE_DELTA,
        data: { id: stepId, delta: { content: [part] } },
        place: { index, part },
      },
    ];
  };

  const eventsFor = (events: LetibotMapperEvent[]): LetibotWireEvent[] => {
    const wire: LetibotWireEvent[] = [];
    for (const event of events) {
      if (event.type === 'text' || event.type === 'part') {
        thinkStep = null;
      }
      if (event.type === 'text') {
        const step = textStepFor();
        if (!step.announced) {
          step.announced = true;
          wire.push(messageStepEvent(step.id, step.index));
        }
        wire.push(textEvent(step.id, event.text));
        continue;
      }
      const part: LetibotPart = event.part;
      if (part.type === ContentTypes.TOOL_CALL) {
        wire.push(...toolEvents(part));
      } else {
        wire.push(...partEvents(part));
      }
      // The part closed the prose block: the next text delta opens a step of its own.
      textStep = null;
    }
    return wire;
  };

  return {
    onDelta(stepId: string, stepIndex: number, text: string): LetibotWireEvent[] {
      if (original === null) {
        original = { id: stepId, index: stepIndex };
        /** The model's own step: its `on_run_step` already went out with the model call. */
        textStep = { id: original.id, index: original.index, announced: true };
        nextIndex = stepIndex + 1;
      }
      return eventsFor(mapper.push(text));
    },
    onReasoning() {
      if (original === null) {
        return null;
      }
      if (thinkStep !== null) {
        return { id: thinkStep.id, events: [] };
      }
      const step = { id: stepIdFor(options.runId, ++count), index: takeIndex() };
      thinkStep = step;
      // Prose after the thought is a block of its own, below it.
      textStep = null;
      return { id: step.id, events: [messageStepEvent(step.id, step.index)] };
    },
    finish(): LetibotWireEvent[] {
      return eventsFor(mapper.finish());
    },
  };
}

/**
 * Copies the metadata the SDK's content aggregator drops from a tool call onto the aggregated
 * part. The aggregator rebuilds `tool_call` from the run step and the completed result, keeping
 * only id/name/args/progress/output/outcome, so the rest is stamped here, at the same seam
 * `on_run_step_closed` stamps its status.
 */
export function stampLetibotToolPart(
  contentParts: Array<TMessageContentParts | undefined> | undefined,
  toolCall: Record<string, unknown>,
): void {
  if (!Array.isArray(contentParts)) {
    return;
  }
  const id = toolCall.id;
  const part = contentParts.find(
    (entry) =>
      entry?.type === ContentTypes.TOOL_CALL &&
      (entry as { tool_call?: { id?: unknown } }).tool_call?.id === id,
  ) as { tool_call?: Record<string, unknown> } | undefined;
  if (!part?.tool_call) {
    return;
  }
  for (const key of TOOL_META_KEYS) {
    if (toolCall[key] !== undefined) {
      part.tool_call[key] = toolCall[key];
    }
  }
  const outcome = typeof toolCall.outcome === 'string' ? toolCall.outcome : 'ok';
  part.tool_call.outcome = outcome;
  part.tool_call.runStepStatus = letibotRunStepStatus(outcome);
  part.tool_call.progress = 1;
}

/**
 * The turn's content parts before they are saved: whitespace-only text runs are dropped and each
 * text part is trimmed, since streaming text arrives line by line.
 */
export function finaliseLetibotParts(contentParts: TMessageContentParts[]): TMessageContentParts[] {
  const parts: TMessageContentParts[] = [];
  for (const part of contentParts) {
    if (part == null) {
      continue;
    }
    if (part.type === ContentTypes.TEXT) {
      const raw = (part as { text?: string | { value?: string } }).text;
      const text = typeof raw === 'string' ? raw : (raw?.value ?? '');
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        continue;
      }
      parts.push({ ...part, text: trimmed } as TMessageContentParts);
      continue;
    }
    parts.push(part);
  }
  return joinLetibotMedia(parts);
}

/** The metadata keys a letibot tool part carries, for tests and for any reader that copies them. */
export const LETIBOT_TOOL_METADATA_KEYS: readonly (keyof PartMetadata | keyof Agents.ToolCall)[] =
  TOOL_META_KEYS;
