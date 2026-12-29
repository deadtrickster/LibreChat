/**
 * The rooms routes: the owner's room list, one room's lines, one line said as the operator and the
 * live stream. head-api is mocked so the test sees the exact URL, headers and body the fork sends,
 * and what it relays back: the room's own code and sentence for every refusal the room made, the
 * user's own stored key in the header alone, and — for the stream — whole frames with no key in
 * them. The user key is stored for real in an in-memory Mongo.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

const USER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';

let mockUser;
let mockAppConfig;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = mockAppConfig;
  next();
});

const letibot = require('./letibot');
const { updateUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

/** A post head-api answers with `seq`, then the read-back that finds the operator's `text`. */
function headSays(seq, text) {
  fetchMock
    .mockImplementationOnce(() =>
      Promise.resolve({ status: 201, json: () => Promise.resolve({ seq }) }),
    )
    .mockImplementationOnce(() =>
      Promise.resolve({
        status: 200,
        json: () =>
          Promise.resolve({
            messages: [{ ...LINE, seq, author: 'operator', kind: 'operator', text }],
            last_seq: seq,
          }),
      }),
    );
}

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

/** head-api's stream: these bytes, in these chunks, then the end. */
function headStream(...chunks) {
  const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
  let next = 0;
  fetchMock.mockImplementation(() =>
    Promise.resolve({
      status: 200,
      body: {
        getReader: () => ({
          read: () =>
            Promise.resolve(
              next < encoded.length
                ? { done: false, value: encoded[next++] }
                : { done: true, value: undefined },
            ),
        }),
      },
    }),
  );
}

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];

const LINE = {
  seq: 1,
  ts: 1766412345,
  author: 's-writer',
  kind: 'session',
  to: null,
  thread: null,
  text: 'a seat says hello',
};

/** The room's own refusal for a line over its cap, as head-api answers it. */
const TOO_LONG = {
  code: 'chat_too_long',
  message:
    'a message is at most 4000 bytes and this is 4001 - say it shorter, or file the long part as a row and send its id',
};

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
}

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  fetchMock.mockReset();
  global.fetch = fetchMock;
  mockUser = {
    id: USER,
    username: 'alex_q',
    name: 'Alex',
    email: 'alex@example.com',
    role: 'USER',
  };
  mockAppConfig = {
    endpoints: {
      custom: [
        {
          name: ENDPOINT,
          apiKey: SERVER_KEY,
          baseURL: HEAD,
          models: { default: ['letibot'] },
        },
      ],
    },
  };
  const { User } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
});

afterEach(() => {
  global.fetch = realFetch;
});

const roomsUrl = () => `/api/letibot/rooms?endpoint=${ENDPOINT}`;
const readUrl = (room = 'host', query = '') =>
  `/api/letibot/rooms/${room}/messages?endpoint=${ENDPOINT}${query}`;
const postUrl = (room = 'host') => `/api/letibot/rooms/${room}/messages`;

