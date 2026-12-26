/**
 * The media route: one item's bytes, read from head-api with the requesting user's own stored key
 * and streamed through under the item's content type, uncached; a refusal stays head-api's code and
 * sentence. head-api is a fetch mock, so the test sees the exact URL and headers the fork sends and
 * proves the key is in none of what the browser reads. The user key is stored for real in an
 * in-memory Mongo.
 */
const http = require('node:http');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels, logger } = require('@librechat/data-schemas');
createModels(mongoose);

const USER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'media@staging';
const MEDIA_ID = 'm-0123456789abcdef01234567';
/** A PNG's first bytes, as bytes: the route must not read them, only pass them on. */
const PNG = Buffer.from('89504e470d0a1a0a0d000000', 'hex');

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

const mediaUrl = (id = MEDIA_ID) =>
  `/api/letibot/media/${id}?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}`;

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];

/** A stream that hands over the chunks it was given, then ends. */
function byteStream(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

/**
 * head-api as the media route meets it: 200 with the bytes and their type, or a refusal whose
 * body is head-api's own JSON.
 */
function headMedia({
  status = 200,
  type = 'image/png',
  chunks = [new Uint8Array(PNG)],
  refusal = null,
} = {}) {
  const body =
    status === 200
      ? byteStream(chunks)
      : byteStream([new TextEncoder().encode(JSON.stringify(refusal))]);
  const headers =
    status === 200
      ? { 'content-type': type, 'content-length': String(chunks.reduce((n, c) => n + c.length, 0)) }
      : { 'content-type': 'application/json' };
  fetchMock.mockImplementation(() => Promise.resolve(new Response(body, { status, headers })));
}

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
}

/** Every word the logger is handed while the block runs, so a test can prove a value never was. */
async function loggedWhile(run) {
  const lines = [];
  const names = ['debug', 'info', 'warn', 'error', 'verbose', 'silly', 'http', 'fatal', 'trace'];
  const spies = names
    .filter((method) => typeof logger[method] === 'function')
    .map((method) =>
      jest.spyOn(logger, method).mockImplementation((...args) => {
        lines.push(args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' '));
      }),
    );
  try {
    await run();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
  return lines.join('\n');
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
  await mongoose.models.User.create({
    _id: USER,
    name: 'Alex',
    username: 'alex_q',
    email: 'alex@example.com',
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

describe('GET /api/letibot/media/:id', () => {
  test('streams the bytes with the requesting user key, their type, and no caching', async () => {
    await storeKey();
    const second = new Uint8Array([1, 2, 3, 4, 5]);
    headMedia({ chunks: [new Uint8Array(PNG), second] });
    const res = await request(app)
      .get(mediaUrl())
      .expect(200)
      .expect('Content-Type', /image\/png/);
    expect(Buffer.from(res.body)).toEqual(Buffer.concat([PNG, Buffer.from(second)]));
    expect(res.headers['content-length']).toBe(String(PNG.length + second.length));
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toBe('inline');
    expect(calledUrl()).toBe(`${HEAD}/sessions/${encodeURIComponent(MODEL)}/media/${MEDIA_ID}`);
    expect(calledInit().method).toBe('GET');
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('the key reaches the browser nowhere: not in the answer, its headers, or the log', async () => {
    await storeKey();
    headMedia();
    let res;
    const log = await loggedWhile(async () => {
      res = await request(app).get(mediaUrl()).expect(200);
    });
    const seen = [JSON.stringify(res.headers), res.text, log].join('\n');
    expect(seen).not.toContain(USER_TOKEN);
    expect(seen).not.toContain(SERVER_KEY);
    expect(calledUrl()).not.toContain(USER_TOKEN);
    expect(calledUrl()).not.toContain(SERVER_KEY);
  });

  test.each([
    [403, 'outside_workspace', "that file is outside the session's workspace"],
    [404, 'no_media', 'the session holds no such media'],
    [413, 'too_large', 'the file is 67108865 bytes; the cap is 67108864'],
  ])(
    'relays a %s as head-api code and sentence, in JSON and with nothing streamed',
    async (status, code, message) => {
      await storeKey();
      headMedia({ status, refusal: { error: { code, message } } });
      const res = await request(app).get(mediaUrl()).expect(status).expect('Content-Type', /json/);
      expect(res.body).toEqual({ error: { code, message } });
      expect(res.headers['cache-control']).toBe('no-store');
    },
  );

  test('a refusal with a bare message still names a code by its status', async () => {
    await storeKey();
    headMedia({ status: 401, refusal: { error: 'no token' } });
    const res = await request(app).get(mediaUrl()).expect(401);
    expect(res.body).toEqual({ error: { code: 'unauthorized', message: 'no token' } });
  });

  test('a type the browser should not trust is answered as octet-stream', async () => {
    await storeKey();
    headMedia({ type: 'text/html; boundary=<script>' });
    const res = await request(app).get(mediaUrl()).expect(200);
    expect(res.headers['content-type']).toContain('application/octet-stream');
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(mediaUrl()).expect(400);
    expect(res.body).toEqual({ error: { code: 'no_user_key', message: 'no_user_key' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app)
      .get(`/api/letibot/media/${MEDIA_ID}?endpoint=openai&model=${MODEL}`)
      .expect(400);
    expect(res.body.error.code).toBe('bad_request');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each(['shot.png', 'm-123', '../etc/passwd', 'm-0123456789abcdef0123456/..'])(
    'an id that is not m- and hex is refused before any request: %s',
    async (id) => {
      await storeKey();
      const res = await request(app)
        .get(
          `/api/letibot/media/${encodeURIComponent(id)}?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}`,
        )
        .expect(400);
      expect(res.body).toEqual({
        error: { code: 'bad_media_id', message: 'media id is required' },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test('a head that cannot be reached is a 502 with its own code', async () => {
    await storeKey();
    fetchMock.mockImplementation(() => Promise.reject(new Error('connect refused')));
    let res;
    const log = await loggedWhile(async () => {
      res = await request(app).get(mediaUrl()).expect(502);
    });
    expect(res.body).toEqual({
      error: { code: 'head_unreachable', message: 'letibot head-api is unreachable' },
    });
    expect(log).not.toContain(USER_TOKEN);
  });

  test('a browser that leaves mid-stream ends the read head-api is serving', async () => {
    await storeKey();
    let finish;
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(PNG));
              finish = () => {
                try {
                  controller.close();
                } catch {
                  // Already cancelled by the disconnect: nothing left to end.
                }
              };
            },
          }),
          { status: 200, headers: { 'content-type': 'image/png' } },
        ),
      ),
    );
    const server = app.listen(0);
    try {
      const port = server.address().port;
      await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: mediaUrl() }, (res) => {
          res.once('data', () => {
            res.destroy();
            resolve();
          });
        });
        req.on('error', reject);
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(calledInit().signal.aborted).toBe(true);
    } finally {
      finish?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
