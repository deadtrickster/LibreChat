/**
 * The seats routes: the coordinator's roster across boxes, one seat's board and the operator's DM
 * thread with it, and the live stream. head-api is mocked so the test sees the exact URL, headers
 * and body the fork sends, and what it relays back: head-api's own code and sentence for every
 * refusal, the user's own stored key in the header alone, and — for the stream — whole frames with
 * no key in them. The user key is stored for real in an in-memory Mongo.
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
const SEAT = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';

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
  content: 'review the routes',
  status: 'in_progress',
  by: 'model',
  when: null,
  needs: [{ kind: 'row', content: 'write the golden' }],
};
const LINE = {
  seq: 1,
  ts: 1766412345,
  author: 'operator',
  kind: 'operator',
  to: 'cc@box2',
  thread: null,
  text: 'the gate is green',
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
    role: 'ADMIN',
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

const seatsUrl = () => `/api/letibot/seats?endpoint=${ENDPOINT}`;
const todosUrl = (id = SEAT, query = '') =>
  `/api/letibot/seats/${encodeURIComponent(id)}/todos?endpoint=${ENDPOINT}${query}`;
const readUrl = (id = SEAT, query = '') =>
  `/api/letibot/seats/${encodeURIComponent(id)}/messages?endpoint=${ENDPOINT}${query}`;
const postUrl = (id = SEAT) => `/api/letibot/seats/${encodeURIComponent(id)}/messages`;

describe('GET /api/letibot/seats', () => {
  test('lists the seats with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, { seats: [SEAT_ROW] });
    const res = await request(app).get(seatsUrl()).expect(200);
    expect(res.body).toEqual({ seats: [SEAT_ROW] });
    expect(calledUrl()).toBe(`${HEAD}/seats`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
    expect(JSON.stringify(res.body)).not.toContain(USER_TOKEN);
  });

  test('asks for subagents only when all is named', async () => {
    await storeKey();
    headAnswers(200, { seats: [] });
    await request(app).get(`${seatsUrl()}&all=1`).expect(200);
    expect(calledUrl()).toBe(`${HEAD}/seats?all=1`);
  });

  test("a key without the owner marker meets head-api's 403, which is what hides the area", async () => {
    await storeKey();
    headAnswers(403, {
      error: {
        code: 'not_owner',
        message: 'this token is not marked owner: only an owner line may read the seats',
      },
    });
    const res = await request(app).get(seatsUrl()).expect(403);
    expect(res.body).toEqual({
      error: {
        code: 'not_owner',
        message: 'this token is not marked owner: only an owner line may read the seats',
      },
    });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(seatsUrl()).expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('no coordinator is 503 room_unreachable, never an empty roster', async () => {
    await storeKey();
    headAnswers(503, {
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/room.sock' },
    });
    const res = await request(app).get(seatsUrl()).expect(503);
    expect(res.body).toEqual({
      error: { code: 'room_unreachable', message: 'no room coordinator at /run/room.sock' },
    });
  });
});

describe('GET /api/letibot/seats/{id}/todos', () => {
  test("reads the seat's board, its waits and author, and names the seat percent-encoded", async () => {
    await storeKey();
    headAnswers(200, { seat: SEAT, rows: [TODO] });
    const res = await request(app).get(todosUrl()).expect(200);
    expect(res.body).toEqual({ seat: SEAT, rows: [TODO], updated_ms: null });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('passes ?all=1 through so finished rows are the store’s answer', async () => {
    await storeKey();
    headAnswers(200, { seat: SEAT, rows: [] });
    await request(app).get(todosUrl(SEAT, '&all=1')).expect(200);
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/todos?all=1`);
  });

  test("passes head-api's no_board and no_seat refusals through untouched", async () => {
    await storeKey();
    headAnswers(404, {
      error: { code: 'no_board', message: 'the board of `lab9/s-remote` is on `lab9`' },
    });
    const remote = await request(app).get(todosUrl('lab9/s-remote')).expect(404);
    expect(remote.body).toEqual({
      error: { code: 'no_board', message: 'the board of `lab9/s-remote` is on `lab9`' },
    });
    headAnswers(404, { error: { code: 'no_seat', message: 'no seat `nobody@box2`' } });
    const missing = await request(app).get(todosUrl('nobody@box2')).expect(404);
    expect(missing.body.error.code).toBe('no_seat');
  });
});

describe('GET /api/letibot/seats/{id}/messages', () => {
  test('reads the thread with the window it was given, oldest first', async () => {
    await storeKey();
    headAnswers(200, { messages: [LINE], last_seq: 1 });
    const res = await request(app).get(readUrl(SEAT, '&since=0')).expect(200);
    expect(res.body).toEqual({ messages: [LINE], last_seq: 1 });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/messages?since=0`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(res.body)).not.toContain(USER_TOKEN);
  });

  test('refuses a window value that is not a number and asks head-api nothing', async () => {
    await storeKey();
    const res = await request(app).get(readUrl(SEAT, '&since=soon')).expect(400);
    expect(res.body.error.code).toBe('bad_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/letibot/seats/{id}/messages', () => {
  test('says one DM as the operator and answers 201 with the seq head-api gave it', async () => {
    await storeKey();
    fetchMock
      .mockImplementationOnce(() =>
        Promise.resolve({ status: 201, json: () => Promise.resolve({ seq: 2 }) }),
      )
      .mockImplementationOnce(() =>
        Promise.resolve({
          status: 200,
          json: () => Promise.resolve({ messages: [{ ...LINE, seq: 2 }], last_seq: 2 }),
        }),
      );
    const res = await request(app)
      .post(postUrl())
      .send({ endpoint: ENDPOINT, text: 'the gate is green' })
      .expect(201);
    expect(res.body).toEqual({ seq: 2 });
    expect(calledUrl()).toBe(`${HEAD}/seats/${encodeURIComponent(SEAT)}/messages`);
    expect(calledInit().method).toBe('POST');
    expect(JSON.parse(calledInit().body)).toEqual({ text: 'the gate is green' });
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('refuses an empty line before head-api is asked', async () => {
    await storeKey();
    const res = await request(app).post(postUrl()).send({ endpoint: ENDPOINT }).expect(400);
    expect(res.body.error.code).toBe('text_required');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("keeps head-api's no_seat refusal", async () => {
    await storeKey();
    headAnswers(404, { error: { code: 'no_seat', message: 'no seat `nowhere`' } });
    const res = await request(app)
      .post(postUrl('nowhere'))
      .send({ endpoint: ENDPOINT, text: 'hi' })
      .expect(404);
    expect(res.body).toEqual({ error: { code: 'no_seat', message: 'no seat `nowhere`' } });
  });
});

describe('POST /api/letibot/seats/{id}/todos/answer', () => {
  const answerUrl = `/api/letibot/seats/${encodeURIComponent(SEAT)}/todos/answer`;

  test("answers a row's question with the user key and relays head-api's reply", async () => {
    await storeKey();
    headAnswers(200, {
      seat: SEAT,
      content: 'deploy',
      question: 'which database?',
      answered: true,
      already: false,
      reply: 'the operator chose "sqlite"',
    });
    const res = await request(app)
      .post(answerUrl)
      .send({ endpoint: ENDPOINT, content: 'deploy', question: 'which database?', choice: 2 })
      .expect(200);
    expect(res.body).toEqual({
      seat: SEAT,
      content: 'deploy',
      question: 'which database?',
      answered: true,
      already: false,
      reply: 'the operator chose "sqlite"',
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      `${HEAD}/seats/${encodeURIComponent(SEAT)}/todos/answer`,
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      content: 'deploy',
      question: 'which database?',
      choice: 2,
    });
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test("keeps head-api's no_question refusal and refuses an empty answer itself", async () => {
    await storeKey();
    headAnswers(409, {
      error: { code: 'no_question', message: '`deploy` is not waiting on that question any more' },
    });
    const stale = await request(app)
      .post(answerUrl)
      .send({ endpoint: ENDPOINT, content: 'deploy', question: 'which database?', text: 'x' })
      .expect(409);
    expect(stale.body.error).toEqual({
      code: 'no_question',
      message: '`deploy` is not waiting on that question any more',
    });
    fetchMock.mockReset();
    const empty = await request(app)
      .post(answerUrl)
      .send({ endpoint: ENDPOINT, content: 'deploy', question: 'which database?' })
      .expect(400);
    expect(empty.body.error.code).toBe('invalid_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/letibot/seats/{id}/todos', () => {
  const moveUrl = `/api/letibot/seats/${encodeURIComponent(SEAT)}/todos`;

  test("moves the operator's row and answers 202", async () => {
    await storeKey();
    headAnswers(202, {
      accepted: true,
      changed: true,
      seat: SEAT,
      content: 'write the doc',
      status: 'completed',
      by: 'operator',
    });
    const res = await request(app)
      .patch(moveUrl)
      .send({ endpoint: ENDPOINT, content: 'write the doc', status: 'completed' })
      .expect(202);
    expect(res.body).toEqual({
      accepted: true,
      changed: true,
      seat: SEAT,
      content: 'write the doc',
      status: 'completed',
    });
    expect(fetchMock.mock.calls[0][1].method).toBe('PATCH');
  });

  test("keeps head-api's not_yours", async () => {
    await storeKey();
    headAnswers(403, { error: { code: 'not_yours', message: 'that row was written by `model`' } });
    const res = await request(app)
      .patch(moveUrl)
      .send({ endpoint: ENDPOINT, content: 'deploy', status: 'completed' })
      .expect(403);
    expect(res.body.error.code).toBe('not_yours');
  });
});

describe('GET /api/letibot/seats/events', () => {
  test('streams the seat frames whole, a DM and a board, with the user key in the header alone', async () => {
    await storeKey();
    headStream(
      'event: message\ndata: {"seq":1,"room":"dm","text":"a line from the chat"}\n\n',
      'event: board\ndata: {"seat":"box2/cc-1","rows":[{"content":"second row"}]}\n\n: keepalive\n\n',
    );
    const res = await request(app)
      .get(`/api/letibot/seats/events?endpoint=${ENDPOINT}`)
      .expect(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(calledUrl()).toBe(`${HEAD}/seats/events`);
    expect(calledInit().headers.accept).toBe('text/event-stream');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(res.text).toBe(
      ': ready\n\n' +
        'event: message\ndata: {"seq":1,"room":"dm","text":"a line from the chat"}\n\n' +
        'event: board\ndata: {"seat":"box2/cc-1","rows":[{"content":"second row"}]}\n\n: keepalive\n\n',
    );
    expect(res.text).not.toContain(USER_TOKEN);
    expect(res.text).not.toContain(SERVER_KEY);
  });

  test("a refusal before the first frame is head-api's own, and no stream is opened", async () => {
    await storeKey();
    headAnswers(403, {
      error: { code: 'not_owner', message: 'only the owner may follow the seats' },
    });
    const res = await request(app)
      .get(`/api/letibot/seats/events?endpoint=${ENDPOINT}`)
      .expect(403);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toEqual({
      error: { code: 'not_owner', message: 'only the owner may follow the seats' },
    });
  });
});
