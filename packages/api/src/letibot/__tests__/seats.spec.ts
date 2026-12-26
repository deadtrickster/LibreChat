/**
 * The seats half: the coordinator's roster across boxes, one seat's board and the operator's DM
 * thread with it, with the exact URL, headers and body the fork sends to head-api, and which
 * refusal keeps head-api's own code and sentence. The head-api token never appears in anything the
 * caller gets back: the only place it goes is the `authorization` header of the request to the head.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../head';
import {
  MAX_SEAT_PAGE,
  answerLetibotSeatTodo,
  fetchLetibotSeats,
  moveLetibotSeatTodo,
  seatAnswerBody,
  fetchLetibotSeatTodos,
  openLetibotSeatEvents,
  postLetibotSeatMessage,
  readLetibotSeatMessages,
  seatPathRefusal,
  seatReadQueryRefusal,
  fileLetibotSeatTodo,
  parseSeatCapability,
} from '../seats';

const USER = 'user-0001';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const SEAT = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';

const appConfig = {
  endpoints: {
    custom: [
      { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
    ],
  },
} as unknown as AppConfig;

const fetchImpl = jest.fn();
const getUserKeyValues = jest.fn();

const deps = (over: Partial<LetibotHeadDeps> = {}): LetibotHeadDeps => ({
  getUserKeyValues,
  fetchImpl: fetchImpl as unknown as typeof fetch,
  ...over,
});

const request = <T extends Record<string, unknown> = Record<string, never>>(over = {} as T) => ({
  appConfig,
  userId: USER,
  endpoint: ENDPOINT,
  ...over,
});

function head(status: number, body: unknown) {
  fetchImpl.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

/** A DM head-api answers with `seq`, then the thread read back holding the operator's `text`. */
function said(seq: number, text: string) {
  fetchImpl
    .mockImplementationOnce(() =>
      Promise.resolve({ status: 201, json: () => Promise.resolve({ seq }) }),
    )
    .mockImplementationOnce(() =>
      Promise.resolve({
        status: 200,
        json: () =>
          Promise.resolve({
            messages: [
              { seq, ts: 1, author: 'operator', kind: 'operator', to: null, thread: null, text },
            ],
            last_seq: seq,
          }),
      }),
    );
}

const calledUrl = (call = 0) => fetchImpl.mock.calls[call][0] as string;
const calledInit = (call = 0) => fetchImpl.mock.calls[call][1] as RequestInit;
const sentHeaders = (call = 0) => calledInit(call).headers as Record<string, string>;

const SEAT_ROW = {
  id: SEAT,
  name: 'cc@box2',
  kind: 'cc-seat',
  box: 'box2',
  live: true,
  who: 'cc@box2 · reviewing the routes',
  open_rows: [
    { content: 'review the routes', status: 'pending', by: 'operator', when: null, needs: [] },
  ],
  last_activity_ms: null,
};

const TODO = {
  content: 'ship the seats list',
  status: 'in_progress',
  by: 'model',
  when: null,
  needs: [{ kind: 'row', content: 'write the golden' }],
};

const MESSAGE = {
  seq: 1,
  ts: 1766412345,
  author: 'operator',
  kind: 'operator',
  to: 'cc@box2',
  thread: null,
  text: 'the gate is green',
};

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('GET /v1/seats', () => {
  it('lists the seats with the requesting user key, never the configured one', async () => {
    head(200, { seats: [SEAT_ROW] });
    const result = await fetchLetibotSeats(deps(), request());
    expect(result).toEqual({ ok: true, seats: [SEAT_ROW] });
    expect(calledUrl()).toBe(`${HEAD}/seats`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(result)).not.toContain(USER_TOKEN);
    expect(JSON.stringify(result)).not.toContain(SERVER_KEY);
  });

  it('asks for the subagents only when all is named', async () => {
    head(200, { seats: [] });
    await fetchLetibotSeats(deps(), request({ all: '1' }));
    expect(calledUrl()).toBe(`${HEAD}/seats?all=1`);
  });

  it('keeps a remote seat whose board is null, and a subagent row marked', async () => {
    head(200, {
      seats: [
        { ...SEAT_ROW, open_rows: null },
        { ...SEAT_ROW, id: 'box2/s-kid', subagent: true, live: false },
        { name: 'no id' },
      ],
    });
    const result = await fetchLetibotSeats(deps(), request({ all: true }));
    expect(result.ok && result.seats).toHaveLength(2);
    expect(result.ok && result.seats[0].open_rows).toBeNull();
    expect(result.ok && result.seats[1].subagent).toBe(true);
  });

  it("refuses a key that is not the owner's with head-api's own code and sentence", async () => {
    head(403, {
      error: {
        code: 'not_owner',
        message: 'this token is not marked owner: only an owner line may read the seats',
      },
    });
    const result = await fetchLetibotSeats(deps(), request());
    expect(result).toEqual({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'this token is not marked owner: only an owner line may read the seats',
    });
  });

  it('answers 503 room_unreachable for a dark coordinator, never an empty roster', async () => {
    head(503, {
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/letibot/room.sock' },
    });
    const result = await fetchLetibotSeats(deps(), request());
    expect(result).toEqual({
      ok: false,
      status: 503,
      code: 'room_unreachable',
      message: 'no room coordinator at /run/letibot/room.sock',
    });
  });
});

