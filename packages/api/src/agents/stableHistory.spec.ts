import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { Providers, initializeModel, formatAgentMessages } from '@librechat/agents';
import { replaceSpecialVars } from 'librechat-data-provider';
import type { BaseMessage } from '@langchain/core/messages';
import type { AppConfig } from '@librechat/data-schemas';
import { getOpenAIConfig } from '../endpoints/openai/config';
import {
  resolvePromptTime,
  replayReasoningContent,
  isStableHistoryProvider,
  resolveIncludeReasoningHistory,
} from './stableHistory';

type Body = { messages: Record<string, unknown>[] };

/** One streamed completion, as an OpenAI-compatible server sends it. */
function sse(reasoning: string, content: string): Response {
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    `data: ${JSON.stringify({
      id: 'chatcmpl-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'local',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  const text =
    chunk({ role: 'assistant', content: null }) +
    chunk({ reasoning_content: reasoning }) +
    chunk({ content }) +
    chunk({}, 'stop') +
    'data: [DONE]\n\n';
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

function model(customParams: Record<string, unknown> | undefined, bodies: Body[]) {
  const { llmConfig, configOptions, provider } = getOpenAIConfig(
    'synthetic-key',
    {
      reverseProxyUrl: 'http://model.test/v1',
      customParams: customParams as never,
      modelOptions: { model: 'local' },
    },
    'Local',
  );
  return initializeModel({
    provider: provider ?? Providers.OPENAI,
    clientOptions: {
      ...llmConfig,
      streaming: true,
      configuration: {
        ...configOptions,
        fetch: async (_url: unknown, init: { body?: unknown } | undefined) => {
          bodies.push(JSON.parse(String(init?.body)));
          return sse('thinking', 'answer');
        },
      },
    },
  });
}

/** JSON with sorted keys: what a chat template reads, independent of key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v != null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

async function send(customParams: Record<string, unknown> | undefined, messages: BaseMessage[]) {
  const bodies: Body[] = [];
  const client = model(customParams, bodies);
  for await (const _chunk of await client.stream(messages)) {
    // drain
  }
  expect(bodies).toHaveLength(1);
  return bodies[0];
}

/** Turn N as the server generated it: two steps, a tool call and an answer. */
const generated = {
  call: {
    role: 'assistant',
    content: '',
    reasoning_content: 'I should look this up.',
    tool_calls: [
      {
        id: 'call_abc123',
        type: 'function',
        function: { name: 'lookup_fact', arguments: '{"topic":"lighthouse","detail":2}' },
      },
    ],
  },
  result: { role: 'tool', content: 'Built in 1810, 35 m tall.', tool_call_id: 'call_abc123' },
  answer: {
    role: 'assistant',
    content: 'It is 35 m tall and was built in 1810.',
    reasoning_content: 'The tool says 35 m and 1810.\n\nTwo sentences.',
  },
};

/** The same turn as LibreChat stores it: content parts of one response message. */
const storedPayload = [
  { role: 'user', content: 'How tall is the lighthouse?' },
  {
    role: 'assistant',
    content: [
      { type: 'think', think: generated.call.reasoning_content },
      {
        type: 'tool_call',
        tool_call: {
          id: 'call_abc123',
          name: 'lookup_fact',
          args: generated.call.tool_calls[0].function.arguments,
          output: generated.result.content,
          type: 'tool_call',
        },
      },
      { type: 'think', think: generated.answer.reasoning_content },
      { type: 'text', text: generated.answer.content },
    ],
  },
  { role: 'user', content: 'And in feet?' },
];

function history(preserveReasoningContent: boolean): BaseMessage[] {
  const { messages } = formatAgentMessages(
    storedPayload as never,
    undefined,
    new Set(['lookup_fact']),
    undefined,
    preserveReasoningContent ? { preserveReasoningContent: true } : undefined,
  );
  return [new SystemMessage('You are helpful.'), ...messages];
}

describe('stable history', () => {
  it('resends turn N byte-identical to what the server generated', async () => {
    const stable = { stableHistory: true };
    const body = await send(stable, history(resolveIncludeReasoningHistory(stable) === true));
    const [, , call, result, answer] = body.messages;
    expect(canonical(call)).toBe(canonical(generated.call));
    expect(canonical(result)).toBe(canonical({ ...generated.result, name: 'lookup_fact' }));
    expect(canonical(answer)).toBe(canonical(generated.answer));
  });

  it('keeps reasoning on a past answer with no tool call before it', async () => {
    const messages = [
      new SystemMessage('You are helpful.'),
      new HumanMessage('Hi'),
      new AIMessage({ content: 'Hello.', additional_kwargs: { reasoning_content: 'Greet.' } }),
      new HumanMessage('Again'),
    ];
    const body = await send({ stableHistory: true }, messages);
    expect(body.messages[2]).toEqual({
      role: 'assistant',
      content: 'Hello.',
      reasoning_content: 'Greet.',
    });
  });

  it('leaves an endpoint without the option as before', async () => {
    const plain = await send(undefined, history(resolveIncludeReasoningHistory({}) === true));
    for (const message of plain.messages) {
      expect(message).not.toHaveProperty('reasoning_content');
    }

    const messages = [
      new HumanMessage('Hi'),
      new AIMessage({ content: 'Hello.', additional_kwargs: { reasoning_content: 'Greet.' } }),
      new HumanMessage('Again'),
    ];
    const withHistory = await send({ includeReasoningHistory: true }, messages);
    expect(withHistory.messages[1]).not.toHaveProperty('reasoning_content');
  });

  it('keeps a time-varying system prompt fixed across turns', () => {
    const instructions = 'Now: {{current_datetime}}. Day: {{current_date}}.';
    const conversationCreatedAt = '2026-03-01T10:00:00.000Z';
    const turn = (turnStartedAt: number, stableHistory: boolean) =>
      replaceSpecialVars({
        text: instructions,
        now: resolvePromptTime({ stableHistory, turnStartedAt, conversationCreatedAt }),
        timezone: 'UTC',
      });
    const first = Date.parse('2026-03-01T10:00:01.000Z');
    const later = Date.parse('2026-03-02T18:30:00.000Z');
    expect(turn(later, true)).toBe(turn(first, true));
    expect(turn(later, true)).toContain('2026-03-01 10:00:00');
    expect(turn(later, false)).not.toBe(turn(first, false));
    expect(resolvePromptTime({ stableHistory: true, turnStartedAt: later })).toBe(later);
  });

  it('finds the option by endpoint name', () => {
    const appConfig = {
      endpoints: {
        custom: [
          { name: 'Local', customParams: { stableHistory: true } },
          { name: 'Cloud', customParams: { includeReasoningHistory: true } },
        ],
      },
    } as unknown as AppConfig;
    expect(isStableHistoryProvider('Local', appConfig)).toBe(true);
    expect(isStableHistoryProvider('Cloud', appConfig)).toBe(false);
    expect(isStableHistoryProvider(undefined, appConfig)).toBe(false);
    expect(resolveIncludeReasoningHistory({ stableHistory: true })).toBe(true);
    expect(resolveIncludeReasoningHistory({ includeReasoningHistory: false })).toBe(false);
  });

  it('does not touch a request that does not align with its source', () => {
    const request = [{ role: 'user' }, { role: 'assistant' }];
    const source = [
      new HumanMessage('x'),
      new ToolMessage({ content: 'y', tool_call_id: 'z' }),
    ] as unknown as Parameters<typeof replayReasoningContent>[1];
    expect(replayReasoningContent(request, source)).toBe(0);
    expect(request[1]).not.toHaveProperty('reasoning_content');
  });
});
