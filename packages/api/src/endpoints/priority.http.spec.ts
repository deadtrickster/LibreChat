import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ChatOpenAI } from '@librechat/agents/llm/openai';
import { getOpenAIConfig } from './openai/config';

/**
 * A local model server that records the headers of every request. The same `getOpenAIConfig`
 * a title, memory or summary call is built from, sent through the client the agents SDK
 * builds, so the assertion is about the bytes on the wire, not the configuration shape.
 */
function recordingServer() {
  const seen: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    seen.push(req.headers);
    req.on('data', () => undefined);
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-local',
          object: 'chat.completion',
          created: 0,
          model: 'local-model',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  return new Promise<{
    url: string;
    seen: http.IncomingHttpHeaders[];
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        seen,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function send({ url, background }: { url: string; background?: boolean }) {
  const { llmConfig, configOptions } = getOpenAIConfig('local-key', {
    reverseProxyUrl: url,
    background,
  });
  /** `getOpenAIConfig`'s `configuration` is the SDK client options the agents' own client is
   *  built from; the public ChatOpenAI constructor types only the openai package's subset. */
  const fields = {
    ...llmConfig,
    model: 'local-model',
    apiKey: 'local-key',
    configuration: configOptions,
    streaming: false,
    maxRetries: 0,
  } as ConstructorParameters<typeof ChatOpenAI>[0];
  const model = new ChatOpenAI(fields);
  await model.invoke('hello');
}

describe('background priority on the wire', () => {
  it('sends X-Llama-Priority: batch for a background call to a self-hosted server', async () => {
    const server = await recordingServer();
    try {
      await send({ url: server.url, background: true });

      expect(server.seen).toHaveLength(1);
      expect(server.seen[0]['x-llama-priority']).toBe('batch');
    } finally {
      await server.close();
    }
  });

  it('sends no priority header for an interactive call to the same server', async () => {
    const server = await recordingServer();
    try {
      await send({ url: server.url });

      expect(server.seen).toHaveLength(1);
      expect(server.seen[0]['x-llama-priority']).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});
