/**
 * The segment route: a checked request goes to the editor server's /segment, its NDJSON comes
 * back line by line with only the fields the client draws with, an unknown ref asks for the
 * picture again, and a server that is down is a 503 the client falls back on.
 */
const http = require('http');
const express = require('express');
const request = require('supertest');

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = { id, _id: id };
  next();
});

jest.mock('~/server/services/Collab', () => ({
  ...jest.requireActual('~/server/services/Collab'),
  resolveAccess: jest.fn(async (conversationId) => ({
    role: conversationId === 'not-mine' ? null : 'owner',
  })),
}));

const { checkRequest, clientLine } = require('~/server/services/Selection/image/segmenter');
const imageSelection = require('./imageSelection');

const REF = 'seg-0123456789abcdef0123';
let upstream;
let seen;
let answer;

function app() {
  const a = express();
  a.use(express.json({ limit: '3mb' }));
  a.use('/api/image-selection', imageSelection);
  return a;
}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      answer(req, res, JSON.parse(body));
    });
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  process.env.SELECTION_IMAGE_SEGMENT_URL = `http://127.0.0.1:${upstream.address().port}/segment`;
  process.env.SELECTION_IMAGE_SEGMENT_TOKEN = 'test-token';
});

afterAll(async () => {
  delete process.env.SELECTION_IMAGE_SEGMENT_URL;
  delete process.env.SELECTION_IMAGE_SEGMENT_TOKEN;
  await new Promise((resolve) => upstream.close(resolve));
});

beforeEach(() => {
  seen = [];
  answer = (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(`${JSON.stringify({ progress: 'loading the segmenter on GPU 0' })}\n`);
    res.end(
      `${JSON.stringify({
        ok: true,
        ref: REF,
        w: 4,
        h: 2,
        bbox: [1, 0, 2, 2],
        area_pct: 50,
        mask_png: 'iVBORw0KGgo=',
        ms: 812,
        cold: true,
        gpu: 'card name',
        backend: 'comfy0',
        evicted: ['image'],
      })}\n`,
    );
  };
});

const post = (body, conversationId = 'c1') =>
  request(app())
    .post(`/api/image-selection/${conversationId}/segment`)
    .set('x-test-user', 'alex')
    .send(body);

const lines = (text) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe('segment route', () => {
  it('streams progress then the mask, with the editor token and only client fields', async () => {
    const res = await post({ points: [{ x: 3, y: 1 }], image: 'aGVsbG8=' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/x-ndjson/);
    const [progress, result] = lines(res.text);
    expect(progress).toEqual({ progress: 'loading the segmenter on GPU 0' });
    expect(result).toEqual({
      ok: true,
      ref: REF,
      w: 4,
      h: 2,
      bbox: [1, 0, 2, 2],
      area_pct: 50,
      mask_png: 'iVBORw0KGgo=',
      ms: 812,
      cold: true,
    });
    expect(seen[0].auth).toBe('Bearer test-token');
    expect(seen[0].body).toEqual({ points: [{ x: 3, y: 1, positive: true }], image: 'aGVsbG8=' });
  });

  it('passes a ref and negative points through', async () => {
    const res = await post({
      points: [
        { x: 3, y: 1 },
        { x: 0, y: 0, positive: false },
      ],
      ref: REF,
    });
    expect(res.status).toBe(200);
    expect(seen[0].body).toEqual({
      points: [
        { x: 3, y: 1, positive: true },
        { x: 0, y: 0, positive: false },
      ],
      ref: REF,
    });
  });

  it('asks for the picture again when the editor forgot the ref', async () => {
    answer = (req, res) => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unknown ref; send the image' }));
    };
    const res = await post({ points: [{ x: 1, y: 1 }], ref: REF });
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'unknown ref', resend: true });
  });

  it('carries a failure line from the editor', async () => {
    answer = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.end(`${JSON.stringify({ ok: false, error: 'no GPU has room', status: 503 })}\n`);
    };
    const res = await post({ points: [{ x: 1, y: 1 }], ref: REF });
    expect(lines(res.text)).toEqual([{ ok: false, error: 'no GPU has room' }]);
  });

  it('is a 503 when the editor server is down', async () => {
    const saved = process.env.SELECTION_IMAGE_SEGMENT_URL;
    process.env.SELECTION_IMAGE_SEGMENT_URL = 'http://127.0.0.1:1/segment';
    try {
      const res = await post({ points: [{ x: 1, y: 1 }], ref: REF });
      expect(res.status).toBe(503);
      expect(res.body.editor).toBe('unreachable');
    } finally {
      process.env.SELECTION_IMAGE_SEGMENT_URL = saved;
    }
  });

  it('refuses bad requests before calling the editor', async () => {
    for (const body of [
      {},
      { points: [], ref: REF },
      { points: [{ x: 1 }], ref: REF },
      { points: [{ x: 1, y: 1, positive: false }], ref: REF },
      { points: [{ x: 1, y: 1 }], ref: '../x' },
      { points: Array.from({ length: 17 }, () => ({ x: 1, y: 1 })), ref: REF },
    ]) {
      const res = await post(body);
      expect(res.status).toBe(400);
    }
    expect(seen).toHaveLength(0);
  });

  it('is not found in a conversation the person cannot open', async () => {
    const res = await post({ points: [{ x: 1, y: 1 }], ref: REF }, 'not-mine');
    expect(res.status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it('limits taps per person', async () => {
    let last;
    for (let i = 0; i < 91; i++) {
      last = await request(app())
        .post('/api/image-selection/c1/segment')
        .set('x-test-user', 'busy')
        .send({ points: [{ x: 1, y: 1 }], ref: REF });
    }
    expect(last.status).toBe(429);
  });
});

describe('segment helpers', () => {
  it('checks a request', () => {
    expect(
      checkRequest({
        points: [
          { x: 1, y: 2, positive: false },
          { x: 0, y: 0 },
        ],
        ref: REF,
      }),
    ).toEqual({
      points: [
        { x: 1, y: 2, positive: false },
        { x: 0, y: 0, positive: true },
      ],
      ref: REF,
    });
    expect(() => checkRequest({ points: [{ x: 1, y: 2 }], image: 'x'.repeat(2_500_001) })).toThrow(
      'too large',
    );
  });

  it('keeps placement details on the server', () => {
    expect(
      clientLine({ ok: true, ref: REF, gpu: 'x', backend: 'y', evicted: [] }),
    ).not.toHaveProperty('gpu');
    expect(clientLine({ status: 503, error: 'busy' })).toEqual({ ok: false, error: 'busy' });
  });
});
