/**
 * The drawer routes: a session's subagents, one child's transcript page, and its board read and
 * written. head-api is mocked so the test sees the URL, headers and body the fork sends; the user
 * key is stored for real in an in-memory Mongo, and the configured server key must never reach the
 * head. A model's board row is head-api's 403 `not_yours`, passed through by code.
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
const USER_TOKEN = 'lc-user-token-0004';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging';
const SESSION = encodeURIComponent(MODEL);

let mongoServer;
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
  rows: [
    { kind: 'user', speaker: 'agent', text: 'read the readme', i: 0, ts: 1797947401000 },
    {
      kind: 'tool',
      call_id: 'call_kid_read',
      block: '```letibot-tool\n{"version":2,"id":"call_kid_read","name":"read"}\n```',
      i: 2,
      ts: 1797947403000,
    },
  ],
  total: 14,
  dropped: 0,
  next_before: 4,
};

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

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

const sentUrl = (call = 0) => fetchMock.mock.calls[call][0];
const sentInit = (call = 0) => fetchMock.mock.calls[call][1];
const sentHeaders = (call = 0) => sentInit(call).headers;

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
        { name: ENDPOINT, apiKey: SERVER_KEY, baseURL: HEAD, models: { default: ['letibot'] } },
      ],
    },
  };
  const { User } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify({ apiKey: USER_TOKEN, baseURL: HEAD }),
    expiresAt: '',
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

const query = `endpoint=${ENDPOINT}&model=${SESSION}`;

describe('GET /api/letibot/children', () => {
  test("lists the session's children with the user key, and forwards head-api's refusals by code", async () => {
    headAnswers(200, CHILDREN);
    const ok = await request(app).get(`/api/letibot/children?${query}`).expect(200);
    expect(ok.body).toEqual({ children: CHILDREN.children });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/children`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(sentHeaders())).not.toContain(SERVER_KEY);

    headAnswers(403, { error: { code: 'not_owner', message: 'only an owner' } });
    const refused = await request(app).get(`/api/letibot/children?${query}`).expect(403);
    expect(refused.body).toEqual({ error: { code: 'not_owner', message: 'only an owner' } });

    headAnswers(502, { error: { code: 'no_daemon', message: 'nothing answers for it' } });
    const gone = await request(app).get(`/api/letibot/children?${query}`).expect(502);
    expect(gone.body.error.code).toBe('no_daemon');
  });

  test('a user with no stored key is refused before head-api is asked', async () => {
    const { Key } = mongoose.models;
    await Key.deleteMany({ userId: USER });
    const res = await request(app).get(`/api/letibot/children?${query}`).expect(400);
    expect(res.body.error.code).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET /api/letibot/children/:child/transcript', () => {
  test('reads one page with limit and before on the query, in transcript order', async () => {
    headAnswers(200, PAGE);
    const res = await request(app)
      .get(`/api/letibot/children/s-head-pagekid/transcript?${query}&limit=50&before=14`)
      .expect(200);
    /* The row is the parser's: a tool row carries an empty `text` beside its block, so every row
     * has the same shape for the drawer; its fence arrives mapped to the `tool_call` part the chat
     * draws with the same native row. */
    expect(res.body).toEqual({
      ...PAGE,
      rows: [
        PAGE.rows[0],
        {
          ...PAGE.rows[1],
          text: '',
          part: {
            type: 'tool_call',
            tool_call: {
              type: 'tool_call',
              id: 'call_kid_read',
              name: 'read_file',
              args: {},
              output: '',
              progress: 1,
              runStepStatus: 'completed',
              rawName: 'read',
              outcome: 'ok',
            },
          },
        },
      ],
    });
    expect(sentUrl()).toBe(
      `${HEAD}/sessions/${SESSION}/children/s-head-pagekid/transcript?limit=50&before=14`,
    );
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test("a child of another session is head-api's 404 no_child, never another transcript", async () => {
    headAnswers(404, {
      error: {
        code: 'no_child',
        message: '`s-head-foreign` is not a child of `…d-kid404@testbox`',
      },
    });
    const res = await request(app)
      .get(`/api/letibot/children/s-head-foreign/transcript?${query}`)
      .expect(404);
    expect(res.body.error.code).toBe('no_child');
  });

  test('a word where a number belongs is dropped from the query, as head-api would be asked without it', async () => {
    headAnswers(200, PAGE);
    await request(app)
      .get(`/api/letibot/children/s-head-pagekid/transcript?${query}&limit=many&before=0`)
      .expect(200);
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/children/s-head-pagekid/transcript`);
  });
});

describe('GET /api/letibot/todos', () => {
  test('reads the board with the user key, every word the daemon used', async () => {
    headAnswers(200, BOARD);
    const res = await request(app).get(`/api/letibot/todos?${query}`).expect(200);
    expect(res.body).toEqual(BOARD);
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/todos`);
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
  });
});

describe('POST /api/letibot/todos and PATCH /api/letibot/todos', () => {
  test("adds a row to the operator's half and answers the 202 the daemon did", async () => {
    headAnswers(202, {
      accepted: true,
      content: 'Pin the card dock',
      status: 'pending',
      by: 'operator',
    });
    const res = await request(app)
      .post('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: 'Pin the card dock' })
      .expect(202);
    expect(res.body).toEqual({
      accepted: true,
      content: 'Pin the card dock',
      status: 'pending',
      by: 'operator',
    });
    expect(sentUrl()).toBe(`${HEAD}/sessions/${SESSION}/todos`);
    expect(sentInit().method).toBe('POST');
    expect(JSON.parse(sentInit().body)).toEqual({ content: 'Pin the card dock' });
    expect(sentHeaders().authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(JSON.stringify(sentHeaders())).not.toContain(SERVER_KEY);
  });

  test('moves the one operator row by its exact words', async () => {
    headAnswers(202, {
      accepted: true,
      content: 'Write the golden',
      status: 'completed',
      by: 'operator',
    });
    const res = await request(app)
      .patch('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: 'Write the golden', status: 'completed' })
      .expect(202);
    expect(res.body.status).toBe('completed');
    expect(sentInit().method).toBe('PATCH');
    expect(JSON.parse(sentInit().body)).toEqual({
      content: 'Write the golden',
      status: 'completed',
    });
  });

  test("a model's row is 403 not_yours, with head-api's own sentence", async () => {
    headAnswers(403, {
      error: {
        code: 'not_yours',
        message: 'that row was written by `model`: only a row `by: "operator"` is moved from here',
      },
    });
    const res = await request(app)
      .patch('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: 'Draft the route', status: 'completed' })
      .expect(403);
    expect(res.body.error.code).toBe('not_yours');
    expect(res.body.error.message).toContain('written by `model`');
  });

  test('the same words twice are 409 already_there, and no words is 400 no_content', async () => {
    headAnswers(409, { error: { code: 'already_there', message: 'held' } });
    const twice = await request(app)
      .post('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: 'Write the golden' })
      .expect(409);
    expect(twice.body.error.code).toBe('already_there');

    const empty = await request(app)
      .post('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: '   ' })
      .expect(400);
    expect(empty.body.error.code).toBe('no_content');
  });

  test('a status outside the five words is 400 bad_status before head-api, and a move needs one', async () => {
    fetchMock.mockClear();
    const bad = await request(app)
      .post('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: 'x', status: 'done' })
      .expect(400);
    expect(bad.body.error.code).toBe('bad_status');
    const none = await request(app)
      .patch('/api/letibot/todos')
      .send({ endpoint: ENDPOINT, model: MODEL, content: 'x' })
      .expect(400);
    expect(none.body.error.code).toBe('bad_status');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
