/**
 * The mermaid render HTTP service: `POST /render` {source, theme, width?, format?} -> PNG (or
 * SVG) with a bearer token, and `GET /health`. A separate small container from the fork, so the
 * LibreChat api image does not grow a browser; see services/mermaid-render/Dockerfile.
 *
 * Errors are JSON: `{"error":{"kind":"parse","message":"<mermaid's parse error>"}}` for a diagram
 * mermaid refused, `render` for a browser/mermaid failure, `bad_request`/`unauthorized` otherwise.
 */
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowserRenderer, MermaidParseError, mermaidVersion } from './render.mjs';

const MAX_BODY = 1024 * 1024;
const ALLOWED_THEMES = new Set(['dark', 'light']);
const ALLOWED_FORMATS = new Set(['png', 'svg']);
const DEFAULT_WIDTH = 800;

const sendJson = (res, status, value) => {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
};

/** Constant-time bearer comparison: hash both sides so a length difference leaks nothing. */
const tokenMatches = (given, want) => {
  const a = createHash('sha256')
    .update(given ?? '')
    .digest();
  const b = createHash('sha256').update(want).digest();
  return timingSafeEqual(a, b);
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('the request body is over 1 MiB'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });

const badRequest = (message, status = 400) =>
  Object.assign(new Error(message), {
    status,
    kind: status === 401 ? 'unauthorized' : 'bad_request',
  });

/** Validate one request body into the renderer's arguments; throws a 400 sentence. */
export const parseRenderRequest = (raw, accept = '') => {
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw badRequest('the body is not JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('the body is a JSON object: {source, theme?, width?, format?}');
  }
  const { source, theme = 'dark', width = DEFAULT_WIDTH, format } = body;
  if (typeof source !== 'string' || source.trim() === '') {
    throw badRequest('`source` is the mermaid text and must be a non-empty string');
  }
  if (source.length > 100_000) {
    throw badRequest('`source` is over 100000 characters');
  }
  if (!ALLOWED_THEMES.has(theme)) {
    throw badRequest('`theme` is "dark" or "light"');
  }
  if (typeof width !== 'number' || !Number.isFinite(width) || width < 64 || width > 4000) {
    throw badRequest('`width` is a pixel width from 64 to 4000');
  }
  const wanted = format ?? (String(accept).includes('image/svg+xml') ? 'svg' : 'png');
  if (!ALLOWED_FORMATS.has(wanted)) {
    throw badRequest('`format` is "png" or "svg"');
  }
  return { source, theme, width: Math.round(width), format: wanted };
};

/**
 * The server, with the browser (or a test's stub) injected: `render({source, theme, width,
 * format})` resolves to `{png: Buffer}` or `{svg: string, width, height}` and rejects with a
 * `MermaidParseError` for a diagram mermaid refused.
 */
export const createServer = ({ render, token, mermaid = 'unknown' } = {}) => {
  if (typeof render !== 'function') {
    throw new Error('createServer needs a render function');
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('createServer needs a non-empty bearer token');
  }
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { ok: true, mermaid });
      }
      if (req.method !== 'POST' || url.pathname !== '/render') {
        return sendJson(res, 404, {
          error: { kind: 'not_found', message: `no route ${req.method} ${url.pathname}` },
        });
      }
      const auth = req.headers.authorization ?? '';
      const given = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
      if (!tokenMatches(given, token)) {
        return sendJson(res, 401, {
          error: { kind: 'unauthorized', message: 'a bearer token is required' },
        });
      }
      const raw = await readBody(req);
      const input = parseRenderRequest(raw, req.headers.accept ?? '');
      let out;
      try {
        out = await render(input);
      } catch (error) {
        if (error instanceof MermaidParseError || error?.kind === 'parse') {
          return sendJson(res, 422, {
            error: { kind: 'parse', message: String(error.message ?? error) },
          });
        }
        return sendJson(res, 502, {
          error: { kind: 'render', message: String(error?.message ?? error) },
        });
      }
      if (input.format === 'svg') {
        if (typeof out?.svg !== 'string' || out.svg === '') {
          return sendJson(res, 502, {
            error: { kind: 'render', message: 'the renderer produced no SVG' },
          });
        }
        res.writeHead(200, {
          'content-type': 'image/svg+xml; charset=utf-8',
          'content-length': Buffer.byteLength(out.svg),
          'cache-control': 'no-store',
        });
        return res.end(out.svg);
      }
      if (!Buffer.isBuffer(out?.png) || out.png.length === 0) {
        return sendJson(res, 502, {
          error: { kind: 'render', message: 'the renderer produced no PNG' },
        });
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': out.png.length,
        'cache-control': 'no-store',
      });
      return res.end(out.png);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = error?.status ?? 500;
      return sendJson(res, status, {
        error: {
          kind: error?.kind ?? (status === 413 ? 'too_large' : 'bad_request'),
          message: String(error?.message ?? error),
        },
      });
    }
  });
};

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const token = process.env.MERMAID_RENDER_TOKEN;
  if (!token) {
    console.error('MERMAID_RENDER_TOKEN is required: the service answers only with a bearer token');
    process.exit(2);
  }
  const port = Number(process.env.PORT || 3088);
  const chromium = process.env.CHROMIUM || 'chromium';
  let mermaid = 'unknown';
  let render;
  try {
    render = createBrowserRenderer({ chromium });
    mermaid = mermaidVersion();
  } catch (error) {
    console.error(String(error?.message ?? error));
    process.exit(2);
  }
  const server = createServer({ render, token, mermaid });
  server.listen(port, '0.0.0.0', () => {
    console.log(`mermaid-render listening on :${port} (mermaid ${mermaid}, chromium ${chromium})`);
  });
}
