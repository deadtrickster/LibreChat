/**
 * The library: cited pages, fact-check and share-to-library, proxied to a kb_search service.
 *
 * POST /api/library/page       { cite, q? }        the cited page, passage marked
 * GET  /api/library/pageimg    ?book=&page=&dpi=   that page as PNG
 * POST /api/library/factcheck  { claim, bases? }   SUPPORTED / CONTRADICTED / PARTIAL / NOT COVERED
 * POST /api/library/ingest     { url | text, title?, client_id? }   share a link or text
 * POST /api/library/ingest/file?filename=&client_id=   raw bytes of a file
 * GET  /api/library/job/:id                       the share's state, up to "searchable"
 *
 * LIBRARY_URL and LIBRARY_TOKEN (or a file named by LIBRARY_TOKEN_FILE) name the service; the
 * token never reaches the browser. Without them every route answers 503 and the client hides the
 * library.
 */
const fs = require('fs');
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');

const MAX_FILE = 60 * 1024 * 1024;
const VERDICTS = ['SUPPORTED', 'CONTRADICTED', 'PARTIAL', 'NOT COVERED'];

/** Read on every call, so a token file put in place later turns the library on without a restart. */
function libraryToken() {
  if (process.env.LIBRARY_TOKEN) {
    return process.env.LIBRARY_TOKEN;
  }
  const file = process.env.LIBRARY_TOKEN_FILE;
  if (!file) {
    return '';
  }
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

const config = () => ({
  url: (process.env.LIBRARY_URL || '').replace(/\/+$/, ''),
  token: libraryToken(),
});

const DISABLED = { ok: false, code: 'library_disabled', error: 'The library is not configured' };

/** One call to the library service; `fetchImpl` is swapped in tests. */
async function call(path, { method = 'GET', body, raw = false } = {}) {
  const { url, token } = config();
  const res = await router.fetchImpl(`${url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(path.startsWith('/lib/factcheck') ? 180_000 : 60_000),
  });
  if (raw) {
    return res;
  }
  const data = await res.json().catch(() => ({ error: 'bad answer from the library' }));
  return { status: res.status, data };
}

const router = express.Router();
router.fetchImpl = (...args) => fetch(...args);

const enabled = (req, res, next) => {
  const { url, token } = config();
  if (!url || !token) {
    return res.status(503).json(DISABLED);
  }
  next();
};

const relay = (name, fn) => async (req, res) => {
  try {
    const { status, data } = await fn(req);
    /* An upstream 4xx is the caller's; anything else from upstream is a bad gateway here. */
    const code = status < 500 ? status : 502;
    return res.status(code).json(data);
  } catch (error) {
    logger.warn(`[library] ${name} failed`, error?.message);
    return res.status(502).json({ error: 'The library did not answer' });
  }
};

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const CITE = /^[A-Za-z0-9_-]+\.(\d+|-)\.[a-z][A-Za-z0-9_.\-/]*$/;

router.get('/status', requireJwtAuth, (req, res) => {
  const { url, token } = config();
  res.json({ enabled: Boolean(url && token) });
});

router.post(
  '/page',
  requireJwtAuth,
  enabled,
  relay('page', async (req) => {
    const cite = str(req.body?.cite, 200);
    if (!CITE.test(cite)) {
      return { status: 400, data: { error: 'not a cite id' } };
    }
    const out = await call('/lib/page', {
      method: 'POST',
      body: { cite, q: str(req.body?.q, 500) },
    });
    if (out.status === 200 && out.data?.image && out.data.book_id && out.data.page) {
      const q = new URLSearchParams({ book: out.data.book_id, page: String(out.data.page) });
      out.data.image_url = `/api/library/pageimg?${q}`;
    }
    return out;
  }),
);

router.get('/pageimg', requireJwtAuth, enabled, async (req, res) => {
  const book = str(req.query.book, 64);
  const page = Number.parseInt(String(req.query.page ?? ''), 10);
  const dpi = Number.parseInt(String(req.query.dpi ?? '110'), 10);
  if (!/^[A-Za-z0-9_.-]+$/.test(book) || !(page > 0) || !(dpi > 0)) {
    return res.status(400).json({ error: 'book and page are required' });
  }
  try {
    const q = new URLSearchParams({ book, page: String(page), dpi: String(Math.min(dpi, 200)) });
    const up = await call(`/lib/pageimg?${q}`, { raw: true });
    if (!up.ok) {
      return res.status(up.status === 404 ? 404 : 502).json({ error: 'no page image' });
    }
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'private, max-age=86400');
    return res.send(Buffer.from(await up.arrayBuffer()));
  } catch (error) {
    logger.warn('[library] pageimg failed', error?.message);
    return res.status(502).json({ error: 'The library did not answer' });
  }
});

router.post(
  '/factcheck',
  requireJwtAuth,
  enabled,
  relay('factcheck', async (req) => {
    const claim = str(req.body?.claim, 2000);
    if (!claim) {
      return { status: 400, data: { error: 'claim is required' } };
    }
    const body = { claim };
    if (Array.isArray(req.body?.bases)) {
      body.bases = req.body.bases.filter((b) => typeof b === 'string').slice(0, 20);
    }
    const out = await call('/lib/factcheck', { method: 'POST', body });
    if (out.status === 200 && !VERDICTS.includes(out.data?.verdict)) {
      return { status: 502, data: { error: 'the library gave no verdict' } };
    }
    return out;
  }),
);

/** A retried share keeps its client_id, so it is the same job; ids are per account. */
const ingestBody = (req, extra) => {
  const cid = str(req.body?.client_id ?? req.query.client_id, 100);
  const user = String(req.user?.id ?? req.user?._id ?? '');
  return {
    client_id: cid ? `${user}:${cid}` : undefined,
    title: str(req.body?.title ?? req.query.title, 300) || undefined,
    ...extra,
  };
};

router.post(
  '/ingest',
  requireJwtAuth,
  enabled,
  relay('ingest', async (req) => {
    const url = str(req.body?.url, 4000);
    const text = str(req.body?.text, 2_000_000);
    if (url && !/^https?:\/\//i.test(url)) {
      return { status: 400, data: { error: 'only http(s) links can be shared' } };
    }
    if (!url && !text) {
      return { status: 400, data: { error: 'give a url or text' } };
    }
    return call('/lib/ingest', { method: 'POST', body: ingestBody(req, url ? { url } : { text }) });
  }),
);

router.post(
  '/ingest/file',
  requireJwtAuth,
  enabled,
  express.raw({ type: () => true, limit: MAX_FILE }),
  relay('ingest file', async (req) => {
    const filename = str(req.query.filename, 200);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return { status: 400, data: { error: 'empty file' } };
    }
    return call('/lib/ingest', {
      method: 'POST',
      body: ingestBody(req, {
        filename: filename || 'shared-file',
        mime: str(req.headers['content-type'], 100) || undefined,
        content_b64: req.body.toString('base64'),
      }),
    });
  }),
);

router.get(
  '/job/:id',
  requireJwtAuth,
  enabled,
  relay('job', async (req) => {
    const id = str(req.params.id, 40);
    if (!/^j[0-9a-f]{15}$/.test(id)) {
      return { status: 400, data: { error: 'not a job id' } };
    }
    return call(`/lib/job?id=${id}`);
  }),
);

module.exports = router;