describe('GET /api/letibot/rooms', () => {
  test('lists the rooms with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, { rooms: [{ room: 'host', members: 1, last_seq: 1, unread: 0 }] });
    const res = await request(app).get(roomsUrl()).expect(200);
    expect(res.body).toEqual({ rooms: [{ room: 'host', members: 1, last_seq: 1, unread: 0 }] });
    expect(calledUrl()).toBe(`${HEAD}/rooms`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
    expect(JSON.stringify(res.body)).not.toContain(USER_TOKEN);
  });

  test("a key without the owner marker meets head-api's 403, which is what hides the area", async () => {
    await storeKey();
    headAnswers(403, {
      error: {
        code: 'not_owner',
        message: 'this token is not marked owner: only an owner line may read the box rooms',
      },
    });
    const res = await request(app).get(roomsUrl()).expect(403);
    expect(res.body).toEqual({
      error: {
        code: 'not_owner',
        message: 'this token is not marked owner: only an owner line may read the box rooms',
      },
    });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(roomsUrl()).expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/rooms with read marks and names', () => {
  test('passes the read marks on and keeps the names a newer head sends', async () => {
    await storeKey();
    const row = {
      room: 'project/a156c9c34c8e',
      members: 2,
      last_seq: 40,
      unread: 500,
      kind: 'project',
      project: 'a156c9c34c8e',
      label: 'letibot',
      last_ts: 1766412345,
      unread_since_read: 3,
    };
    headAnswers(200, { rooms: [row] });
    const marks = encodeURIComponent('host:12,project%2Fa156c9c34c8e:37');
    const res = await request(app).get(`${roomsUrl()}&read=${marks}`).expect(200);
    expect(res.body).toEqual({ rooms: [row] });
    expect(calledUrl()).toBe(`${HEAD}/rooms?read=${marks}`);
  });

  test('drops marks that are not marks instead of sending them', async () => {
    await storeKey();
    headAnswers(200, { rooms: [] });
    await request(app)
      .get(`${roomsUrl()}&read=${encodeURIComponent('host:1 OR 1')}`)
      .expect(200);
    expect(calledUrl()).toBe(`${HEAD}/rooms`);
  });
});

describe('GET /api/letibot/rooms/who', () => {
  test('lists the live seats with the handle a dm is addressed to', async () => {
    await storeKey();
    const seat = {
      name: 'letibot@box1',
      id: 'box1/cc-1',
      seat_id: 'box1/cc-1',
      kind: 'external',
      connected: true,
      project: 'a156c9c34c8e',
      label: '',
      doing: 'coordinating',
      box: 'box1',
    };
    headAnswers(200, { you: 'operator', seats: [seat, { kind: 'session' }] });
    const res = await request(app).get(`/api/letibot/rooms/who?endpoint=${ENDPOINT}`).expect(200);
    expect(res.body).toEqual({ you: 'operator', seats: [seat] });
    expect(calledUrl()).toBe(`${HEAD}/rooms/who`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('an older head without the route is a 404 the client reads as no people list', async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'unknown_chat_room', message: 'no route' } });
    const res = await request(app).get(`/api/letibot/rooms/who?endpoint=${ENDPOINT}`).expect(404);
    expect(res.body.error.code).toBe('unknown_chat_room');
  });
});

describe('GET /api/letibot/rooms/{room}/messages', () => {
  test('reads the lines oldest first, with the window it was given', async () => {
    await storeKey();
    headAnswers(200, { messages: [LINE], last_seq: 1 });
    const res = await request(app).get(readUrl('host', '&last=50')).expect(200);
    expect(res.body).toEqual({ messages: [LINE], last_seq: 1 });
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/messages?last=50`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(res.body)).not.toContain(USER_TOKEN);
  });

  test('a project room id with a slash of its own reaches head-api percent-encoded', async () => {
    await storeKey();
    headAnswers(200, { messages: [], last_seq: 0 });
    await request(app).get(readUrl('project%2Fa156c9c34c8e')).expect(200);
    expect(calledUrl()).toBe(`${HEAD}/rooms/project%2Fa156c9c34c8e/messages`);
  });

  test('passes since and thread through, so a tail read and a thread read are the room’s own', async () => {
    await storeKey();
    headAnswers(200, { messages: [], last_seq: 9 });
    await request(app).get(readUrl('host', '&since=8&thread=4')).expect(200);
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/messages?since=8&thread=4`);
  });

  test('passes before through, so a dm pages back under the cap instead of widening', async () => {
    await storeKey();
    headAnswers(200, { messages: [], last_seq: 10831 });
    await request(app).get(readUrl('dm', '&last=200&before=10781')).expect(200);
    expect(calledUrl()).toBe(`${HEAD}/rooms/dm/messages?last=200&before=10781`);
  });

  test('refuses a window value that is not a number and asks head-api nothing', async () => {
    await storeKey();
    const res = await request(app).get(readUrl('host', '&last=many')).expect(400);
    expect(res.body.error.code).toBe('bad_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("the room's own 404 keeps the room's own sentence", async () => {
    await storeKey();
    headAnswers(404, {
      error: {
        code: 'unknown_chat_room',
        message: '`nowhere` is not a room you can see - list the rooms for the ones you can',
      },
    });
    const res = await request(app).get(readUrl('nowhere')).expect(404);
    expect(res.body).toEqual({
      error: {
        code: 'unknown_chat_room',
        message: '`nowhere` is not a room you can see - list the rooms for the ones you can',
      },
    });
  });

  test('no coordinator is 503 room_unreachable, never an empty list', async () => {
    await storeKey();
    headAnswers(503, {
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/room.sock' },
    });
    const res = await request(app).get(roomsUrl()).expect(503);
    expect(res.body).toEqual({
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/room.sock' },
    });
  });
});

describe('POST /api/letibot/rooms/{room}/messages', () => {
  test('says the line as the operator and answers 201 with the seq the room gave it', async () => {
    await storeKey();
    headSays(2, 'a seat says hello');
    const res = await request(app)
      .post(postUrl())
      .send({ endpoint: ENDPOINT, text: 'a seat says hello' })
      .expect(201);
    expect(res.body).toEqual({ seq: 2 });
    expect(calledUrl()).toBe(`${HEAD}/rooms/host/messages`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body)).toEqual({ text: 'a seat says hello' });
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('carries the seat, thread and kind the body names', async () => {
    await storeKey();
    headSays(3, 'look');
    await request(app)
      .post(postUrl('project%2Fa156c9c34c8e'))
      .send({ endpoint: ENDPOINT, text: 'look', to: 'alex@box1', thread: 12, kind: 'fyi' })
      .expect(201);
    expect(calledUrl()).toBe(`${HEAD}/rooms/project%2Fa156c9c34c8e/messages`);
    expect(JSON.parse(calledInit().body)).toEqual({
      text: 'look',
      to: 'alex@box1',
      thread: 12,
      kind: 'fyi',
    });
  });

  test("a line over the room's cap is the room's refusal, its own code and sentence", async () => {
    await storeKey();
    headAnswers(400, { error: TOO_LONG });
    const res = await request(app)
      .post(postUrl())
      .send({ endpoint: ENDPOINT, text: 'x'.repeat(4001) })
      .expect(400);
    expect(res.body).toEqual({ error: TOO_LONG });
  });

  test('a seq the room holds for another line is a 502 the client shows, not a 201', async () => {
    await storeKey();
    headSays(7646, 'an earlier line');
    const res = await request(app)
      .post(postUrl('dm'))
      .send({ endpoint: ENDPOINT, text: 'mjs files are not colored', to: 'alex@box1' })
      .expect(502);
    expect(res.body.error.code).toBe('room_unconfirmed');
  });

  test('refuses an empty line before head-api is asked', async () => {
    await storeKey();
    const res = await request(app).post(postUrl()).send({ endpoint: ENDPOINT }).expect(400);
    expect(res.body.error.code).toBe('text_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const BLOB = 'a'.repeat(64);
const PICTURE = { id: BLOB, mime: 'image/png', name: 'shot.png', bytes: 4, w: 2, h: 2 };

describe('room pictures', () => {
  test('a line names its pictures, and a read keeps them on the line', async () => {
    await storeKey();
    headSays(4, `![shot.png](blob:${BLOB})`);
    await request(app)
      .post(postUrl('dm'))
      .send({
        endpoint: ENDPOINT,
        text: '',
        to: 'alex@box1',
        attachments: [{ id: BLOB, name: 'shot.png' }],
      })
      .expect(201);
    expect(JSON.parse(calledInit().body)).toEqual({
      text: '',
      to: 'alex@box1',
      attachments: [{ id: BLOB, name: 'shot.png' }],
    });
    headAnswers(200, {
      messages: [{ ...LINE, attachments: [PICTURE, { id: 'nope' }] }],
      last_seq: 1,
    });
    const res = await request(app).get(readUrl()).expect(200);
    expect(res.body.messages[0].attachments).toEqual([PICTURE]);
  });

  test('refuses an attachment that is not a blob id, and five of them, before head-api is asked', async () => {
    await storeKey();
    for (const attachments of [['../etc'], [BLOB, BLOB, BLOB, BLOB, BLOB], 'x']) {
      const res = await request(app)
        .post(postUrl())
        .send({ endpoint: ENDPOINT, text: 'x', attachments })
        .expect(400);
      expect(res.body.error.code).toBe('invalid_attachments');
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('an upload sends the raw bytes and the name, and answers the attachment', async () => {
    await storeKey();
    headAnswers(201, PICTURE);
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const res = await request(app)
      .post(`/api/letibot/rooms/blobs?endpoint=${ENDPOINT}`)
      .attach('file', bytes, { filename: 'shot one.png', contentType: 'image/png' })
      .expect(201);
    expect(res.body).toEqual(PICTURE);
    expect(calledUrl()).toBe(`${HEAD}/rooms/blobs`);
    expect(calledInit().method).toBe('POST');
    expect(Buffer.from(calledInit().body)).toEqual(bytes);
    expect(calledInit().headers['x-filename']).toBe(encodeURIComponent('shot one.png'));
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('an empty upload is refused before head-api is asked', async () => {
    await storeKey();
    const res = await request(app)
      .post(`/api/letibot/rooms/blobs?endpoint=${ENDPOINT}`)
      .field('note', 'no file')
      .expect(400);
    expect(res.body.error.code).toBe('empty_body');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('the bytes stream through under their type, cached as immutable; a bad id asks nothing', async () => {
    await storeKey();
    const bytes = new Uint8Array([1, 2, 3]);
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(bytes, {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': '3' },
        }),
      ),
    );
    const res = await request(app)
      .get(`/api/letibot/rooms/blobs/${BLOB}?endpoint=${ENDPOINT}`)
      .buffer(true)
      .parse((r, done) => {
        const parts = [];
        r.on('data', (c) => parts.push(c));
        r.on('end', () => done(null, Buffer.concat(parts)));
      })
      .expect(200);
    expect(calledUrl()).toBe(`${HEAD}/rooms/blobs/${BLOB}`);
    expect(res.headers['content-length']).toBe('3');
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toContain('immutable');
    expect([...res.body]).toEqual([1, 2, 3]);

    fetchMock.mockReset();
    const bad = await request(app)
      .get(`/api/letibot/rooms/blobs/nope?endpoint=${ENDPOINT}`)
      .expect(400);
    expect(bad.body.error.code).toBe('bad_blob_id');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/rooms/events', () => {
  test('streams the room frames whole, with the user key in the header alone', async () => {
    await storeKey();
    headStream(
      'event: message\ndata: {"seq":1,"text":"he',
      'llo"}\n\n: keepalive\n\nevent: message\ndata: {"seq":2}\n\n',
    );
    const res = await request(app)
      .get(`/api/letibot/rooms/events?endpoint=${ENDPOINT}`)
      .expect(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(calledUrl()).toBe(`${HEAD}/rooms/events`);
    expect(calledInit().headers.accept).toBe('text/event-stream');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    // The torn frame arrives as one event: a keepalive never lands inside a half-written one.
    expect(res.text).toBe(
      ': ready\n\nevent: message\ndata: {"seq":1,"text":"hello"}\n\n: keepalive\n\nevent: message\ndata: {"seq":2}\n\n',
    );
    expect(res.text).not.toContain(USER_TOKEN);
    expect(res.text).not.toContain(SERVER_KEY);
  });

  test("a refusal before the first frame is head-api's own, and no stream is opened", async () => {
    await storeKey();
    headAnswers(403, {
      error: { code: 'not_owner', message: 'only the owner may follow the rooms' },
    });
    const res = await request(app)
      .get(`/api/letibot/rooms/events?endpoint=${ENDPOINT}`)
      .expect(403);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toEqual({
      error: { code: 'not_owner', message: 'only the owner may follow the rooms' },
    });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app)
      .get(`/api/letibot/rooms/events?endpoint=${ENDPOINT}`)
      .expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/banners', () => {
  const bannersUrl = () => `/api/letibot/banners?endpoint=${ENDPOINT}`;
  const ANNOUNCE = {
    room: 'host',
    seq: 7,
    by: 'operator',
    ms: 1766412345000,
    author: 'deploy@box',
    ts: 1766412300,
    text: 'chat restarts at noon, back by 12:20',
  };

  test('reads the pinned announcements with the user key', async () => {
    await storeKey();
    headAnswers(200, { announcements: [ANNOUNCE] });
    const res = await request(app).get(bannersUrl()).expect(200);
    expect(res.body).toEqual({ head: 'ok', key: 'ok', announcements: [ANNOUNCE] });
    expect(calledUrl()).toBe(`${HEAD}/rooms/announcements`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test("head-api's 401 is a rejected key, answered 200 so the banner can say so", async () => {
    await storeKey();
    headAnswers(401, { error: { message: "the bearer token is not this server's" } });
    const res = await request(app).get(bannersUrl()).expect(200);
    expect(res.body).toEqual({ head: 'ok', key: 'rejected', announcements: [] });
  });

  test('no stored key is no warning, and head-api is not asked', async () => {
    const res = await request(app).get(bannersUrl()).expect(200);
    expect(res.body).toEqual({ head: 'ok', key: 'no_key', announcements: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a head that does not answer is unreachable', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
    const res = await request(app).get(bannersUrl()).expect(200);
    expect(res.body).toEqual({ head: 'unreachable', key: 'ok', announcements: [] });
  });
});

describe("head-api's 401 on a panel read", () => {
  test('is a 502, so the browser does not refresh its own session for the head key', async () => {
    await storeKey();
    headAnswers(401, { error: { message: "the bearer token is not this server's" } });
    const res = await request(app).get(roomsUrl()).expect(502);
    expect(res.body.error.code).toBe('unauthorized');
  });

  test('a request with no LibreChat user keeps its 401', async () => {
    mockUser = undefined;
    const res = await request(app).get('/api/letibot/rooms/events?endpoint=letibot');
    expect(res.status).toBe(401);
  });
});
