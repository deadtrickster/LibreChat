/**
 * The session half: stopping the running turn and reading the session status, with the exact URL
 * and headers the fork sends to head-api, and what each of its refusals becomes.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotInterruptDeps } from '../session';
import {
  LETIBOT_INTERRUPT_TIMEOUT_MS,
  fetchLetibotSessionStatus,
  interruptLetibotSession,
  parseLetibotNotice,
} from '../session';

const USER = 'user-0001';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging/box name';
const SESSION = encodeURIComponent(MODEL);

const appConfig = {
  endpoints: {
    custom: [
      { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
    ],
  },
} as unknown as AppConfig;

const fetchImpl = jest.fn();
const getUserKeyValues = jest.fn();
const findConversation = jest.fn();

const deps = (over: Partial<LetibotInterruptDeps> = {}) => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
  findConversation,
  ...over,
});

function head(status: number, body: unknown) {
  fetchImpl.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

/** The headers of one call to head-api, as the fork sent them. */
const sentHeaders = (call = 0) =>
  (fetchImpl.mock.calls[call][1] as RequestInit).headers as Record<string, string>;

const STALL = {
  version: 1,
  level: 'warn',
  kind: 'stall',
  text: 'The provider has not answered for 90 s.',
  since_ms: 1734567890000,
  model: 'e2e-session@staging',
  follow: null,
};

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  findConversation.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('interruptLetibotSession', () => {
  const request = { appConfig, userId: USER, endpoint: ENDPOINT, model: MODEL };

  test('posts to the session route with the user key, and names the turn head-api stops', async () => {
    head(202, { interrupting: true, turn_id: 'turn-7' });
    const result = await interruptLetibotSession(deps(), request);
    expect(result).toEqual({ ok: true, interrupting: true, turnId: 'turn-7' });
    expect(fetchImpl.mock.calls[0][0]).toBe(`${HEAD}/sessions/${SESSION}/interrupt`);
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.body).toBeUndefined();
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(sentHeaders())).not.toContain(SERVER_KEY);
  });

  test('a turn that already ended reads as not interrupting', async () => {
    head(200, { interrupting: false });
    const result = await interruptLetibotSession(deps(), request);
    expect(result).toEqual({ ok: true, interrupting: false, turnId: null });
  });

  test("head-api's unknown session is its 404 and message", async () => {
    head(404, { error: { code: 'unknown_model', message: 'no such session' } });
    const result = await interruptLetibotSession(deps(), request);
    expect(result).toEqual({ ok: false, status: 404, error: 'no such session' });
  });

  test('an unreachable head-api reads 502', async () => {
    fetchImpl.mockImplementation(() => Promise.reject(new Error('connect ECONNREFUSED')));
    const result = await interruptLetibotSession(deps(), request);
    expect(result).toEqual({ ok: false, status: 502, error: 'letibot head-api is unreachable' });
  });

  test('the wait is bounded: an interrupt that never answers reads 502', async () => {
    let signal: AbortSignal | undefined;
    fetchImpl.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal = init.signal ?? undefined;
          signal?.addEventListener('abort', () =>
            reject(new Error('The operation was aborted due to timeout')),
          );
        }),
    );
    const pending = interruptLetibotSession(deps(), request);
    // The key is read before head-api is called: let that settle, not the call.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(signal).toBeDefined();
    signal?.dispatchEvent(new Event('abort'));
    await expect(pending).resolves.toEqual({
      ok: false,
      status: 502,
      error: 'letibot head-api is unreachable',
    });
  });

  test('that wait is shorter than the card routes: Stop is pressed with a spinner on it', () => {
    expect(LETIBOT_INTERRUPT_TIMEOUT_MS).toBeGreaterThan(0);
    expect(LETIBOT_INTERRUPT_TIMEOUT_MS).toBeLessThan(15_000);
  });

  test('refuses before asking head-api: no model, no key, a non-letibot endpoint', async () => {
    const noModel = await interruptLetibotSession(deps(), { ...request, model: '' });
    expect(noModel).toEqual({ ok: false, status: 400, error: 'model is required' });

    getUserKeyValues.mockResolvedValue({});
    const noKey = await interruptLetibotSession(deps(), request);
    expect(noKey).toEqual({ ok: false, status: 400, error: 'no_user_key' });

    const other = await interruptLetibotSession(deps(), { ...request, endpoint: 'openai' });
    expect(other).toMatchObject({ ok: false, status: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('a stop that names the conversation finds its endpoint and model first', async () => {
    head(202, { interrupting: true, turn_id: 'turn-1' });
    findConversation.mockResolvedValue({ endpoint: ENDPOINT, model: MODEL });
    const result = await interruptLetibotSession(deps(), {
      appConfig,
      userId: USER,
      endpoint: '',
      conversationId: 'convo-1',
    });
    expect(result).toEqual({ ok: true, interrupting: true, turnId: 'turn-1' });
    expect(findConversation).toHaveBeenCalledWith(USER, 'convo-1');
    expect(fetchImpl.mock.calls[0][0]).toBe(`${HEAD}/sessions/${SESSION}/interrupt`);
  });

  test('a conversation the user does not have is 404, and head-api is asked nothing', async () => {
    findConversation.mockResolvedValue(null);
    const result = await interruptLetibotSession(deps(), {
      appConfig,
      userId: USER,
      endpoint: ENDPOINT,
      conversationId: 'someone-elses',
    });
    expect(result).toEqual({ ok: false, status: 404, error: 'unknown_conversation' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  test('a failed lookup is an error, not a missing conversation', async () => {
    findConversation.mockRejectedValue(new Error('db down'));
    await expect(
      interruptLetibotSession(deps(), {
        appConfig,
        userId: USER,
        endpoint: ENDPOINT,
        conversationId: 'convo-1',
      }),
    ).rejects.toThrow('db down');
  });
});

describe('fetchLetibotSessionStatus', () => {
  const request = { appConfig, userId: USER, endpoint: ENDPOINT, model: MODEL };

  test('reads the status with the user key and keeps the notice as it came', async () => {
    head(200, {
      model: 'e2e-session@staging',
      llm: 'glm-5',
      state: 'running',
      notice: STALL,
      context_tokens: 12000,
      context_window: 200000,
    });
    const result = await fetchLetibotSessionStatus(deps({ findConversation: undefined }), request);
    expect(result).toEqual({
      ok: true,
      status: {
        model: 'e2e-session@staging',
        llm: 'glm-5',
        state: 'running',
        notice: STALL,
        context_tokens: 12000,
        context_window: 200000,
      },
    });
    expect(fetchImpl.mock.calls[0][0]).toBe(`${HEAD}/sessions/${SESSION}/status`);
    expect((fetchImpl.mock.calls[0][1] as RequestInit).method).toBe('GET');
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('fills in what head-api left out: idle, no notice, zero tokens', async () => {
    head(200, { model: 'e2e-session@staging', state: 'paused', context_tokens: 'many' });
    const result = await fetchLetibotSessionStatus(deps(), request);
    expect(result).toEqual({
      ok: true,
      status: {
        model: 'e2e-session@staging',
        llm: '',
        state: 'idle',
        notice: null,
        context_tokens: 0,
        context_window: 0,
      },
    });
  });

  test('the `ctx` row is read as the same pair the flat answer carries', async () => {
    /* head-api measures the session in `ctx`; the interrupt path's reader keeps the flat shape. */
    head(200, {
      model: 'e2e-session@staging',
      llm: 'glm-5',
      state: 'idle',
      ctx: { resident: 41234, window: 262144, cached_pct: 92 },
    });
    const result = await fetchLetibotSessionStatus(deps(), request);
    expect(result).toEqual({
      ok: true,
      status: {
        model: 'e2e-session@staging',
        llm: 'glm-5',
        state: 'idle',
        notice: null,
        context_tokens: 41234,
        context_window: 262144,
      },
    });
  });

  test('a stored session with no daemon behind it reads as stopped', async () => {
    head(200, { model: 'e2e-session@staging', state: 'stopped' });
    const result = await fetchLetibotSessionStatus(deps(), request);
    expect(result.ok && result.status.state).toBe('stopped');
  });

  test('an unknown session is 404 with its message; unreachable is 502', async () => {
    head(404, { error: { code: 'unknown_model', message: 'no such session' } });
    const missing = await fetchLetibotSessionStatus(deps(), request);
    expect(missing).toEqual({ ok: false, status: 404, error: 'no such session' });

    fetchImpl.mockImplementation(() => Promise.reject(new Error('socket hang up')));
    const unreachable = await fetchLetibotSessionStatus(deps(), request);
    expect(unreachable).toEqual({
      ok: false,
      status: 502,
      error: 'letibot head-api is unreachable',
    });
  });

  test('a user with no stored key gets no_user_key and head-api is asked nothing', async () => {
    getUserKeyValues.mockResolvedValue({});
    const result = await fetchLetibotSessionStatus(deps(), request);
    expect(result).toEqual({ ok: false, status: 400, error: 'no_user_key' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('parseLetibotNotice', () => {
  test('a notice without text, or of another version, is no notice', () => {
    expect(parseLetibotNotice({ ...STALL, text: '  ' })).toBeNull();
    expect(parseLetibotNotice({ ...STALL, version: 2 })).toBeNull();
    expect(parseLetibotNotice('stall')).toBeNull();
  });

  test('a level this fork does not know reads as info; numbers it cannot read are zero', () => {
    expect(parseLetibotNotice({ ...STALL, level: 'critical', since_ms: 'now' })).toEqual({
      ...STALL,
      level: 'info',
      since_ms: 0,
    });
  });

  test("head-api's code is the notice's kind, and turn_continues carries its follow route", () => {
    const follow = {
      method: 'POST',
      path: '/v1/chat/completions',
      body: { stream: true, letibot: { follow: true } },
    };
    expect(
      parseLetibotNotice({
        version: 1,
        level: 'info',
        code: 'turn_continues',
        text: 'the session is still working; the rest of this turn arrives in the chat',
        model: '',
        since_ms: 1800000,
        follow,
      }),
    ).toEqual({
      version: 1,
      level: 'info',
      kind: 'turn_continues',
      text: 'the session is still working; the rest of this turn arrives in the chat',
      since_ms: 1800000,
      model: '',
      follow,
    });
  });
});
