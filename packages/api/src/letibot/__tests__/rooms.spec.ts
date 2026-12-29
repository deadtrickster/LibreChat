/**
 * The rooms half: the operator's room list, one room's lines, one line said as the operator and the
 * live stream — with the exact URL, headers and body the fork sends to head-api, and which refusal
 * keeps head-api's own code and sentence. The head-api token never appears in anything the caller
 * gets back: the only place it goes is the `authorization` header of the request to the head.
 */
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps } from '../head';
import {
  MAX_ROOM_PAGE,
  fetchLetibotRooms,
  openLetibotRoomEvents,
  postLetibotRoomMessage,
  readLetibotRoomMessages,
  fetchLetibotRoomWho,
  readMarksQuery,
  readQueryRefusal,
  roomPathRefusal,
  splitSseFrames,
  fetchLetibotRoomBlob,
  roomAttachments,
  uploadLetibotRoomBlob,
  emojiRefusal,
  fetchLetibotRoomPins,
  pinLetibotRoomLine,
  reactLetibotRoomLine,
  searchLetibotRoom,
} from '../rooms';

const USER = 'user-0001';
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';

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

/** The three requests share their head and user; each call adds the fields it is about. */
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

/** A post head-api answers with `seq`, then the read-back that confirms it: the room holds `line`. */
function said(seq: number, text: string, line: Record<string, unknown> = {}) {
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
              { seq, ts: 1, author: 'operator', kind: 'operator', to: null, thread: null, text, ...line },
            ],
            last_seq: seq,
          }),
      }),
    );
}

const calledUrl = (call = 0) => fetchImpl.mock.calls[call][0] as string;
const calledInit = (call = 0) => fetchImpl.mock.calls[call][1] as RequestInit;
const sentHeaders = (call = 0) => calledInit(call).headers as Record<string, string>;

/** The room's own refusal, exactly as the golden records it. */
const TOO_LONG = {
  error: {
    code: 'chat_too_long',
    message:
      'a message is at most 4000 bytes and this is 4001 - say it shorter, or file the long part as a row and send its id',
  },
};

beforeEach(() => {
  fetchImpl.mockReset();
  getUserKeyValues.mockReset();
  getUserKeyValues.mockResolvedValue({ apiKey: USER_TOKEN });
});

