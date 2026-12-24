import { ErrorTypes } from 'librechat-data-provider';
import { judgeModelStreamEnd, readModelCallEnd } from '../errors';
import { createTerminalRunErrorObserver, getUpstreamFailureReason } from './terminal';

const logger = { error: jest.fn() };

/** The `LLMResult` LangChain hands `handleLLMEnd` after a streamed chat call. */
function llmEnd({
  finish,
  text = '',
  toolCalls = [],
}: {
  finish?: string;
  text?: string;
  toolCalls?: unknown[];
}) {
  return {
    generations: [
      [
        {
          text,
          generationInfo: finish == null ? { model_name: 'mock' } : { finish_reason: finish },
          message: { content: text, tool_calls: toolCalls, response_metadata: {} },
        },
      ],
    ],
  };
}

describe('readModelCallEnd', () => {
  it('reads the finish reason, the text and the tool calls of the last generation', () => {
    expect(readModelCallEnd(llmEnd({ finish: 'stop', text: 'Hello' }))).toEqual({
      finishReason: 'stop',
      hasText: true,
      hasToolCalls: false,
    });
    expect(readModelCallEnd(llmEnd({ finish: 'tool_calls', toolCalls: [{ id: 'a' }] }))).toEqual({
      finishReason: 'tool_calls',
      hasText: false,
      hasToolCalls: true,
    });
  });

  it('reads a stop reason from response metadata when generation info has none', () => {
    const end = readModelCallEnd({
      generations: [
        [{ text: 'x', message: { content: 'x', response_metadata: { stop_reason: 'end_turn' } } }],
      ],
    });
    expect(end?.finishReason).toBe('end_turn');
  });

  it('returns undefined for output that carries no generation', () => {
    expect(readModelCallEnd(undefined)).toBeUndefined();
    expect(readModelCallEnd({ generations: [] })).toBeUndefined();
  });
});

describe('judgeModelStreamEnd', () => {
  it('calls a stream with no finish reason cut, on an OpenAI-compatible provider', () => {
    const end = readModelCallEnd(llmEnd({ text: 'Here is a plan: pack' }));
    expect(judgeModelStreamEnd(end, { provider: 'Flaky', turnHasAnswer: true })).toBe('closed');
    expect(judgeModelStreamEnd(end, { provider: 'openAI', turnHasAnswer: true })).toBe('closed');
  });

  it('does not judge a missing reason on providers that report it elsewhere', () => {
    const end = readModelCallEnd(llmEnd({ text: 'partial' }));
    for (const provider of ['anthropic', 'google', 'bedrock', 'letibot', undefined]) {
      expect(judgeModelStreamEnd(end, { provider, turnHasAnswer: true })).toBeUndefined();
    }
  });

  it('calls a finished turn with no answer at all empty', () => {
    const end = readModelCallEnd(llmEnd({ finish: 'stop' }));
    expect(judgeModelStreamEnd(end, { provider: 'Flaky', turnHasAnswer: false })).toBe('empty');
  });

  it('keeps an answer given before a final empty call, and a tool-call ending', () => {
    expect(
      judgeModelStreamEnd(readModelCallEnd(llmEnd({ finish: 'stop' })), {
        provider: 'Flaky',
        turnHasAnswer: true,
      }),
    ).toBeUndefined();
    expect(
      judgeModelStreamEnd(readModelCallEnd(llmEnd({ finish: 'tool_calls', toolCalls: [{}] })), {
        provider: 'Flaky',
        turnHasAnswer: false,
      }),
    ).toBeUndefined();
  });

  it('passes a normal finished answer', () => {
    const end = readModelCallEnd(llmEnd({ finish: 'stop', text: 'All done.' }));
    expect(judgeModelStreamEnd(end, { provider: 'Flaky', turnHasAnswer: true })).toBeUndefined();
  });
});

describe('terminal observer stream end', () => {
  const observer = () =>
    createTerminalRunErrorObserver({ logger, source: 'spec', protectionEnabled: false });

  it('reports nothing before any model call ended', () => {
    expect(
      observer().getStreamEndError({ provider: 'Flaky', turnHasAnswer: false }),
    ).toBeUndefined();
  });

  it('turns the last call of a cut stream into a typed closed error', () => {
    const run = observer();
    run.modelCallback.handleLLMEnd(llmEnd({ finish: 'stop', text: 'first' }));
    run.modelCallback.handleLLMEnd(llmEnd({ text: 'Here is a plan: pack' }));
    const result = run.getStreamEndError({ provider: 'Flaky', turnHasAnswer: true });
    expect(result?.kind).toBe('closed');
    expect(result?.text).toContain(JSON.stringify({ type: ErrorTypes.MODEL_STREAM_CLOSED }));
  });

  it('turns an empty completion into a typed empty-response error', () => {
    const run = observer();
    run.modelCallback.handleLLMEnd(llmEnd({ finish: 'stop' }));
    const result = run.getStreamEndError({ provider: 'Flaky', turnHasAnswer: false });
    expect(result?.kind).toBe('empty');
    expect(result?.text).toContain(JSON.stringify({ type: ErrorTypes.MODEL_EMPTY_RESPONSE }));
  });
});

describe('context overflow', () => {
  it.each([
    ["This model's maximum context length is 8192 tokens. However, you requested 9000 tokens."],
    ['context_length_exceeded'],
    ['the request exceeds the available context size, try increasing it'],
    ['prompt is too long: 210000 tokens > 200000 maximum'],
  ])('reads %s on a 400 as context_too_long', (message) => {
    expect(getUpstreamFailureReason(new Error(message), 400)).toBe('context_too_long');
  });

  it('reads the words alone when the status was lost on the way', () => {
    expect(getUpstreamFailureReason(new Error('400 maximum context length is 8192 tokens'))).toBe(
      'context_too_long',
    );
  });

  it('leaves other 400s and other statuses alone', () => {
    expect(getUpstreamFailureReason(new Error('bad parameter: temperature'), 400)).toBeUndefined();
    expect(getUpstreamFailureReason(new Error('maximum context length'), 500)).toBe(
      'provider_down',
    );
  });

  it('puts the reason on the persisted upstream payload', () => {
    const run = createTerminalRunErrorObserver({ logger, source: 'spec', protectionEnabled: true });
    const error = Object.assign(new Error("This model's maximum context length is 8192 tokens."), {
      status: 400,
    });
    run.modelCallback.handleLLMError(error);
    const text = run.getUserFacingError(error, () => 'fallback');
    const payload = JSON.parse(text.slice(text.indexOf('{')));
    expect(payload).toMatchObject({
      type: ErrorTypes.UPSTREAM_MODEL_ERROR,
      status: 400,
      reason: 'context_too_long',
    });
    expect(payload.message).toBeUndefined();
  });
});
