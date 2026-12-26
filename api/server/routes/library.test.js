/**
 * The library proxy: the token stays on the server, cite ids and job ids are checked before they
 * travel, a page gains its image URL, a verdict outside the four is refused, shares keep a per-user
 * client id, and an unconfigured server answers 503.
 */
const express = require('express');
const request = require('supertest');

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = { id, _id: id, role: req.headers['x-test-role'] ?? 'ADMIN' };
  next();
});

/** The mockYaml as the config middleware would hand it over; each test may set its own. */
let mockYaml = {};
jest.mock('~/server/middleware/config/app', () => (req, res, next) => {
  req.config = { config: mockYaml };
  next();
});

const library = require('./library');

const calls = [];
function answer(status, body, raw) {
  library.fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    return {
      ok: status === 200,
      status,
      json: async () => body,
      arrayBuffer: async () => raw ?? new ArrayBuffer(0),
    };
  };
}

const app = express();
app.use(express.json({ limit: '3mb' }));
app.use('/api/library', library);
const as = (r) => r.set('x-test-user', 'alex');

beforeEach(() => {
  calls.length = 0;
  mockYaml = {};
  process.env.LIBRARY_URL = 'http://library.test/';
  process.env.LIBRARY_TOKEN = 'secret-token';
});

test('needs a signed-in user', async () => {
  await request(app).post('/api/library/page').send({ cite: 'b.1.pabc' }).expect(401);
});

