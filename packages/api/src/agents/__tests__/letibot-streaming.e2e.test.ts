import { formatAgentMessages, GraphEvents, Providers } from '@librechat/agents';
import { createRun } from '~/agents/run';

const sse = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  id: 'chatcmpl-letibot',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'letibot-artifacts@lab2x1',
  choices: [{ index: 0, delta, finish_reason: finish }],
});

function makeAgent(baseURL: string) {
  return {
    id: 'letibot_agent',
    name: 'letibot',
    provider: Providers.OPENAI,
    endpoint: 'letibot',
    instructions: 'Answer briefly.',
    tools: [],
    maxContextTokens: 4096,
    recursion_limit: 9,
    model_parameters: {
      model: 'letibot-artifacts@lab2x1',
      maxTokens: 64,
      streaming: true,
      apiKey: 'test-key',
      configuration: { baseURL },
    },
  };
}

describe('letibot streaming E2E', () => {
  it('delivers reasoning and text deltas before the upstream stream ends', async () => {
    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const upstream = new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
    });
    const push = (text: string) => controller.enqueue(encoder.encode(text));
    let upstreamClosed = false;
    const closeUpstream = () => {
      upstreamClosed = true;
      controller.close();
    };

    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(upstream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      );

    const deltas: string[] = [];
    const waiters: Array<() => void> = [];
    const notify = () => waiters.splice(0).forEach((wake) => wake());
    const waitFor = (predicate: () => boolean, timeoutMs = 5000) =>
      new Promise<void>((resolve, reject) => {
        if (predicate()) {
          resolve();
          return;
        }
        const timer = setTimeout(
          () => reject(new Error('timed out waiting for a delta')),
          timeoutMs,
        );
        const check = () => {
          if (predicate()) {
            clearTimeout(timer);
            resolve();
            return;
          }
          waiters.push(check);
        };
        waiters.push(check);
      });

    const handlers = {
      [GraphEvents.ON_REASONING_DELTA]: {
        handle: () => {
          deltas.push('reasoning');
          notify();
        },
      },
      [GraphEvents.ON_MESSAGE_DELTA]: {
        handle: () => {
          deltas.push('text');
          notify();
        },
      },
    };

    try {
      const { messages } = formatAgentMessages([{ role: 'user', content: 'hi' }] as never, {});
      const runId = `letibot-streaming-${Date.now()}`;
      const run = await createRun({
        agents: [makeAgent('https://fake-letibot.invalid/v1')] as never,
        messages,
        runId,
        signal: new AbortController().signal,
        customHandlers: handlers,
        streaming: true,
        streamUsage: true,
      });

      const done = run.processStream(
        { messages },
        { configurable: { thread_id: runId }, recursionLimit: 20, version: 'v2' },
      );

      push(sse(chunk({ role: 'assistant', reasoning_content: 'thinking' })));
      await waitFor(() => deltas.includes('reasoning'));
      expect(upstreamClosed).toBe(false);
      expect(deltas).toEqual(['reasoning']);

      push(sse(chunk({ content: 'Hello' })));
      await waitFor(() => deltas.includes('text'));
      expect(upstreamClosed).toBe(false);

      push(sse(chunk({}, 'stop')));
      push('data: [DONE]\n\n');
      closeUpstream();
      await done;

      expect(deltas).toEqual(['reasoning', 'text']);
    } finally {
      fetchMock.mockRestore();
    }
  });
});
