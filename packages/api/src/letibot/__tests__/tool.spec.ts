/**
 * The whole of one tool call: the exact URL and headers the fork sends to head-api, and what each
 * of its answers becomes — the whole payload, a call another session holds, a missing spill.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../target';
import { fetchLetibotToolCall } from '../tool';

const USER = 'user-0001';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging/box name';
const SESSION = encodeURIComponent(MODEL);
const CALL = 'call_read_1';

const appConfig = {
  endpoints: {
    custom: [
      { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
    ],
  },
} as unknown as AppConfig;

const fetchImpl = jest.fn();
const getUserKeyValues = jest.fn();

const deps = (over: Partial<LetibotHeadDeps> = {}) => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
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

const SPILLED = {
  version: 1,
  id: 'call_read_spilled',
  name: 'read',
  target: 'big.txt',
  outcome: 'ok',
  args: { path: 'big.txt' },
  args_bytes: 18,
  args_truncated: false,
  output: '     1| xxxxx\n[... 10464 bytes, 96 lines omitted; ...]\n',
  output_bytes: 10900,
  full: false,
  spill: '407e653df54b025f',
};

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('fetchLetibotToolCall', () => {
  const request = { appConfig, userId: USER, endpoint: ENDPOINT, model: MODEL, callId: CALL };

  test('reads the call with the user key at the session-scoped route, and never sends the server key', async () => {
    head(200, {
      version: 1,
      id: CALL,
      name: 'read',
      target: 'notes.txt',
      outcome: 'ok',
      args: { path: 'notes.txt' },
      args_bytes: 18,
      args_truncated: false,
      output: '412 passed\n',
      output_bytes: 11,
      full: true,
    });
    const result = await fetchLetibotToolCall(deps(), request);
    expect(result).toEqual({
      ok: true,
      tool: {
        version: 1,
        id: CALL,
        name: 'read',
        target: 'notes.txt',
        outcome: 'ok',
        args: { path: 'notes.txt' },
        args_bytes: 18,
        args_truncated: false,
        output: '412 passed\n',
        output_bytes: 11,
        full: true,
      },
    });
    expect(fetchImpl.mock.calls[0][0]).toBe(`${HEAD}/sessions/${SESSION}/tool/${CALL}`);
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(sentHeaders())).not.toContain(SERVER_KEY);
  });

  test('a call id is one encoded path segment, whatever characters it holds', async () => {
    head(200, { name: 'read', id: 'call/a?b' });
    await fetchLetibotToolCall(deps(), { ...request, callId: 'call/a?b' });
    expect(fetchImpl.mock.calls[0][0]).toBe(
      `${HEAD}/sessions/${SESSION}/tool/${encodeURIComponent('call/a?b')}`,
    );
  });

  test('a spilled call keeps `full: false` and the spill id: the answer says what it could not read', async () => {
    head(200, SPILLED);
    const result = await fetchLetibotToolCall(deps(), { ...request, callId: 'call_read_spilled' });
    expect(result).toEqual({ ok: true, tool: SPILLED });
    if (!result.ok) {
      throw new Error('expected the spilled payload');
    }
    expect(result.tool.full).toBe(false);
    expect(result.tool.spill).toBe('407e653df54b025f');
  });

  test('a whole call carries no spill key at all, and a cut call keeps its arguments as text', async () => {
    head(200, { name: 'bash', args: '{"command":"cargo test', args_truncated: true });
    const result = await fetchLetibotToolCall(deps(), request);
    if (!result.ok) {
      throw new Error('expected a payload');
    }
    expect(result.tool).not.toHaveProperty('spill');
    expect(result.tool.args).toBe('{"command":"cargo test');
    expect(result.tool.args_truncated).toBe(true);
    // What the route left out reads as the empty payload: no arguments, nothing cut, whole.
    expect(result.tool).toMatchObject({
      version: 1,
      id: '',
      target: '',
      outcome: 'ok',
      args_bytes: 0,
      output: '',
      output_bytes: 0,
      full: true,
    });
  });

  test('a call with no arguments reads as an empty object', async () => {
    head(200, { name: 'bash', args: null, args_bytes: 0 });
    const result = await fetchLetibotToolCall(deps(), request);
    if (!result.ok) {
      throw new Error('expected a payload');
    }
    expect(result.tool.args).toEqual({});
  });

  test("head-api's no_call and no_session are its 404 with the code and the sentence it wrote", async () => {
    head(404, {
      error: {
        code: 'no_call',
        message: 'session `e2e-session@staging` holds no tool call `call_read_elses`',
      },
    });
    const noCall = await fetchLetibotToolCall(deps(), { ...request, callId: 'call_read_elses' });
    expect(noCall).toEqual({
      ok: false,
      status: 404,
      code: 'no_call',
      message: 'session `e2e-session@staging` holds no tool call `call_read_elses`',
    });

    head(404, { error: { code: 'no_session', message: 'no session e2e-session@staging' } });
    const noSession = await fetchLetibotToolCall(deps(), request);
    expect(noSession).toEqual({
      ok: false,
      status: 404,
      code: 'no_session',
      message: 'no session e2e-session@staging',
    });
  });

  test('a call another user holds is 403 not_owner, and a status without a code still names one', async () => {
    head(403, { error: { code: 'not_owner', message: 'this call belongs to another user' } });
    const other = await fetchLetibotToolCall(deps(), request);
    expect(other).toEqual({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'this call belongs to another user',
    });

    head(404, { error: 'no such call' });
    const bare = await fetchLetibotToolCall(deps(), request);
    expect(bare).toEqual({ ok: false, status: 404, code: 'no_call', message: 'no such call' });

    head(500, null);
    const failed = await fetchLetibotToolCall(deps(), request);
    expect(failed).toEqual({
      ok: false,
      status: 500,
      code: 'head_failed',
      message: 'head-api answered 500',
    });
  });

  test('an unreachable head-api reads 502 no_daemon', async () => {
    fetchImpl.mockImplementation(() => Promise.reject(new Error('connect ECONNREFUSED')));
    const result = await fetchLetibotToolCall(deps(), request);
    expect(result).toEqual({
      ok: false,
      status: 502,
      code: 'no_daemon',
      message: 'letibot head-api is unreachable',
    });
  });

  test('a 200 that is no call is 502 no_daemon, not an empty payload', async () => {
    head(200, { version: 1, id: CALL });
    const result = await fetchLetibotToolCall(deps(), request);
    expect(result).toEqual({
      ok: false,
      status: 502,
      code: 'no_daemon',
      message: 'head-api answered a call this chat cannot read',
    });
  });

  test('refuses before asking head-api: no model, no call id, no key, a non-letibot endpoint', async () => {
    const noModel = await fetchLetibotToolCall(deps(), { ...request, model: '' });
    expect(noModel).toEqual({
      ok: false,
      status: 400,
      code: 'model_required',
      message: 'model is required',
    });

    const noCall = await fetchLetibotToolCall(deps(), { ...request, callId: '  ' });
    expect(noCall).toEqual({
      ok: false,
      status: 400,
      code: 'call_required',
      message: 'a call id is required',
    });

    const longCall = await fetchLetibotToolCall(deps(), { ...request, callId: 'c'.repeat(513) });
    expect(longCall).toMatchObject({ ok: false, status: 400, code: 'call_required' });

    getUserKeyValues.mockResolvedValue({});
    const noKey = await fetchLetibotToolCall(deps(), request);
    expect(noKey).toEqual({ ok: false, status: 400, code: 'no_user_key', message: 'no_user_key' });

    const other = await fetchLetibotToolCall(deps(), { ...request, endpoint: 'openai' });
    expect(other).toMatchObject({ ok: false, status: 400, code: 'bad_request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
