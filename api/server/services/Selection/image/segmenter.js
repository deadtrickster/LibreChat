/**
 * Click-to-segment: the image editor's server (the `imagegen` MCP server) answers POST /segment
 * beside its /mcp endpoint, with the same headers. Its answer is NDJSON - progress lines while the
 * segmenter is placed on a GPU, then the mask - and is passed on line by line.
 */
const { ImageEditorError } = require('./editor');

const SEGMENT_TIMEOUT_MS = 120_000;
const MAX_POINTS = 16;
/** A 1536 px JPEG is ~0.3 MB; base64 adds a third. */
const MAX_IMAGE_CHARS = 2_500_000;
const REF_RE = /^seg-[0-9a-f]{20}$/;

class SegmentRequestError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/** `{ points, image?, ref? }` from a client body, checked; throws SegmentRequestError. */
function checkRequest(body) {
  const { points, image, ref } = body ?? {};
  if (!Array.isArray(points) || points.length < 1 || points.length > MAX_POINTS) {
    throw new SegmentRequestError(`points must be 1-${MAX_POINTS} {x, y, positive}`);
  }
  const clean = points.map((p) => {
    if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y)) {
      throw new SegmentRequestError('each point needs numeric x and y');
    }
    return { x: p.x, y: p.y, positive: p.positive !== false };
  });
  if (!clean.some((p) => p.positive)) {
    throw new SegmentRequestError('at least one positive point');
  }
  if (typeof image === 'string' && image.length > 0) {
    if (image.length > MAX_IMAGE_CHARS) {
      throw new SegmentRequestError('image is too large');
    }
    return { points: clean, image };
  }
  if (typeof ref === 'string' && REF_RE.test(ref)) {
    return { points: clean, ref };
  }
  throw new SegmentRequestError('send image (base64) or ref');
}

/** The editor server's /segment address and headers, from its MCP server entry. */
async function resolveTarget(user, serverName) {
  const override = process.env.SELECTION_IMAGE_SEGMENT_URL;
  if (override) {
    const token = process.env.SELECTION_IMAGE_SEGMENT_TOKEN;
    return { url: override, headers: token ? { Authorization: `Bearer ${token}` } : {} };
  }
  const { getMCPServersRegistry } = require('~/config');
  const { processMCPEnv } = require('@librechat/api');
  const server = serverName || process.env.SELECTION_IMAGE_EDITOR_MCP || 'imagegen';
  const config = await getMCPServersRegistry().getServerConfig(
    server,
    String(user?.id ?? user?._id ?? ''),
    undefined,
    user?.role,
  );
  if (!config?.url) {
    throw new ImageEditorError('the segmenter is unreachable', { status: 503, unreachable: true });
  }
  const resolved = processMCPEnv({ options: config, user });
  const url = new URL(resolved.url);
  url.pathname = `${url.pathname.replace(/\/mcp\/?$/, '').replace(/\/$/, '')}/segment`;
  return { url: url.toString(), headers: resolved.headers ?? {} };
}

/** Only what the client draws with; the server's placement details stay here. */
function clientLine(event) {
  if (typeof event?.progress === 'string') {
    return { progress: event.progress };
  }
  if (event?.ok === true) {
    const { ref, w, h, bbox, area_pct, mask_png, ms, cold } = event;
    return { ok: true, ref, w, h, bbox, area_pct, mask_png, ms, cold };
  }
  return { ok: false, error: String(event?.error ?? 'the segmenter failed') };
}

async function* ndjsonLines(body) {
  const decoder = new TextDecoder();
  let buffered = '';
  for await (const chunk of body) {
    buffered += decoder.decode(chunk, { stream: true });
    let newline;
    while ((newline = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line) {
        yield line;
      }
    }
  }
  if (buffered.trim()) {
    yield buffered.trim();
  }
}

/**
 * Starts a segmentation. Resolves `{ status: 404 }` for an unknown ref, `{ status, error }` for a
 * refusal, or `{ status: 200, events }` where `events` yields the client's lines.
 */
async function segment({ user, request, signal, fetchImpl = fetch, target }) {
  const { url, headers } = target ?? (await resolveTarget(user));
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(SEGMENT_TIMEOUT_MS)])
        : AbortSignal.timeout(SEGMENT_TIMEOUT_MS),
    });
  } catch {
    throw new ImageEditorError('the segmenter is unreachable', { status: 503, unreachable: true });
  }
  if (response.status === 404) {
    return { status: 404 };
  }
  if (!response.ok || !response.body) {
    let error = `the segmenter answered ${response.status}`;
    try {
      error = (await response.json())?.error ?? error;
    } catch {
      /* not JSON */
    }
    return { status: response.status >= 500 ? 502 : response.status, error };
  }
  async function* events() {
    try {
      for await (const line of ndjsonLines(response.body)) {
        try {
          yield clientLine(JSON.parse(line));
        } catch {
          /* a line that is not JSON carries nothing */
        }
      }
    } catch {
      if (!signal?.aborted) {
        yield { ok: false, error: 'the segmenter stopped answering' };
      }
    }
  }
  return { status: 200, events: events() };
}

module.exports = { segment, checkRequest, resolveTarget, SegmentRequestError, clientLine };
