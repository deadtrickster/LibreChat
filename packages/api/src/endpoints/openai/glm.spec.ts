import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { concat } from '@langchain/core/utils/stream';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { ChatOpenAI } from '@librechat/agents/llm/openai';
import { EModelEndpoint } from 'librechat-data-provider';
import { shouldReplayReasoningContent } from '~/agents/run';
import { getOpenAILLMConfig } from './llm';
import { installGlmStreamCompat, isGlmBaseURL, isGlmEndpoint, isGlmModel } from './glm';

const FIXTURES = join(__dirname, '__fixtures__', 'glm');
const fixture = (name: string) => readFileSync(join(FIXTURES, name), 'utf8');

/** Recorded from api.z.ai (glm-5.4, stream: true): a tool call with no preamble, so the
 *  first delta carries `tool_calls` and NO `role` (the shape that broke LibreChat). */
const ROLELESS_TOOL_TURN = fixture('tool-roleless.sse');
/** Recorded plain answer: role on the first delta, content, finish_reason stop. */
const PLAIN_TURN = fixture('plain.sse');

type Served = { body: unknown };

/** Serves one SSE body per request, recording the parsed request bodies. */
async function withModelServer(
  responses: string[],
  run: (baseURL: string, requests: Served[]) => Promise<void>,
): Promise<void> {
  const requests: Served[] = [];
  let next = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        requests.push({ body: JSON.parse(raw) });
      } catch {
        requests.push({ body: raw });
      }
      const body = responses[Math.min(next, responses.length - 1)];
      next += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/v1`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function buildModel(baseURL: string, model: string, extra: Record<string, unknown> = {}) {
  return new ChatOpenAI({
    apiKey: 'test-key',
    model,
    streaming: true,
    maxRetries: 0,
    ...extra,
    configuration: { baseURL },
  } as never);
}

async function aggregate(model: ChatOpenAI, messages: Array<unknown>) {
  let agg: unknown;
  for await (const chunk of await model.stream(messages as never)) {
    agg = agg == null ? chunk : concat(agg as never, chunk as never);
  }
  return agg as {
    content: unknown;
    tool_calls?: Array<{ id?: string; name: string; args: Record<string, unknown> }>;
  };
}

describe('GLM stream compatibility', () => {
  beforeAll(() => {
    installGlmStreamCompat();
  });

  it('recognizes GLM doors by model name or base URL', () => {
    expect(isGlmModel('glm-5.4')).toBe(true);
    expect(isGlmModel('zhipu/glm-5.4')).toBe(true);
    expect(isGlmModel('vllm/release/glm-5-2')).toBe(true);
    expect(isGlmModel('gpt-4o')).toBe(false);
    expect(isGlmBaseURL('https://api.z.ai/api/coding/paas/v4')).toBe(true);
    expect(isGlmBaseURL('https://open.bigmodel.cn/api/paas/v4')).toBe(true);
    expect(isGlmBaseURL('https://api.deepseek.com/v1')).toBe(false);
    expect(isGlmEndpoint({ model: 'kimi-k3', baseURL: 'https://api.kimi.ai/coding/v1' })).toBe(false);
  });

  it('turns a role-less GLM tool turn into tool_calls, so the follow-up is sent', async () => {
    await withModelServer([ROLELESS_TOOL_TURN, PLAIN_TURN], async (baseURL, requests) => {
      const model = buildModel(baseURL, 'glm-5.4', { includeReasoningContent: true });
      const toolTurn = await aggregate(model, [
        new SystemMessage('You are a concise agent.'),
        new HumanMessage('Now get MSFT price too, with get_price and no preamble.'),
      ]);

      expect(toolTurn.tool_calls).toEqual([
        {
          id: 'call_ab288245f99049d688b94893',
          name: 'get_price',
          args: { ticker: 'MSFT' },
          type: 'tool_call',
        },
      ]);

      const call = toolTurn.tool_calls![0];
      const followUp = await aggregate(model, [
        new SystemMessage('You are a concise agent.'),
        new HumanMessage('Now get MSFT price too, with get_price and no preamble.'),
        new AIMessage({
          content: '',
          tool_calls: [{ id: call.id!, name: call.name, args: call.args }],
        }),
        new ToolMessage({ tool_call_id: call.id!, content: '{"price":231.4}' }),
      ]);

      expect(requests).toHaveLength(2);
      const second = requests[1].body as { messages: Array<Record<string, unknown>> };
      expect(second.messages[2]).toMatchObject({
        role: 'assistant',
        tool_calls: [{ id: call.id, type: 'function', function: { name: 'get_price' } }],
      });
      expect(second.messages[3]).toMatchObject({ role: 'tool', tool_call_id: call.id });

      expect(Array.isArray(followUp.content)).toBe(false);
      expect(String(followUp.content)).toContain('nodes and relationships');
      expect(followUp.tool_calls ?? []).toHaveLength(0);
    });
  });

  it('leaves a non-GLM door on upstream behaviour (role-less delta still loses the call)', async () => {
    await withModelServer([ROLELESS_TOOL_TURN], async (baseURL) => {
      const model = buildModel(baseURL, 'gpt-4o');
      const turn = await aggregate(model, [new HumanMessage('get MSFT price')]);
      expect(turn.tool_calls ?? []).toHaveLength(0);
    });
  });

  it('leaves a plain GLM turn unchanged', async () => {
    await withModelServer([PLAIN_TURN], async (baseURL) => {
      const model = buildModel(baseURL, 'glm-5.4', { includeReasoningContent: true });
      const turn = await aggregate(model, [new HumanMessage('name the defining feature')]);
      expect(String(turn.content)).toBe(
        'It stores data as nodes and relationships (edges) representing connections, rather than in tables.',
      );
      expect(turn.tool_calls ?? []).toHaveLength(0);
    });
  });

  it('configures GLM endpoints to echo reasoning_content on tool turns', () => {
    const glm = getOpenAILLMConfig({
      apiKey: 'test-key',
      streaming: true,
      baseURL: 'https://api.z.ai/api/coding/paas/v4',
      endpoint: EModelEndpoint.custom,
      modelOptions: { model: 'glm-5.4' },
    });
    expect(glm.llmConfig.includeReasoningContent).toBe(true);

    const other = getOpenAILLMConfig({
      apiKey: 'test-key',
      streaming: true,
      baseURL: 'https://api.example.test/v1',
      endpoint: EModelEndpoint.custom,
      modelOptions: { model: 'llama-3.3-70b' },
    });
    expect(other.llmConfig.includeReasoningContent).toBeUndefined();
  });

  it('replays reasoning_content on cross-turn GLM history, not on other doors', () => {
    expect(shouldReplayReasoningContent({ provider: 'openAI', model: 'glm-5.4' })).toBe(true);
    expect(shouldReplayReasoningContent({ provider: 'openAI', model: 'llama-3.3-70b' })).toBe(false);
  });
});
