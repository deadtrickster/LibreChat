/**
 * The children, transcript and board forwards: the exact URL and headers the fork sends to
 * head-api, what each of its refusals becomes, and that the server's configured key is never the
 * one sent.
 */
import type { AppConfig } from '@librechat/data-schemas';
import {
  addLetibotTodo,
  fetchLetibotChildTranscript,
  fetchLetibotChildren,
  fetchLetibotTodos,
  moveLetibotTodo,
} from '../drawers';

const USER = 'user-0003';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0003';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging';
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

const deps = () => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
});

function head(status: number, body: unknown) {
  fetchImpl.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const sentUrl = (call = 0) => fetchImpl.mock.calls[call][0] as string;
const sentInit = (call = 0) => fetchImpl.mock.calls[call][1] as RequestInit;
const sentHeaders = (call = 0) => sentInit(call).headers as Record<string, string>;

const CHILDREN = {
  children: [
    {
      id: 's-head-child',
      title: 'survey the tree',
      state: 'done',
      model: 'glm',
      started_ms: 1797947423000,
      last_message_preview: 'eleven crates, three seams.',
    },
  ],
};

const PAGE = {
  child: 's-head-pagekid',
  rows: [{ kind: 'user', speaker: 'agent', text: 'read the readme', i: 0, ts: 1797947401000 }],
  total: 4,
  dropped: 0,
  next_before: 4,
};

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('fetchLetibotChildren', () => {
  const request = { appConfig, userId: USER, endpoint: ENDPOINT, model: MODEL };

  test('reads the list with the user key, at the session route, model percent-encoded', async () => {
    head(200, CHILDREN);
    const result = await fetchLetibotChildren(deps(), request);
    expect(result).toEqual({ ok: true, children: CHILDREN.children });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/children`);
    expect(sentInit().method).toBe('GET');
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(sentHeaders())).not.toContain(SERVER_KEY);
  });

  test("a non-owner key is head-api's 403 by code, and a missing session its 404", async () => {
    head(403, { error: { code: 'not_owner', message: 'only an owner lists children' } });
    expect(await fetchLetibotChildren(deps(), request)).toEqual({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'only an owner lists children',
    });
    head(404, { error: { code: 'no_session', message: 'no such session' } });
    expect(await fetchLetibotChildren(deps(), request)).toEqual({
      ok: false,
      status: 404,
      code: 'no_session',
      message: 'no such session',
    });
  });

  test('a session with no daemon standing is 502 no_daemon, passed through', async () => {
    head(502, { error: { code: 'no_daemon', message: 'no daemon answers for it' } });
    expect(await fetchLetibotChildren(deps(), request)).toEqual({
      ok: false,
      status: 502,
      code: 'no_daemon',
      message: 'no daemon answers for it',
    });
  });

  test('an unreachable head-api reads 502 head_unreachable', async () => {
    fetchImpl.mockImplementation(() => Promise.reject(new Error('connect ECONNREFUSED')));
    expect(await fetchLetibotChildren(deps(), request)).toEqual({
      ok: false,
      status: 502,
      code: 'head_unreachable',
      message: 'letibot head-api is unreachable',
    });
  });

  test('refuses before asking head-api: no model, no key, a non-letibot endpoint', async () => {
    expect(await fetchLetibotChildren(deps(), { ...request, model: '' })).toEqual({
      ok: false,
      status: 400,
      code: 'model_required',
      message: 'model is required',
    });
    getUserKeyValues.mockResolvedValue({});
    expect(await fetchLetibotChildren(deps(), request)).toEqual({
      ok: false,
      status: 400,
      code: 'no_user_key',
      message: 'no_user_key',
    });
    const other = await fetchLetibotChildren(deps(), { ...request, endpoint: 'openai' });
    expect(other).toMatchObject({ ok: false, status: 400, code: 'bad_request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('fetchLetibotChildTranscript', () => {
  const request = {
    appConfig,
    userId: USER,
    endpoint: ENDPOINT,
    model: MODEL,
    child: 's-head-pagekid',
  };

  test('reads a page with the user key and keeps the cursor the read answered', async () => {
    head(200, PAGE);
    const result = await fetchLetibotChildTranscript(deps(), request);
    expect(result).toEqual({ ok: true, page: { ...PAGE, next_before: 4 } });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/children/s-head-pagekid/transcript`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('limit and before ride the query, clamped as head-api clamps them', async () => {
    head(200, { ...PAGE, next_before: null });
    await fetchLetibotChildTranscript(deps(), { ...request, limit: 25, before: 4 });
    expect(sentUrl()).toBe(
      `${HEAD}/sessions/${SESSION}/children/s-head-pagekid/transcript?limit=25&before=4`,
    );
    await fetchLetibotChildTranscript(deps(), { ...request, limit: 9999, before: 0 });
    expect(sentUrl(1)).toBe(
      `${HEAD}/sessions/${SESSION}/children/s-head-pagekid/transcript?limit=200`,
    );
  });

  test("a child of another session is 404 no_child, never somebody else's transcript", async () => {
    head(404, { error: { code: 'no_child', message: 'not a child of this session' } });
    expect(await fetchLetibotChildTranscript(deps(), request)).toEqual({
      ok: false,
      status: 404,
      code: 'no_child',
      message: 'not a child of this session',
    });
  });

  test('a child id with a slash names no route and is refused before head-api', async () => {
    const result = await fetchLetibotChildTranscript(deps(), { ...request, child: '../cards' });
    expect(result).toEqual({
      ok: false,
      status: 400,
      code: 'child_required',
      message: 'child is required',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('fetchLetibotTodos', () => {
  const request = { appConfig, userId: USER, endpoint: ENDPOINT, model: MODEL };
  const BOARD = {
    todos: [
      {
        content: 'Draft the route',
        status: 'in_progress',
        by: 'model',
        needs: [{ kind: 'row', content: 'Write the golden' }],
      },
      { content: 'Write the golden', status: 'pending', by: 'operator', needs: [] },
    ],
  };

  test('reads the board with the user key, every word the daemon used', async () => {
    head(200, BOARD);
    expect(await fetchLetibotTodos(deps(), request)).toEqual({ ok: true, todos: BOARD.todos });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/todos`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('a key without the owner marker is 403 not_owner', async () => {
    head(403, { error: { code: 'not_owner', message: 'owner only' } });
    expect(await fetchLetibotTodos(deps(), request)).toMatchObject({
      ok: false,
      status: 403,
      code: 'not_owner',
    });
  });
});

describe('addLetibotTodo', () => {
  const request = {
    appConfig,
    userId: USER,
    endpoint: ENDPOINT,
    model: MODEL,
    content: 'Pin the card dock',
  };

  test("posts the words to the operator's half and reads back the 202 the daemon answered", async () => {
    head(202, {
      accepted: true,
      content: 'Pin the card dock',
      status: 'pending',
      by: 'operator',
    });
    const result = await addLetibotTodo(deps(), request);
    expect(result).toEqual({
      ok: true,
      status: 202,
      written: {
        accepted: true,
        content: 'Pin the card dock',
        status: 'pending',
        by: 'operator',
      },
    });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/todos`);
    expect(sentInit().method).toBe('POST');
    expect(JSON.parse(sentInit().body as string)).toEqual({ content: 'Pin the card dock' });
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(sentHeaders())).not.toContain(SERVER_KEY);
  });

  test('a status sent along rides the body; the same words twice are 409 already_there', async () => {
    head(202, { accepted: true, content: 'x', status: 'in_progress', by: 'operator' });
    await addLetibotTodo(deps(), { ...request, content: 'x', status: 'in_progress' });
    expect(JSON.parse(sentInit().body as string)).toEqual({ content: 'x', status: 'in_progress' });

    head(409, { error: { code: 'already_there', message: 'a row with those words is held' } });
    expect(await addLetibotTodo(deps(), request)).toEqual({
      ok: false,
      status: 409,
      code: 'already_there',
      message: 'a row with those words is held',
    });
  });

  test("no words, words over the board's cap, or a status outside the five are refused here", async () => {
    expect(await addLetibotTodo(deps(), { ...request, content: '   ' })).toEqual({
      ok: false,
      status: 400,
      code: 'no_content',
      message: 'a row needs words',
    });
    const long = await addLetibotTodo(deps(), { ...request, content: 'x'.repeat(4097) });
    expect(long).toMatchObject({ ok: false, status: 400, code: 'no_content' });
    expect(await addLetibotTodo(deps(), { ...request, status: 'done' })).toEqual({
      ok: false,
      status: 400,
      code: 'bad_status',
      message: 'a status is one of the five words the board knows',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('moveLetibotTodo', () => {
  const request = {
    appConfig,
    userId: USER,
    endpoint: ENDPOINT,
    model: MODEL,
    content: 'Write the golden',
    status: 'completed',
  };

  test('patches the one row by its exact words, with the status it moves to', async () => {
    head(202, { accepted: true, content: 'Write the golden', status: 'completed', by: 'operator' });
    const result = await moveLetibotTodo(deps(), request);
    expect(result).toMatchObject({
      ok: true,
      status: 202,
      written: { content: 'Write the golden', status: 'completed' },
    });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/todos`);
    expect(sentInit().method).toBe('PATCH');
    expect(JSON.parse(sentInit().body as string)).toEqual({
      content: 'Write the golden',
      status: 'completed',
    });
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test("a row the model wrote is head-api's 403 not_yours, passed through by code", async () => {
    head(403, {
      error: {
        code: 'not_yours',
        message: 'that row was written by `model`: only a row `by: "operator"` is moved from here',
      },
    });
    expect(await moveLetibotTodo(deps(), { ...request, content: 'Draft the route' })).toEqual({
      ok: false,
      status: 403,
      code: 'not_yours',
      message: 'that row was written by `model`: only a row `by: "operator"` is moved from here',
    });
  });

  test('words no row carries are 404 no_row', async () => {
    head(404, { error: { code: 'no_row', message: 'no such row' } });
    expect(
      await moveLetibotTodo(deps(), { ...request, content: 'nobody wrote this' }),
    ).toMatchObject({
      ok: false,
      status: 404,
      code: 'no_row',
    });
  });

  test('a move without a status is refused here: a state move needs the state', async () => {
    const result = await moveLetibotTodo(deps(), { ...request, status: undefined });
    expect(result).toMatchObject({ ok: false, status: 400, code: 'bad_status' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