describe('GET /v1/seats/{id}/todos', () => {
  it('names the seat percent-encoded and keeps its waits and author', async () => {
    head(200, { seat: SEAT, rows: [TODO] });
    const result = await fetchLetibotSeatTodos(deps(), request({ seatId: SEAT }));
    expect(result).toEqual({ ok: true, seat: SEAT, rows: [TODO], updatedMs: null });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos`);
  });

  it("keeps each wait's own target and age, and when the board was written", async () => {
    head(200, {
      seat: SEAT,
      updated_ms: 1798150000000,
      rows: [
        {
          content: 'land the stack',
          status: 'pending',
          by: 'model',
          when: null,
          needs: [
            { kind: 'child', id: 's-1798018507693923190' },
            { kind: 'queue', id: 'm-4211' },
            { kind: 'job', handle: 'gate' },
            { kind: 'todo', seat: 'cc@box2', content: 'write the golden' },
            { kind: 'external', what: 'the operator go', since_ms: 1798052098218 },
          ],
        },
      ],
    });
    const result = await fetchLetibotSeatTodos(deps(), request({ seatId: SEAT }));
    expect(result).toMatchObject({ ok: true, updatedMs: 1798150000000 });
    const needs = result.ok ? result.rows[0].needs : [];
    expect(needs).toEqual([
      { kind: 'child', content: 's-1798018507693923190', ref: 's-1798018507693923190' },
      { kind: 'queue', content: 'm-4211', ref: 'm-4211' },
      { kind: 'job', content: 'gate', ref: 'gate' },
      { kind: 'todo', content: 'write the golden', seat: 'cc@box2' },
      { kind: 'external', content: 'the operator go', since_ms: 1798052098218 },
    ]);
  });

  it('asks for the finished rows only when all is named', async () => {
    head(200, { seat: SEAT, rows: [] });
    await fetchLetibotSeatTodos(deps(), request({ seatId: SEAT, all: '1' }));
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos?all=1`);
  });

  it("passes through head-api's no_board and no_seat refusals", async () => {
    head(404, {
      error: {
        code: 'no_board',
        message: 'the board of `lab9/s-remote` is on `lab9`; this store holds none for it',
      },
    });
    const remote = await fetchLetibotSeatTodos(deps(), request({ seatId: 'lab9/s-remote' }));
    expect(remote).toEqual({
      ok: false,
      status: 404,
      code: 'no_board',
      message: 'the board of `lab9/s-remote` is on `lab9`; this store holds none for it',
    });
    head(404, { error: { code: 'no_seat', message: 'no seat `nobody@box2`' } });
    const missing = await fetchLetibotSeatTodos(deps(), request({ seatId: 'nobody@box2' }));
    expect(missing).toMatchObject({ ok: false, status: 404, code: 'no_seat' });
  });

  it('refuses a seat id with a space or a control byte before asking head-api', async () => {
    const bad = await fetchLetibotSeatTodos(deps(), request({ seatId: 'box2/cc bad' }));
    expect(bad).toMatchObject({ ok: false, status: 400, code: 'seat_invalid' });
    const none = await fetchLetibotSeatTodos(deps(), request({ seatId: '' }));
    expect(none).toMatchObject({ ok: false, status: 400, code: 'seat_required' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('a board row question and its answer', () => {
  const QUESTION_ROW = {
    content: 'deploy',
    status: 'pending',
    by: 'model',
    when: null,
    needs: [
      { kind: 'operator', question: 'which database?', options: ['postgres', 'sqlite'] },
      { kind: 'answered', question: 'which region?', reply: 'the operator wrote: "eu"', ask: null },
    ],
  };

  it("keeps an operator wait's options and an answered wait's reply", async () => {
    head(200, { seat: SEAT, rows: [QUESTION_ROW] });
    const result = await fetchLetibotSeatTodos(deps(), request({ seatId: SEAT }));
    expect(result).toMatchObject({
      ok: true,
      rows: [
        {
          content: 'deploy',
          needs: [
            { kind: 'operator', content: 'which database?', options: ['postgres', 'sqlite'] },
            { kind: 'answered', content: 'which region?', reply: 'the operator wrote: "eu"' },
          ],
        },
      ],
    });
  });

  it('shapes exactly one of choice, text or abstain, as head-api takes them', () => {
    const base = { content: ' deploy ', question: 'which database?' };
    expect(seatAnswerBody({ ...base, choice: 2 })).toEqual({
      ok: true,
      body: { content: 'deploy', question: 'which database?', choice: 2 },
    });
    expect(seatAnswerBody({ ...base, choice: 1, note: 'for now' })).toMatchObject({
      body: { choice: 1, note: 'for now' },
    });
    expect(seatAnswerBody({ ...base, text: ' mysql ' })).toMatchObject({ body: { text: 'mysql' } });
    expect(seatAnswerBody({ ...base, abstain: true })).toMatchObject({ body: { abstain: true } });
    for (const bad of [
      base,
      { ...base, choice: 1, text: 'x' },
      { ...base, choice: 0 },
      { ...base, text: 'x', note: 'y' },
      { ...base, abstain: true, text: 'x' },
      { content: '', question: 'q', text: 'x' },
      { content: 'deploy', question: ' ', text: 'x' },
    ]) {
      expect(seatAnswerBody(bad)).toMatchObject({
        ok: false,
        status: 400,
        code: 'invalid_request',
      });
    }
  });

  it('answers the row by its own route and keeps the reply that stands', async () => {
    head(200, {
      seat: SEAT,
      content: 'deploy',
      question: 'which database?',
      answered: true,
      already: false,
      reply: 'the operator chose "sqlite"',
    });
    const result = await answerLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: 'deploy', question: 'which database?', choice: 2 }),
    );
    expect(result).toEqual({
      ok: true,
      seat: SEAT,
      content: 'deploy',
      question: 'which database?',
      already: false,
      reply: 'the operator chose "sqlite"',
    });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos/answer`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body as string)).toEqual({
      content: 'deploy',
      question: 'which database?',
      choice: 2,
    });
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  it("passes head-api's refusals through with their sentences, and asks nothing for a bad body", async () => {
    for (const [status, code] of [
      [409, 'no_question'],
      [404, 'no_row'],
      [400, 'invalid_answer'],
      [409, 'held_elsewhere'],
    ] as const) {
      head(status, { error: { code, message: `head says ${code}` } });
      const result = await answerLetibotSeatTodo(
        deps(),
        request({ seatId: SEAT, content: 'deploy', question: 'which database?', text: 'x' }),
      );
      expect(result).toEqual({ ok: false, status, code, message: `head says ${code}` });
    }
    head(502, { error: { code: 'no_daemon', message: 'no daemon answers' } });
    const dark = await answerLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: 'deploy', question: 'which database?', text: 'x' }),
    );
    expect(dark).toEqual({
      ok: false,
      status: 502,
      code: 'no_daemon',
      message: 'no daemon answers',
    });

    fetchImpl.mockReset();
    const empty = await answerLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: 'deploy', question: 'which database?' }),
    );
    expect(empty).toMatchObject({ ok: false, status: 400, code: 'invalid_request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("moves the operator's row with PATCH and reads 202 as success", async () => {
    head(202, {
      accepted: true,
      changed: true,
      seat: SEAT,
      content: 'write the doc',
      status: 'completed',
      by: 'operator',
    });
    const result = await moveLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: ' write the doc ', status: 'completed' }),
    );
    expect(result).toEqual({
      ok: true,
      seat: SEAT,
      content: 'write the doc',
      status: 'completed',
      changed: true,
    });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos`);
    expect(calledInit().method).toBe('PATCH');
    expect(JSON.parse(calledInit().body as string)).toEqual({
      content: 'write the doc',
      status: 'completed',
    });
  });

  it("refuses a bad state before asking, and keeps head-api's not_yours", async () => {
    const bad = await moveLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: 'write the doc', status: 'done' }),
    );
    expect(bad).toMatchObject({ ok: false, status: 400, code: 'bad_status' });
    const none = await moveLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: ' ', status: 'pending' }),
    );
    expect(none).toMatchObject({ ok: false, status: 400, code: 'no_content' });
    expect(fetchImpl).not.toHaveBeenCalled();

    head(403, { error: { code: 'not_yours', message: 'that row was written by `model`' } });
    const theirs = await moveLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: 'deploy', status: 'completed' }),
    );
    expect(theirs).toEqual({
      ok: false,
      status: 403,
      code: 'not_yours',
      message: 'that row was written by `model`',
    });
  });
});

