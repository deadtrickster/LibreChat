//! HTTP tests for the mermaid render service with a stubbed browser: no chromium, no network.
//! Run with `node --test services/mermaid-render/test/` under node:24 (type stripping imports the
//! shared config module the client also imports).
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createServer, parseRenderRequest } from '../server.mjs';
import { MermaidParseError, MermaidRenderError } from '../render.mjs';

const TOKEN = 'test-token';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const SVG = '<svg viewBox="0 0 10 10"><g/></svg>';

const withServer = async (render, mermaid = '11.17.2') => {
  const server = createServer({ render, token: TOKEN, mermaid });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  return { server, base, close: () => new Promise((resolve) => server.close(resolve)) };
};

describe('mermaid render service', () => {
  let calls;
  let base;
  let close;

  before(async () => {
    calls = [];
    const render = async (input) => {
      calls.push(input);
      if (input.source.includes('broken')) {
        throw new MermaidParseError('Parse error on line 1: broken diagram');
      }
      if (input.source.includes('explode')) {
        throw new MermaidRenderError('the headless browser timed out');
      }
      if (input.format === 'svg') {
        return { svg: SVG, width: 10, height: 10 };
      }
      return { png: PNG, width: 10, height: 10 };
    };
    const started = await withServer(render);
    base = started.base;
    close = started.close;
  });

  after(async () => {
    await close();
  });

  const post = (body, headers = {}) =>
    fetch(`${base}/render`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });

  it('reports health with the installed mermaid version', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, mermaid: '11.17.2' });
  });

  it('refuses a request without the bearer token', async () => {
    const res = await post({ source: 'graph TD;A-->B' });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(body.error.kind, 'unauthorized');

    const wrong = await post({ source: 'graph TD;A-->B' }, { authorization: 'Bearer nope' });
    assert.equal(wrong.status, 401);
  });

  it('renders a PNG by default, passing source, theme, width and format to the browser', async () => {
    calls.length = 0;
    const res = await post(
      { source: 'graph TD;A-->B', theme: 'light', width: 640 },
      { authorization: `Bearer ${TOKEN}` },
    );
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^image\/png/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
    assert.deepEqual(calls, [
      { source: 'graph TD;A-->B', theme: 'light', width: 640, format: 'png' },
    ]);
  });

  it('defaults theme to dark and width to 800', async () => {
    calls.length = 0;
    const res = await post({ source: 'graph TD;A-->B' }, { authorization: `Bearer ${TOKEN}` });
    assert.equal(res.status, 200);
    assert.deepEqual(calls, [
      { source: 'graph TD;A-->B', theme: 'dark', width: 800, format: 'png' },
    ]);
  });

  it('returns SVG when asked by format or Accept', async () => {
    calls.length = 0;
    const byFormat = await post(
      { source: 'graph TD;A-->B', format: 'svg' },
      { authorization: `Bearer ${TOKEN}` },
    );
    assert.equal(byFormat.status, 200);
    assert.match(byFormat.headers.get('content-type'), /^image\/svg\+xml/);
    assert.equal(await byFormat.text(), SVG);
    assert.equal(calls[0].format, 'svg');

    calls.length = 0;
    const byAccept = await post(
      { source: 'graph TD;A-->B' },
      { authorization: `Bearer ${TOKEN}`, accept: 'image/svg+xml' },
    );
    assert.equal(byAccept.status, 200);
    assert.equal(await byAccept.text(), SVG);
    assert.equal(calls[0].format, 'svg');
  });

  it("answers a mermaid parse error as JSON with mermaid's message", async () => {
    const res = await post({ source: 'broken diagram' }, { authorization: `Bearer ${TOKEN}` });
    assert.equal(res.status, 422);
    assert.match(res.headers.get('content-type'), /application\/json/);
    const body = await res.json();
    assert.deepEqual(body, {
      error: { kind: 'parse', message: 'Parse error on line 1: broken diagram' },
    });
  });

  it('answers a browser failure as 502 with a render error', async () => {
    const res = await post({ source: 'explode' }, { authorization: `Bearer ${TOKEN}` });
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.equal(body.error.kind, 'render');
    assert.match(body.error.message, /timed out/);
  });

  it('refuses bad input with 400 and unknown routes with 404', async () => {
    const auth = { authorization: `Bearer ${TOKEN}` };
    for (const [body, needle] of [
      ['not json', 'not JSON'],
      [{}, 'source'],
      [{ source: '   ' }, 'source'],
      [{ source: 'graph TD', theme: 'forest' }, 'theme'],
      [{ source: 'graph TD', width: 10 }, 'width'],
      [{ source: 'graph TD', format: 'gif' }, 'format'],
    ]) {
      const res = await post(body, auth);
      assert.equal(res.status, 400, `${needle}: ${res.status}`);
      const out = await res.json();
      assert.equal(out.error.kind, 'bad_request');
      assert.match(out.error.message, new RegExp(needle));
    }
    const missing = await fetch(`${base}/nope`);
    assert.equal(missing.status, 404);
  });

  it('parses a request body into the renderer arguments', () => {
    assert.deepEqual(parseRenderRequest(JSON.stringify({ source: 'graph TD;A-->B' })), {
      source: 'graph TD;A-->B',
      theme: 'dark',
      width: 800,
      format: 'png',
    });
    assert.equal(
      parseRenderRequest(JSON.stringify({ source: 'x', width: 500 }), 'image/svg+xml').format,
      'svg',
    );
  });
});