describe('GET /v1/rooms', () => {
  it('lists the rooms with the requesting user key, never the configured one', async () => {
    head(200, { rooms: [{ room: 'host', members: 1, last_seq: 1, unread: 0 }] });
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toEqual({
      ok: true,
      rooms: [{ room: 'host', members: 1, last_seq: 1, unread: 0 }],
    });
    expect(calledUrl()).toBe(`${HEAD}/rooms`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(result)).not.toContain(USER_TOKEN);
    expect(JSON.stringify(result)).not.toContain(SERVER_KEY);
  });

  it('drops a row that names no room and keeps its neighbours', async () => {
    head(200, {
      rooms: [{ room: 'host', members: 3, last_seq: 412, unread: 2 }, { members: 1 }, null],
    });
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toEqual({
      ok: true,
      rooms: [{ room: 'host', members: 3, last_seq: 412, unread: 2 }],
    });
  });

  it('answers an empty list only when the head did: a refusal is never a quiet box', async () => {
    head(200, { rooms: [] });
    await expect(fetchLetibotRooms(deps(), request())).resolves.toEqual({ ok: true, rooms: [] });
  });

  it("refuses a key that is not the owner's with head-api's own code and sentence", async () => {
    head(403, {
      error: {
        code: 'not_owner',
        message: 'this token is not marked owner: only an owner line may read the box rooms',
      },
    });
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toEqual({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'this token is not marked owner: only an owner line may read the box rooms',
    });
  });

  it('passes no coordinator at the socket through as 503, naming the socket', async () => {
    head(503, {
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/room.sock' },
    });
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toEqual({
      ok: false,
      status: 503,
      code: 'room_unreachable',
      message: 'no room coordinator at /run/room.sock',
    });
  });

  it('turns a head failure into a 502 of ours, keeping its sentence', async () => {
    head(500, { error: { code: 'boom', message: 'the coordinator is gone' } });
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toMatchObject({ ok: false, status: 502, code: 'boom' });
  });

  it('refuses a user with no stored key and asks head-api nothing', async () => {
    getUserKeyValues.mockRejectedValue(new Error('no key'));
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toMatchObject({ ok: false, status: 400, code: 'no_user_key' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('says unreachable when the head never answers', async () => {
    fetchImpl.mockRejectedValue(new Error('ECONNREFUSED'));
    const result = await fetchLetibotRooms(deps(), request());
    expect(result).toMatchObject({ ok: false, status: 502, code: 'head_unreachable' });
  });
});

describe('GET /v1/rooms/{room}/messages', () => {
  const LINE = {
    seq: 1,
    ts: 1766412345,
    author: 's-writer',
    kind: 'session',
    to: null,
    thread: null,
    text: 'a seat says hello',
  };

  it('reads the host room with the seven keys a chat draws a row from', async () => {
    head(200, { messages: [LINE], last_seq: 1 });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host', last: 50 }));
    expect(result).toEqual({ ok: true, messages: [LINE], lastSeq: 1 });
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/messages?last=50`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(result)).not.toContain(USER_TOKEN);
  });

  it('percent-encodes a project room id, which holds a slash of its own', async () => {
    head(200, { messages: [], last_seq: 0 });
    await readLetibotRoomMessages(deps(), request({ room: 'project/a156c9c34c8e' }));
    expect(calledUrl()).toBe(`${HEAD}/rooms/project%2Fa156c9c34c8e/messages`);
  });

  it('passes since, last and thread through as the query they are', async () => {
    head(200, { messages: [], last_seq: 9 });
    await readLetibotRoomMessages(
      deps(),
      request({ room: 'host', since: '410', last: '20', thread: '380' }),
    );
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/messages?since=410&last=20&thread=380`);
  });

  it('passes `before` through, so a dm pages back instead of widening past the cap', async () => {
    head(200, { messages: [], last_seq: 10831 });
    await readLetibotRoomMessages(deps(), request({ room: 'dm', last: '200', before: '10781' }));
    expect(calledUrl()).toBe(`${HEAD}/rooms/dm/messages?last=200&before=10781`);
  });

  it('refuses a `before` that is not a whole number before head-api is asked', async () => {
    const result = await readLetibotRoomMessages(deps(), request({ room: 'dm', before: 'soon' }));
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it('reads a reply row with its thread root and the seat it was addressed to', async () => {
    head(200, {
      messages: [
        { ...LINE, seq: 9, thread: null },
        { ...LINE, seq: 10, thread: 9, to: 'alex@box1', kind: 'operator' },
      ],
      last_seq: 10,
    });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host', thread: 9 }));
    expect(result).toMatchObject({ ok: true, lastSeq: 10 });
    if (result.ok) {
      expect(result.messages[1]).toMatchObject({ seq: 10, thread: 9, to: 'alex@box1' });
      expect(result.messages[0]).toMatchObject({ thread: null, to: null });
    }
  });

  it('keeps what a line asks and the refs it names, and adds neither to a plain line', async () => {
    head(200, {
      messages: [
        LINE,
        {
          ...LINE,
          seq: 2,
          say: 'fyi',
          refs: [{ kind: 'evidence', id: '24f7b60c0' }, { kind: 3 }, 'todo'],
        },
      ],
      last_seq: 2,
    });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host' }));
    expect(result.ok && result.messages[0]).toEqual(LINE);
    expect(result.ok && result.messages[1]).toEqual({
      ...LINE,
      seq: 2,
      say: 'fyi',
      refs: [{ kind: 'evidence', id: '24f7b60c0' }],
    });
  });

  it('falls back to the newest row when the answer names no last_seq', async () => {
    head(200, {
      messages: [
        { ...LINE, seq: 7 },
        { ...LINE, seq: 12 },
      ],
    });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host' }));
    expect(result).toMatchObject({ ok: true, lastSeq: 12 });
  });

  it('drops a row with no seq rather than drawing a line nobody can order', async () => {
    head(200, { messages: [{ ts: 1, text: 'no seq' }, LINE], last_seq: 1 });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host' }));
    expect(result).toMatchObject({ ok: true, messages: [LINE] });
  });

  it('refuses a query value that is not a number and asks head-api nothing', async () => {
    await expect(
      readLetibotRoomMessages(deps(), request({ room: 'host', since: 'x' })),
    ).resolves.toMatchObject({ ok: false, status: 400, code: 'bad_request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a window wider than the page cap', async () => {
    const result = await readLetibotRoomMessages(
      deps(),
      request({ room: 'host', last: MAX_ROOM_PAGE + 1 }),
    );
    expect(result).toMatchObject({ ok: false, status: 400, code: 'bad_request' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses a room id that is not one before the path is built', async () => {
    await expect(
      readLetibotRoomMessages(deps(), request({ room: 'two words' })),
    ).resolves.toMatchObject({ ok: false, status: 400, code: 'room_invalid' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("passes the room's own 404 through, with its sentence", async () => {
    head(404, {
      error: {
        code: 'unknown_chat_room',
        message: '`nowhere` is not a room you can see - list the rooms for the ones you can',
      },
    });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'nowhere' }));
    expect(result).toEqual({
      ok: false,
      status: 404,
      code: 'unknown_chat_room',
      message: '`nowhere` is not a room you can see - list the rooms for the ones you can',
    });
  });

  it('a room of another box stays a 404 with the room’s own code', async () => {
    head(404, { error: { code: 'not_your_room', message: 'that room belongs to another box' } });
    await expect(
      readLetibotRoomMessages(deps(), request({ room: 'project/deadbeef' })),
    ).resolves.toEqual({
      ok: false,
      status: 404,
      code: 'not_your_room',
      message: 'that room belongs to another box',
    });
  });
});

describe('GET /v1/rooms/who', () => {
  const SEAT = {
    name: 'helper@box1',
    id: 'box1/cc-1',
    seat_id: 'box1/cc-1',
    kind: 'external',
    connected: true,
    project: '',
    label: '',
    doing: '',
    box: 'box1',
  };

  it('keeps a seat state and whether it can act, and adds neither when the head sent none', async () => {
    head(200, {
      you: 'operator',
      seats: [SEAT, { ...SEAT, name: 'cook@box2', state: 'rate_limited', can_act: false }],
    });
    const result = await fetchLetibotRoomWho(deps(), request());
    expect(result.ok && result.seats).toEqual([
      SEAT,
      { ...SEAT, name: 'cook@box2', state: 'rate_limited', can_act: false },
    ]);
  });
});

describe('POST /v1/rooms/{room}/messages', () => {
  it('says the line as the operator and answers the seq the room gave it', async () => {
    said(2, 'the gate is green');
    const result = await postLetibotRoomMessage(
      deps(),
      request({ room: 'host', text: 'the gate is green' }),
    );
    expect(result).toEqual({ ok: true, seq: 2 });
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/messages`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(String(calledInit().body))).toEqual({ text: 'the gate is green' });
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(sentHeaders()['content-type']).toBe('application/json');
  });

  it('sends the seat, thread and kind a post names, and only those', async () => {
    said(3, 'look');
    await postLetibotRoomMessage(
      deps(),
      request({ room: 'host', text: 'look', to: 'alex@box1', thread: 12, kind: 'fyi' }),
    );
    expect(JSON.parse(String(calledInit().body))).toEqual({
      text: 'look',
      to: 'alex@box1',
      thread: 12,
      kind: 'fyi',
    });
  });

  it("a line over the room's cap comes back as the room's own refusal and sentence", async () => {
    head(400, TOO_LONG);
    const result = await postLetibotRoomMessage(deps(), request({ room: 'host', text: 'x' }));
    expect(result).toEqual({ ok: false, status: 400, ...TOO_LONG.error });
  });

  it('a word kind does not name is refused by the room, before anything is said', async () => {
    head(400, {
      error: { code: 'invalid_kind', message: '`shout` is not a kind: post, fyi, ask' },
    });
    const result = await postLetibotRoomMessage(
      deps(),
      request({ room: 'host', text: 'x', kind: 'shout' }),
    );
    expect(result).toMatchObject({ ok: false, status: 400, code: 'invalid_kind' });
  });

  it('refuses an empty line and asks head-api nothing', async () => {
    await expect(
      postLetibotRoomMessage(deps(), request({ room: 'host', text: '' })),
    ).resolves.toMatchObject({ ok: false, status: 400, code: 'text_required' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads the line back from the dm room when the post names a seat', async () => {
    said(3, 'look');
    await expect(
      postLetibotRoomMessage(deps(), request({ room: 'dm', text: 'look', to: 'alex@box1' })),
    ).resolves.toEqual({ ok: true, seq: 3 });
    expect(calledUrl(1)).toBe(`${HEAD}/rooms/dm/messages?since=2`);
    expect(calledInit(1).method).toBe('GET');
  });

  it('a seq the room answers for another line is a failure, not a sent line', async () => {
    // A request id replayed after a head-api restart: the room answers an older line's seq.
    said(7646, 'an earlier line');
    await expect(
      postLetibotRoomMessage(deps(), request({ room: 'dm', text: 'mjs files', to: 'alex@box1' })),
    ).resolves.toMatchObject({ ok: false, status: 502, code: 'room_unconfirmed' });
  });

  it('a seq the room cannot be read back for is not a confirmed line', async () => {
    fetchImpl
      .mockImplementationOnce(() =>
        Promise.resolve({ status: 201, json: () => Promise.resolve({ seq: 4 }) }),
      )
      .mockImplementationOnce(() =>
        Promise.resolve({ status: 200, json: () => Promise.resolve({ messages: [], last_seq: 3 }) }),
      );
    await expect(
      postLetibotRoomMessage(deps(), request({ room: 'host', text: 'x' })),
    ).resolves.toMatchObject({ ok: false, status: 502, code: 'room_unconfirmed' });
  });

  it('a 201 that names no seq is not an accepted line', async () => {
    head(201, {});
    await expect(
      postLetibotRoomMessage(deps(), request({ room: 'host', text: 'x' })),
    ).resolves.toMatchObject({ ok: false, status: 502, code: 'head_error' });
  });
});

describe('room pictures', () => {
  const ID = 'e'.repeat(64);
  const PICTURE = { id: ID, mime: 'image/png', name: 'shot.png', bytes: 3, w: 2, h: 1 };

  it('uploads the raw bytes with the name and the user key, and answers the attachment', async () => {
    head(201, PICTURE);
    const bytes = Buffer.from([1, 2, 3]);
    const result = await uploadLetibotRoomBlob(
      deps(),
      request({ bytes, filename: 'shot one.png' }),
    );
    expect(result).toEqual({ ok: true, attachment: PICTURE });
    expect(calledUrl()).toBe(`${HEAD}/rooms/blobs`);
    expect(Buffer.from(calledInit().body as Uint8Array)).toEqual(bytes);
    expect(sentHeaders()['x-filename']).toBe('shot%20one.png');
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  it("passes head-api's refusal of a file through and refuses an empty or oversized one itself", async () => {
    head(415, { error: { code: 'bad_mime', message: 'a room line carries pictures' } });
    const refused = await uploadLetibotRoomBlob(deps(), request({ bytes: Buffer.from('words') }));
    expect(refused).toMatchObject({ ok: false, status: 415, code: 'bad_mime' });
    fetchImpl.mockReset();
    const empty = await uploadLetibotRoomBlob(deps(), request({ bytes: Buffer.alloc(0) }));
    expect(empty).toMatchObject({ ok: false, code: 'empty_body' });
    const big = await uploadLetibotRoomBlob(
      deps(),
      request({ bytes: Buffer.alloc(8 * 1024 * 1024 + 1) }),
    );
    expect(big).toMatchObject({ ok: false, status: 413, code: 'blob_too_large' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a line names at most four blob ids, each a sha256', () => {
    expect(roomAttachments(undefined)).toEqual({ ok: true, list: [] });
    expect(roomAttachments([ID, { id: ID, name: 'a.png' }])).toEqual({
      ok: true,
      list: [{ id: ID }, { id: ID, name: 'a.png' }],
    });
    expect(roomAttachments(['../x'])).toMatchObject({ ok: false, code: 'invalid_attachments' });
    expect(roomAttachments([ID, ID, ID, ID, ID])).toMatchObject({ ok: false });
  });

  it('a picture alone is a line, and a read keeps only well-formed pictures', async () => {
    said(9, `![picture](blob:${ID})`);
    const posted = await postLetibotRoomMessage(
      deps(),
      request({ room: 'host', text: '', attachments: [ID] }),
    );
    expect(posted).toEqual({ ok: true, seq: 9 });
    expect(JSON.parse(calledInit().body as string)).toEqual({
      text: '',
      attachments: [{ id: ID }],
    });
    head(200, {
      messages: [
        {
          seq: 1,
          ts: 1,
          author: 'a',
          kind: 'session',
          text: 'x',
          attachments: [PICTURE, { id: 'no' }],
        },
      ],
      last_seq: 1,
    });
    const read = await readLetibotRoomMessages(deps(), request({ room: 'host' }));
    expect(read.ok && read.messages[0].attachments).toEqual([PICTURE]);
  });

  it('reads one picture by id and asks nothing for an id that is not one', async () => {
    fetchImpl.mockResolvedValue(
      new Response(new Uint8Array([1]), { status: 200, headers: { 'content-type': 'image/png' } }),
    );
    const got = await fetchLetibotRoomBlob(deps(), request({ id: ID }));
    expect(got).toMatchObject({ ok: true, contentType: 'image/png' });
    expect(calledUrl()).toBe(`${HEAD}/rooms/blobs/${ID}`);
    fetchImpl.mockReset();
    const bad = await fetchLetibotRoomBlob(deps(), request({ id: 'x/../y' }));
    expect(bad).toMatchObject({ ok: false, code: 'bad_blob_id' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('GET /v1/rooms/events', () => {
  const stream = { status: 200, body: { getReader: () => ({}) } };

  it('opens the stream with the user key in the header alone', async () => {
    fetchImpl.mockResolvedValue(stream);
    const result = await openLetibotRoomEvents(deps(), request());
    expect(result).toEqual({ ok: true, response: stream });
    expect(calledUrl()).toBe(`${HEAD}/rooms/events`);
    expect(sentHeaders().accept).toBe('text/event-stream');
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(Object.keys(result))).not.toContain(USER_TOKEN);
  });

  it('carries the caller signal so the browser leaving ends the upstream read', async () => {
    fetchImpl.mockResolvedValue(stream);
    const signal = new AbortController().signal;
    await openLetibotRoomEvents(deps(), request({ signal }));
    expect(calledInit().signal).toBe(signal);
  });

  it("a refusal before the first frame keeps the room's status, code and sentence", async () => {
    head(403, { error: { code: 'not_owner', message: 'only the owner may follow the rooms' } });
    const result = await openLetibotRoomEvents(deps(), request());
    expect(result).toEqual({
      ok: false,
      status: 403,
      code: 'not_owner',
      message: 'only the owner may follow the rooms',
    });
  });

  it('says unreachable when the head never answers, and names nothing of the key', async () => {
    fetchImpl.mockRejectedValue(new Error(`connect to ${USER_TOKEN} failed`));
    const result = await openLetibotRoomEvents(deps(), request());
    expect(result).toMatchObject({ ok: false, status: 502, code: 'head_unreachable' });
    expect(JSON.stringify(result)).not.toContain(USER_TOKEN);
  });

  it('reports the abandoned stream without a body to relay', async () => {
    const controller = new AbortController();
    fetchImpl.mockImplementation(() => {
      controller.abort();
      return Promise.reject(new Error('aborted'));
    });
    await expect(
      openLetibotRoomEvents(deps(), request({ signal: controller.signal })),
    ).resolves.toMatchObject({ ok: false, code: 'aborted' });
  });
});

describe('the room id and the read window', () => {
  it('names the room refusals of its own', () => {
    expect(roomPathRefusal('host')).toBeNull();
    expect(roomPathRefusal('project/a156c9c34c8e')).toBeNull();
    expect(roomPathRefusal('dm')).toBeNull();
    expect(roomPathRefusal('')).toMatchObject({ code: 'room_required' });
    expect(roomPathRefusal(undefined)).toMatchObject({ code: 'room_required' });
    expect(roomPathRefusal('two words')).toMatchObject({ code: 'room_invalid' });
    expect(roomPathRefusal(`host\ninjected`)).toMatchObject({ code: 'room_invalid' });
    expect(roomPathRefusal('x'.repeat(201))).toMatchObject({ code: 'room_invalid' });
  });

  it('names which window value is not a number', () => {
    expect(readQueryRefusal({})).toBeNull();
    expect(readQueryRefusal({ since: 0, last: 50, thread: 12 })).toBeNull();
    expect(readQueryRefusal({ since: '', last: undefined })).toBeNull();
    expect(readQueryRefusal({ since: '-1' })).toMatchObject({
      status: 400,
      message: 'since must be a whole number',
    });
    expect(readQueryRefusal({ thread: 'root' })).toMatchObject({
      status: 400,
      message: 'thread must be a whole number',
    });
    expect(readQueryRefusal({ last: 0 })).toMatchObject({ status: 400 });
    expect(readQueryRefusal({ last: MAX_ROOM_PAGE })).toBeNull();
  });
});

describe('the live stream frames', () => {
  it('forwards a frame only once its blank line has arrived', () => {
    const first = 'event: message\ndata: {"seq":1}';
    const { frames, rest } = splitSseFrames(`${first}\n\n`);
    expect(frames).toEqual([first]);
    expect(rest).toBe('');
  });

  it('keeps the half a chunk ended in for the next one', () => {
    const whole = 'event: message\ndata: {"seq":2,"text":"hello"}\n\n';
    const half = whole.slice(0, 24);
    const torn = splitSseFrames(half);
    expect(torn.frames).toEqual([]);
    expect(torn.rest).toBe(half);
    const joined = splitSseFrames(`${torn.rest}${whole.slice(24)}`);
    expect(joined.frames).toEqual(['event: message\ndata: {"seq":2,"text":"hello"}']);
    expect(joined.rest).toBe('');
  });

  it('reads a keepalive comment as a frame of its own', () => {
    const { frames } = splitSseFrames(': ping\n\nevent: message\ndata: {"seq":3}\n\n');
    expect(frames).toEqual([': ping', 'event: message\ndata: {"seq":3}']);
  });

  it('accepts the carriage-return endings and drops an empty frame', () => {
    const { frames, rest } = splitSseFrames('data: {"seq":4}\r\n\r\n\r\n\r\ndata: {"seq":5');
    expect(frames).toEqual(['data: {"seq":4}']);
    expect(rest).toBe('data: {"seq":5');
  });
});

describe('readMarksQuery', () => {
  test('keeps room:seq pairs with percent-encoded ids', () => {
    expect(readMarksQuery('host:12,project%2Fa156c9c34c8e:37')).toBe(
      'host:12,project%2Fa156c9c34c8e:37',
    );
  });

  test('drops anything that is not a list of marks', () => {
    expect(readMarksQuery(undefined)).toBeNull();
    expect(readMarksQuery('')).toBeNull();
    expect(readMarksQuery(['host:1'])).toBeNull();
    expect(readMarksQuery('host:1&last=9')).toBeNull();
    expect(readMarksQuery('x'.repeat(16_001))).toBeNull();
  });
});

describe('refs, reactions and pins on a line', () => {
  it('keeps the refs, the reactions and the pin a line carries', async () => {
    head(200, {
      messages: [
        {
          seq: 4,
          ts: 1,
          author: 'operator',
          kind: 'operator',
          to: null,
          thread: 3,
          text: "filed on writer@box1's board: rerun",
          refs: [{ kind: 'todo', id: 'box1/cc-1#rerun (from host#3)' }, { kind: 'x' }],
          reactions: [
            { emoji: '\u{1F44D}', count: 2, by: ['operator', 'writer@box1'], mine: true },
            { emoji: '\u2753', count: 0, by: [], mine: false },
          ],
          pinned: { by: 'operator', ms: 99 },
        },
      ],
      last_seq: 4,
    });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host' }));
    expect(result).toEqual({
      ok: true,
      lastSeq: 4,
      messages: [
        {
          seq: 4,
          ts: 1,
          author: 'operator',
          kind: 'operator',
          to: null,
          thread: 3,
          text: "filed on writer@box1's board: rerun",
          refs: [{ kind: 'todo', id: 'box1/cc-1#rerun (from host#3)' }],
          reactions: [
            { emoji: '\u{1F44D}', count: 2, by: ['operator', 'writer@box1'], mine: true },
          ],
          pinned: { by: 'operator', ms: 99 },
        },
      ],
    });
  });

  it('leaves the keys out of a plain line', async () => {
    head(200, {
      messages: [
        { seq: 1, ts: 1, author: 'a', kind: 'session', to: null, thread: null, text: 'x' },
      ],
    });
    const result = await readLetibotRoomMessages(deps(), request({ room: 'host' }));
    expect(result.ok && Object.keys(result.messages[0]).sort()).toEqual(
      ['author', 'kind', 'seq', 'text', 'thread', 'to', 'ts'].sort(),
    );
  });
});

describe('pins', () => {
  it('lists the pins of a project room, percent-encoded', async () => {
    head(200, {
      pins: [{ seq: 9, by: 'operator', ms: 5, author: 'writer@box1', ts: 3, text: 'decided' }],
    });
    const result = await fetchLetibotRoomPins(deps(), request({ room: 'project/abc' }));
    expect(result).toEqual({
      ok: true,
      pins: [{ seq: 9, by: 'operator', ms: 5, author: 'writer@box1', ts: 3, text: 'decided' }],
    });
    expect(calledUrl()).toBe(`${HEAD}/rooms/project%2Fabc/pins`);
  });

  it('pins by default and unpins on false', async () => {
    head(200, { room: 'host', seq: 9, pinned: true });
    expect(await pinLetibotRoomLine(deps(), request({ room: 'host', seq: 9 }))).toEqual({
      ok: true,
      room: 'host',
      seq: 9,
      pinned: true,
    });
    expect(JSON.parse(calledInit().body as string)).toEqual({ seq: 9, on: true });
    head(200, { room: 'host', seq: 9, pinned: false });
    await pinLetibotRoomLine(deps(), request({ room: 'host', seq: 9, on: false }));
    expect(JSON.parse(calledInit(1).body as string)).toEqual({ seq: 9, on: false });
  });

  it('refuses a seq that is not a line, and keeps no_message', async () => {
    const bad = await pinLetibotRoomLine(deps(), request({ room: 'host', seq: 'x' }));
    expect(bad).toMatchObject({ ok: false, status: 400 });
    expect(fetchImpl).not.toHaveBeenCalled();
    head(404, { error: { code: 'no_message', message: 'no line 99 in host' } });
    const gone = await pinLetibotRoomLine(deps(), request({ room: 'host', seq: 99 }));
    expect(gone).toMatchObject({ ok: false, status: 404, code: 'no_message' });
  });
});

describe('reactions', () => {
  it("adds a reaction and answers the line's reactions", async () => {
    head(200, {
      room: 'host',
      seq: 2,
      reactions: [{ emoji: '\u2705', count: 1, by: ['operator'], mine: true }],
    });
    const result = await reactLetibotRoomLine(
      deps(),
      request({ room: 'host', seq: 2, emoji: '\u2705' }),
    );
    expect(result).toEqual({
      ok: true,
      room: 'host',
      seq: 2,
      reactions: [{ emoji: '\u2705', count: 1, by: ['operator'], mine: true }],
    });
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/reactions`);
    expect(JSON.parse(calledInit().body as string)).toEqual({ seq: 2, emoji: '\u2705', on: true });
  });

  it('refuses what is not an emoji before asking head-api', () => {
    expect(emojiRefusal('')).toMatchObject({ code: 'bad_emoji' });
    expect(emojiRefusal('a b')).toMatchObject({ code: 'bad_emoji' });
    expect(emojiRefusal('x'.repeat(17))).toMatchObject({ code: 'bad_emoji' });
    expect(emojiRefusal('\u2764\uFE0F')).toBeNull();
  });
});

describe('search', () => {
  it('asks the log with q and last, newest first as head-api answers', async () => {
    head(200, {
      messages: [
        { seq: 30, ts: 1, author: 'a', kind: 'session', to: null, thread: null, text: 'gate' },
      ],
      last_seq: 40,
    });
    const result = await searchLetibotRoom(
      deps(),
      request({ room: 'host', q: ' gate ', last: '20' }),
    );
    expect(result).toMatchObject({ ok: true, lastSeq: 40, messages: [{ seq: 30 }] });
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/search?q=gate&last=20`);
  });

  it('refuses an empty search before asking head-api', async () => {
    const empty = await searchLetibotRoom(deps(), request({ room: 'host', q: '  ' }));
    expect(empty).toMatchObject({ ok: false, status: 400, code: 'invalid_query' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('who with capability', () => {
  it('keeps the state head-api derived on each seat', async () => {
    head(200, {
      you: 'operator',
      seats: [
        {
          name: 'writer@box1',
          id: 's-1',
          seat_id: 'box1/s-1',
          kind: 'session',
          connected: true,
          project: '',
          label: '',
          doing: '',
          box: 'box1',
          state: 'idle',
          can_act: true,
          says: 'idle 3m',
          at_wall: true,
          ctx: { resident: 190, window: 200 },
        },
        {
          name: 'cc@x',
          id: 'cc@x',
          seat_id: 'box1/cc-1',
          kind: 'external',
          connected: true,
          project: '',
          label: '',
          doing: '',
          box: 'box1',
          state: null,
          can_act: null,
        },
      ],
    });
    const result = await fetchLetibotRoomWho(deps(), request());
    expect(result).toMatchObject({
      ok: true,
      seats: [
        {
          state: 'idle',
          can_act: true,
          says: 'idle 3m',
          at_wall: true,
          ctx: { resident: 190, window: 200 },
        },
        { state: null, can_act: null },
      ],
    });
  });
});
