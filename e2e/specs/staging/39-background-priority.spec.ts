import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { MOCK_URL, close, expectAlive, open, startChat } from './helpers';

/**
 * The llama servers behind our self-hosted endpoints schedule by `X-Llama-Priority`: `batch`
 * queues behind interactive turns. A call no person watches — here the memory agent's extraction —
 * arrives marked `batch`, and the person's own chat turn arrives unmarked. The Titles endpoint
 * configures `interactive`, and a configured priority wins over the background mark. Everything this stack talks to is self-hosted (the mock is a compose service name),
 * so what distinguishes the calls is what they are, not where they go.
 */
type LogRow = {
  t: number;
  method: string;
  path: string;
  body?: { model?: string; tools?: Array<{ function?: { name?: string } }> };
  headers?: Record<string, string>;
};

const PRIORITY = 'x-llama-priority';

async function modelCalls(mock: APIRequestContext): Promise<LogRow[]> {
  const log: LogRow[] = await (await mock.get('/_log')).json();
  return log.filter(
    (row) => row.method === 'POST' && row.path.split('?')[0] === '/v1/chat/completions',
  );
}

/** The memory agent's extraction is the only call that asks for the memory tools. */
const isMemoryCall = (row: LogRow) =>
  (row.body?.tools ?? []).some((tool) => tool?.function?.name === 'set_memory');
const isTitleCall = (row: LogRow) => row.body?.model === 'mock-title';
/** The agent's turn carries the agent's tools; the title and the summary carry none. */
const isChatTurn = (row: LogRow) =>
  !isTitleCall(row) && !isMemoryCall(row) && (row.body?.tools ?? []).length > 0;

test('the memory agent is marked background, the title keeps its endpoint’s priority, the person’s turn is unmarked', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  const kid = await open(browser, 'kid');
  try {
    const startedAt = Date.now() / 1000;
    await startChat(kid, `background priority e2e-${Date.now()}`);
    const since = async () => (await modelCalls(mock)).filter((row) => row.t >= startedAt);

    // The title is generated as the turn runs; the memory extractor runs once it ends.
    await expect
      .poll(async () => (await since()).some(isTitleCall), { timeout: 60_000 })
      .toBe(true);
    await expect
      .poll(async () => (await since()).some(isMemoryCall), { timeout: 60_000 })
      .toBe(true);

    const calls = await since();
    const chat = calls.find(isChatTurn);
    expect(chat, 'the chat turn reached the mock').toBeDefined();
    expect(chat!.headers?.[PRIORITY], 'a chat turn is served first').toBeUndefined();

    const title = calls.find(isTitleCall);
    expect(title!.headers?.[PRIORITY], 'the endpoint’s configured priority wins').toBe(
      'interactive',
    );

    const memory = calls.find(isMemoryCall);
    expect(memory!.headers?.[PRIORITY], 'the memory agent queues as background').toBe('batch');

    await expectAlive(kid);
  } finally {
    await mock.dispose();
    await close(kid);
  }
});