test('unconfigured is 503 and status says so', async () => {
  delete process.env.LIBRARY_TOKEN;
  await as(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(503);
  const s = await as(request(app).get('/api/library/status')).expect(200);
  expect(s.body).toEqual({ enabled: false, share: false });
});

test('a token file stands in for the variable, and a missing one leaves the library off', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  delete process.env.LIBRARY_TOKEN;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-token-'));
  process.env.LIBRARY_TOKEN_FILE = path.join(dir, 'token');
  try {
    let s = await as(request(app).get('/api/library/status')).expect(200);
    expect(s.body).toEqual({ enabled: false, share: false });
    fs.writeFileSync(process.env.LIBRARY_TOKEN_FILE, 'file-token\n');
    answer(200, { verdict: 'SUPPORTED', excerpts: [] });
    await as(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(200);
    expect(calls[0].init.headers.Authorization).toBe('Bearer file-token');
  } finally {
    delete process.env.LIBRARY_TOKEN_FILE;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('page: bearer goes upstream, image url added, token never in the answer', async () => {
  answer(200, { kind: 'pdf', book_id: 'ba53', page: 115, image: true, text: 't', highlights: [] });
  const r = await as(request(app).post('/api/library/page'))
    .send({ cite: 'ba53.-.pc38e8f7144e9', q: 'own' })
    .expect(200);
  expect(calls[0].url).toBe('http://library.test/lib/page');
  expect(calls[0].init.headers.Authorization).toBe('Bearer secret-token');
  expect(calls[0].body).toEqual({ cite: 'ba53.-.pc38e8f7144e9', q: 'own' });
  expect(r.body.image_url).toMatch(/^\/api\/library\/pageimg\?book=ba53&page=115&sig=[\w-]{32}$/);
  expect(JSON.stringify(r.body)).not.toContain('secret-token');
});

test('page: a malformed cite never leaves the server', async () => {
  for (const cite of ['', 'a.b', '../x.1.p1', 'a.1.p1 OR 1', 'a:1:p1']) {
    await as(request(app).post('/api/library/page')).send({ cite }).expect(400);
  }
  expect(calls).toHaveLength(0);
});

test('page: upstream 404 stays 404, upstream 500 is 502', async () => {
  answer(404, { error: 'no such cite' });
  await as(request(app).post('/api/library/page')).send({ cite: 'b.1.pabc' }).expect(404);
  answer(500, { error: 'boom' });
  await as(request(app).post('/api/library/page')).send({ cite: 'b.1.pabc' }).expect(502);
});

test('pageimg relays the png', async () => {
  answer(200, null, Buffer.from('PNGDATA'));
  const r = await as(request(app).get('/api/library/pageimg?book=ba53&page=3')).expect(200);
  expect(r.headers['content-type']).toBe('image/png');
  expect(calls[0].url).toBe('http://library.test/lib/pageimg?book=ba53&page=3&dpi=110');
  await as(request(app).get('/api/library/pageimg?book=../etc&page=3')).expect(400);
});

test('factcheck passes a known verdict and refuses another', async () => {
  answer(200, { verdict: 'PARTIAL', reason: 'r', evidence: [], passages: [] });
  const r = await as(request(app).post('/api/library/factcheck'))
    .send({ claim: ' The Moon is far ', bases: ['bio', 3] })
    .expect(200);
  expect(r.body.verdict).toBe('PARTIAL');
  expect(calls[0].body).toEqual({ claim: 'The Moon is far', bases: ['bio'] });
  answer(200, { verdict: 'TRUE' });
  await as(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(502);
  await as(request(app).post('/api/library/factcheck')).send({}).expect(400);
});

test('ingest: url and text, per-user client id, other schemes refused', async () => {
  answer(200, { job: 'j0123456789abcde', status: 'queued' });
  await as(request(app).post('/api/library/ingest'))
    .send({ url: 'https://example.org/a', client_id: 'q1' })
    .expect(200);
  expect(calls[0].body).toEqual({ url: 'https://example.org/a', client_id: 'alex:q1' });
  await as(request(app).post('/api/library/ingest'))
    .send({ url: 'file:///etc/passwd' })
    .expect(400);
  await as(request(app).post('/api/library/ingest')).send({}).expect(400);
  await as(request(app).post('/api/library/ingest')).send({ text: 'note' }).expect(200);
  expect(calls[1].body).toEqual({ text: 'note' });
});

test('ingest/file sends the bytes as base64 with name and type', async () => {
  answer(200, { job: 'j0123456789abcde', status: 'queued' });
  await as(request(app).post('/api/library/ingest/file?filename=a.pdf&client_id=k'))
    .set('Content-Type', 'application/pdf')
    .send(Buffer.from('%PDF-1.7 x'))
    .expect(200);
  expect(calls[0].body).toEqual({
    filename: 'a.pdf',
    mime: 'application/pdf',
    client_id: 'alex:k',
    content_b64: Buffer.from('%PDF-1.7 x').toString('base64'),
  });
});

test('job ids are checked', async () => {
  answer(200, { job: 'j0123456789abcde', status: 'searchable', chunks: 4 });
  await as(request(app).get('/api/library/job/j0123456789abcde')).expect(200);
  expect(calls[0].url).toBe('http://library.test/lib/job?id=j0123456789abcde');
  await as(request(app).get('/api/library/job/..%2Fx')).expect(400);
});

test('the library not answering is 502', async () => {
  library.fetchImpl = async () => {
    throw new Error('ECONNREFUSED');
  };
  await as(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(502);
});

describe('browse and search', () => {
  const adult = () => false;
  afterEach(() => {
    library.isKid = adult;
  });
  beforeEach(() => {
    library.isKid = adult;
  });

  test('bases: name, description, size and languages only', async () => {
    answer(200, {
      version: '1',
      bases: [
        { base: 'bio', chunks: 10, langs: { en: 7, '?': 3 }, description: 'd', audience: 'family' },
      ],
    });
    const r = await as(request(app).get('/api/library/bases')).expect(200);
    expect(calls[0].url).toBe('http://library.test/kb_bases');
    expect(r.body).toEqual({
      bases: [{ base: 'bio', description: 'd', chunks: 10, langs: ['en'] }],
    });
  });

  test('books: filters pass, a bad base is dropped, licence and notes stay behind', async () => {
    answer(200, {
      total: 1,
      books: [
        {
          id: 'b1',
          title: 'T',
          author: 'A',
          base: 'kids',
          format: 'epub',
          chars: 900,
          licence: 'x',
          content_notes: 'y',
        },
      ],
    });
    const r = await as(request(app).get('/api/library/books?query=fox&base=kids&offset=30')).expect(
      200,
    );
    expect(calls[0].url).toBe('http://library.test/kb_books');
    expect(calls[0].body).toEqual({ limit: 30, offset: 30, query: 'fox', bases: ['kids'] });
    expect(r.body.books[0]).toEqual({
      id: 'b1',
      title: 'T',
      author: 'A',
      base: 'kids',
      format: 'epub',
      chars: 900,
    });
    await as(request(app).get('/api/library/books?base=../x')).expect(200);
    expect(calls[1].body).toEqual({ limit: 30, offset: 0 });
  });

  test('a kid gets kids and all-ages only, and so does a failed lookup', async () => {
    answer(200, { total: 0, books: [] });
    library.isKid = async () => true;
    await as(request(app).get('/api/library/books?audience=adult')).expect(200);
    expect(calls[0].body.audience).toEqual(['kids', 'all-ages']);
    library.isKid = async () => {
      throw new Error('mongo away');
    };
    answer(200, { results: [] });
    await as(request(app).post('/api/library/search')).send({ query: 'q' }).expect(200);
    expect(calls[1].body.audience).toEqual(['kids', 'all-ages']);
  });

  test('search: excerpts without scores, ranks or timings; bad cites dropped', async () => {
    answer(200, {
      took_ms: 5,
      timing: {},
      results: [
        {
          cite_id: 'stem-wiki.-.p2346b81d2b63',
          title: 'Giraffe',
          base: 'stem-wiki',
          text: 'Tall.',
          score: 0.1,
          bm25_rank: 1,
          url: 'https://x.org/G',
          src: 'ragflow',
        },
        { cite_id: 'not a cite', title: 'X', text: 'y' },
        {
          cite_id: 'b1.12.f9',
          title: 'Book',
          base: 'library',
          page: 12,
          book_id: 'b1',
          text: 'p',
          url: 'javascript:1',
        },
      ],
    });
    const r = await as(request(app).post('/api/library/search'))
      .send({ query: ' giraffe ', base: 'stem-wiki' })
      .expect(200);
    expect(calls[0].body).toEqual({ query: 'giraffe', k: 12, bases: ['stem-wiki'] });
    expect(r.body.results).toEqual([
      {
        cite_id: 'stem-wiki.-.p2346b81d2b63',
        title: 'Giraffe',
        base: 'stem-wiki',
        url: 'https://x.org/G',
        text: 'Tall.',
      },
      { cite_id: 'b1.12.f9', title: 'Book', base: 'library', book_id: 'b1', page: 12, text: 'p' },
    ]);
    await as(request(app).post('/api/library/search')).send({}).expect(400);
  });
});

describe('audience by role', () => {
  const kid = (r) => r.set('x-test-user', 'kid1').set('x-test-role', 'KID');
  const user = (r) => r.set('x-test-user', 'sam').set('x-test-role', 'USER');
  const kidYaml = {
    letibot: {
      library: { bases: { KID: ['bio', 'kids'], USER: [] }, shareBase: { KID: 'kid-shares' } },
    },
  };

  test('no config: the admin keeps every base, a kid and a plain user get no library', async () => {
    const admin = await as(request(app).get('/api/library/status')).expect(200);
    expect(admin.body).toEqual({ enabled: true, share: true });
    for (const who of [kid, user]) {
      const s = await who(request(app).get('/api/library/status')).expect(200);
      expect(s.body).toEqual({ enabled: false, share: false });
      await who(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(403);
      await who(request(app).post('/api/library/page')).send({ cite: 'b.1.pabc' }).expect(403);
      await who(request(app).get('/api/library/pageimg?book=b&page=1')).expect(403);
    }
    expect(calls).toHaveLength(0);
  });

  test('an empty list is no bases, an unknown role is no bases', async () => {
    mockYaml = kidYaml;
    await user(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(403);
    await request(app)
      .post('/api/library/factcheck')
      .set('x-test-user', 'p')
      .set('x-test-role', 'PIP')
      .send({ claim: 'x' })
      .expect(403);
    expect(calls).toHaveLength(0);
  });

  test("factcheck: a kid's bases are cut to the list, and none sent means the whole list", async () => {
    mockYaml = kidYaml;
    answer(200, { verdict: 'SUPPORTED', evidence: [], passages: [] });
    await kid(request(app).post('/api/library/factcheck'))
      .send({ claim: 'x', bases: ['keep-books', 'bio', 'library'] })
      .expect(200);
    expect(calls[0].body.bases).toEqual(['bio']);
    await kid(request(app).post('/api/library/factcheck'))
      .send({ claim: 'x', bases: ['keep-books'] })
      .expect(200);
    expect(calls[1].body.bases).toEqual(['bio', 'kids']);
    await kid(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(200);
    expect(calls[2].body.bases).toEqual(['bio', 'kids']);
  });

  test("page: a page outside the kid's bases reads as no such cite", async () => {
    mockYaml = kidYaml;
    answer(200, { base: 'keep-books', book_id: 'hx', page: 3, image: true, text: 'adult' });
    const r = await kid(request(app).post('/api/library/page'))
      .send({ cite: 'hx.3.pabc' })
      .expect(404);
    expect(JSON.stringify(r.body)).not.toContain('adult');
    answer(200, { book_id: 'nb', page: 3, text: 'no base' });
    await kid(request(app).post('/api/library/page')).send({ cite: 'nb.3.pabc' }).expect(404);
    answer(200, { base: 'bio', book_id: 'cell', page: 7, image: true, text: 'cells' });
    const ok = await kid(request(app).post('/api/library/page'))
      .send({ cite: 'cell.7.pabc' })
      .expect(200);
    expect(ok.body.text).toBe('cells');
    expect(ok.body.image_url).toContain('sig=');
  });

  test('pageimg: a kid needs the signed URL its own /page answer gave', async () => {
    mockYaml = kidYaml;
    answer(200, { base: 'bio', book_id: 'cell', page: 7, image: true, text: 'cells' });
    const page = await kid(request(app).post('/api/library/page'))
      .send({ cite: 'cell.7.pabc' })
      .expect(200);
    answer(200, null, Buffer.from('PNGDATA'));
    await kid(request(app).get(page.body.image_url)).expect(200);
    await kid(request(app).get('/api/library/pageimg?book=hx&page=3')).expect(404);
    await kid(request(app).get(page.body.image_url.replace('page=7', 'page=8'))).expect(404);
    const other = request(app).get(page.body.image_url).set('x-test-user', 'kid2');
    await other.set('x-test-role', 'KID').expect(404);
    expect(calls).toHaveLength(2);
    await as(request(app).get('/api/library/pageimg?book=hx&page=3')).expect(200);
  });

  test('ingest: a kid shares into its quarantine base, without one sharing is off', async () => {
    mockYaml = kidYaml;
    answer(200, { job: 'j0123456789abcde', status: 'queued' });
    const s = await kid(request(app).get('/api/library/status')).expect(200);
    expect(s.body).toEqual({ enabled: true, share: true });
    await kid(request(app).post('/api/library/ingest')).send({ text: 'my note' }).expect(200);
    expect(calls[0].body).toEqual({ text: 'my note', base: 'kid-shares', audience: 'quarantine' });
    mockYaml = { letibot: { library: { bases: { KID: ['bio'] } } } };
    const off = await kid(request(app).get('/api/library/status')).expect(200);
    expect(off.body).toEqual({ enabled: true, share: false });
    await kid(request(app).post('/api/library/ingest')).send({ text: 'x' }).expect(403);
    await kid(request(app).post('/api/library/ingest/file?filename=a.txt'))
      .set('Content-Type', 'text/plain')
      .send(Buffer.from('x'))
      .expect(403);
    expect(calls).toHaveLength(1);
  });

  test('bases, books and search keep to the role list, on top of the kid audience', async () => {
    mockYaml = kidYaml;
    library.isKid = () => true;
    answer(200, { bases: [{ base: 'bio' }, { base: 'keep-books' }, { base: 'kids' }] });
    const b = await kid(request(app).get('/api/library/bases')).expect(200);
    expect(b.body.bases.map((x) => x.base)).toEqual(['bio', 'kids']);
    answer(200, { total: 0, books: [] });
    await kid(request(app).get('/api/library/books?base=keep-books')).expect(200);
    expect(calls[1].body.bases).toEqual(['bio', 'kids']);
    expect(calls[1].body.audience).toEqual(['kids', 'all-ages']);
    answer(200, { results: [] });
    await kid(request(app).post('/api/library/search'))
      .send({ query: 'x', base: 'kids' })
      .expect(200);
    expect(calls[2].body.bases).toEqual(['kids']);
    await user(request(app).get('/api/library/bases')).expect(403);
    library.isKid = () => false;
  });

  test("'*' gives a role every base, and the admin's shares stay unmarked", async () => {
    mockYaml = { letibot: { library: { bases: { USER: ['*'] } } } };
    answer(200, { verdict: 'SUPPORTED', evidence: [], passages: [] });
    await user(request(app).post('/api/library/factcheck')).send({ claim: 'x' }).expect(200);
    expect(calls[0].body).toEqual({ claim: 'x' });
    answer(200, { job: 'j0123456789abcde', status: 'queued' });
    await as(request(app).post('/api/library/ingest')).send({ text: 'n' }).expect(200);
    expect(calls[1].body).toEqual({ text: 'n' });
  });
});