describe('GET /v1/seats/{id}/messages', () => {
  it('reads the thread from since, and keeps last_seq', async () => {
    head(200, { messages: [MESSAGE], last_seq: 1 });
    const result = await readLetibotSeatMessages(deps(), request({ seatId: SEAT, since: '0' }));
    expect(result).toEqual({ ok: true, messages: [MESSAGE], lastSeq: 1 });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/messages?since=0`);
  });

  it('refuses a query value that is not a whole number before asking head-api', async () => {
    expect(seatReadQueryRefusal({ since: 'soon' })).toMatchObject({ status: 400 });
    expect(seatReadQueryRefusal({ last: '0' })).toMatchObject({ status: 400 });
    expect(seatReadQueryRefusal({ last: String(MAX_SEAT_PAGE + 1) })).toMatchObject({
      status: 400,
    });
    const result = await readLetibotSeatMessages(deps(), request({ seatId: SEAT, since: 'soon' }));
    expect(result).toMatchObject({ ok: false, status: 400, code: 'bad_request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('POST /v1/seats/{id}/messages', () => {
  it('says one DM as the operator and answers the seq head-api gave it', async () => {
    said(7, 'the gate is green');
    const result = await postLetibotSeatMessage(
      deps(),
      request({ seatId: SEAT, text: 'the gate is green' }),
    );
    expect(result).toEqual({ ok: true, seq: 7 });
    expect(calledUrl(1)).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/messages?since=6`);
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/messages`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body as string)).toEqual({ text: 'the gate is green' });
  });

  it('a seq the thread holds for another line is a failure, not a sent DM', async () => {
    said(7646, 'an earlier line');
    await expect(
      postLetibotSeatMessage(deps(), request({ seatId: SEAT, text: 'mjs files' })),
    ).resolves.toMatchObject({ ok: false, status: 502, code: 'room_unconfirmed' });
  });

  it('refuses an empty line before asking head-api, and keeps no_seat', async () => {
    const empty = await postLetibotSeatMessage(deps(), request({ seatId: SEAT, text: '   ' }));
    expect(empty).toMatchObject({ ok: false, status: 400, code: 'text_required' });
    expect(fetchImpl).not.toHaveBeenCalled();

    head(404, { error: { code: 'no_seat', message: 'no seat `nowhere`' } });
    const missing = await postLetibotSeatMessage(
      deps(),
      request({ seatId: 'nowhere', text: 'hi' }),
    );
    expect(missing).toMatchObject({ ok: false, status: 404, code: 'no_seat' });
  });
});

describe('GET /v1/seats/events', () => {
  it('opens the stream with the user key and the event-stream accept', async () => {
    fetchImpl.mockImplementation(() =>
      Promise.resolve({ status: 200, body: { getReader: () => ({}) } }),
    );
    const opened = await openLetibotSeatEvents(deps(), request());
    expect(opened.ok).toBe(true);
    expect(calledUrl()).toBe(`${HEAD}/seats/events`);
    expect(calledInit().method).toBe('GET');
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(sentHeaders().accept).toBe('text/event-stream');
  });

  it('passes a refusal through before any frame, and reads an abort as 499', async () => {
    head(503, {
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/x.sock' },
    });
    const refused = await openLetibotSeatEvents(deps(), request());
    expect(refused).toMatchObject({ ok: false, status: 503, code: 'room_unreachable' });

    const controller = new AbortController();
    controller.abort();
    fetchImpl.mockImplementation(() => Promise.reject(new Error('aborted')));
    const aborted = await openLetibotSeatEvents(deps(), request({ signal: controller.signal }));
    expect(aborted).toMatchObject({ ok: false, status: 499, code: 'aborted' });
  });
});

describe('seatPathRefusal', () => {
  it('keeps a slash, refuses a space or a control byte', () => {
    expect(seatPathRefusal(SEAT)).toBeNull();
    expect(seatPathRefusal('box2/cc\tbad')).not.toBeNull();
    expect(seatPathRefusal(undefined)).not.toBeNull();
  });
});

describe('POST /v1/seats/{id}/todos', () => {
  it('files a row from a room line and answers the words as filed and the line that links back', async () => {
    head(201, { seat: SEAT, content: 'rerun the gate (from host#12)', line_seq: 13 });
    const result = await fileLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: ' rerun the gate ', room: 'host', seq: 12 }),
    );
    expect(result).toEqual({
      ok: true,
      seat: SEAT,
      content: 'rerun the gate (from host#12)',
      lineSeq: 13,
    });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body as string)).toEqual({
      content: 'rerun the gate',
      room: 'host',
      seq: 12,
    });
  });

  it('files a bare row with no line, and refuses half a link or no words before asking', async () => {
    head(201, { seat: SEAT, content: 'a row', line_seq: null });
    const bare = await fileLetibotSeatTodo(deps(), request({ seatId: SEAT, content: 'a row' }));
    expect(bare).toMatchObject({ ok: true, lineSeq: null });
    expect(JSON.parse(calledInit().body as string)).toEqual({ content: 'a row' });
    fetchImpl.mockReset();
    const half = await fileLetibotSeatTodo(
      deps(),
      request({ seatId: SEAT, content: 'a row', room: 'host' }),
    );
    expect(half).toMatchObject({ ok: false, status: 400, code: 'bad_request' });
    const none = await fileLetibotSeatTodo(deps(), request({ seatId: SEAT, content: '  ' }));
    expect(none).toMatchObject({ ok: false, status: 400, code: 'no_content' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps head-api's already_there and no_daemon refusals by code", async () => {
    head(409, { error: { code: 'already_there', message: 'the board already holds it' } });
    const twice = await fileLetibotSeatTodo(deps(), request({ seatId: SEAT, content: 'x' }));
    expect(twice).toMatchObject({ ok: false, status: 409, code: 'already_there' });
    head(502, { error: { code: 'no_daemon', message: 'no daemon standing' } });
    const dark = await fileLetibotSeatTodo(deps(), request({ seatId: SEAT, content: 'x' }));
    expect(dark).toMatchObject({ ok: false, status: 502, code: 'no_daemon' });
  });
});

describe('seat capability', () => {
  it('keeps what head-api derived, and invents nothing for a seat it derived nothing for', () => {
    expect(
      parseSeatCapability({
        state: 'rate_limited',
        can_act: false,
        says: 'rate-limited, paused until 21:02 UTC (12m left)',
        until_ms: 1766500000000,
        at_wall: false,
        ctx: { resident: 120000, window: 200000 },
      }),
    ).toEqual({
      state: 'rate_limited',
      can_act: false,
      says: 'rate-limited, paused until 21:02 UTC (12m left)',
      until_ms: 1766500000000,
      at_wall: false,
      ctx: { resident: 120000, window: 200000 },
    });
    expect(parseSeatCapability({ state: null, can_act: null })).toEqual({
      state: null,
      can_act: null,
    });
    expect(parseSeatCapability({})).toEqual({});
  });

  it('rides the seats list', async () => {
    head(200, {
      seats: [
        {
          id: SEAT,
          name: 'writer@box1',
          kind: 'session',
          box: 'box1',
          live: true,
          who: 'writer@box1',
          open_rows: [],
          last_activity_ms: 1,
          state: 'provider_error',
          can_act: false,
          error: '529 overloaded',
        },
      ],
    });
    const result = await fetchLetibotSeats(deps(), request());
    expect(result).toMatchObject({
      ok: true,
      seats: [{ state: 'provider_error', can_act: false, error: '529 overloaded' }],
    });
  });
});
