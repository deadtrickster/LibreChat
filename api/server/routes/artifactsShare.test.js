const http = require('http');
const express = require('express');
const request = require('supertest');

const mockGetConvo = jest.fn();

jest.mock('~/models', () => ({
  getConvo: (...args) => mockGetConvo(...args),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => {
    req.user = { id: 'user-1' };
    next();
  },
}));

const mockShareStore = {
  recordShare: jest.fn(async (doc) => doc),
};
jest.mock('../services/Artifacts/shareStore', () => mockShareStore);

const artifactsShare = require('./artifactsShare');

const app = express();
app.use(express.json());
app.use('/api/artifacts', artifactsShare);

const { normalizeType, artifactFiles, buildPublishMeta, inlineUiImports } = artifactsShare;
const { contentHash } = require('../services/Artifacts/publish');

/** The re-sharing id the client is expected to hit for each artifact. */
function multipartParts(body, contentType) {
  const boundary = /boundary=(.+)$/.exec(contentType ?? '')?.[1];
  if (!boundary) {
    throw new Error(`not multipart: ${contentType}`);
  }
  const parts = [];
  for (const raw of body.split(`--${boundary}`).slice(1)) {
    if (raw.startsWith('--')) {
      break;
    }
    const chunk = raw.replace(/^\r\n/, '').replace(/\r\n$/, '');
    const separator = chunk.indexOf('\r\n\r\n');
    const headers = chunk.slice(0, separator);
    parts.push({
      name: /name="([^"]+)"/.exec(headers)?.[1],
      filename: /filename="([^"]*)"/.exec(headers)?.[1] ?? null,
      content: chunk.slice(separator + 4),
    });
  }
  return parts;
}

function startFakeArtifactd() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const parts = multipartParts(body, req.headers['content-type']);
      const meta = JSON.parse(parts[0].content);
      calls.push({ url: req.url, authorization: req.headers.authorization, meta, parts });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: meta.id,
          url: `http://artifactd.test/a/${meta.id}`,
          raw_url: `http://artifactd.test/raw/${meta.id}/${meta.files[0].name}`,
          kind: 'page',
          version: calls.length,
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, calls, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

describe('artifact type -> files', () => {
  it('folds the panel types into the publish buckets', () => {
    expect(normalizeType('text/html')).toBe('html');
    expect(normalizeType('application/vnd.react')).toBe('react');
    expect(normalizeType('application/vnd.mermaid')).toBe('mermaid');
    expect(normalizeType('text/markdown')).toBe('markdown');
    expect(normalizeType('image/svg+xml')).toBe('svg');
    expect(normalizeType('text/plain; charset=utf-8')).toBe('text');
    expect(normalizeType(undefined)).toBe('text');
  });

  it('publishes HTML as index.html verbatim', () => {
    const html = '<!DOCTYPE html><p>hi</p>';
    expect(artifactFiles('text/html', html, 'Page')).toEqual([
      { name: 'index.html', content: html },
    ]);
  });

  it('publishes markdown, svg and unknown types as their own file', () => {
    expect(artifactFiles('text/markdown', '# hi', 'Doc')).toEqual([
      { name: 'artifact.md', content: '# hi' },
    ]);
    expect(artifactFiles('image/svg+xml', '<svg></svg>', 'Pic')).toEqual([
      { name: 'artifact.svg', content: '<svg></svg>' },
    ]);
    expect(artifactFiles('text/plain', 'hello', 'Note')).toEqual([
      { name: 'artifact.txt', content: 'hello' },
    ]);
  });

  it('renders a React artifact into a self-contained page', () => {
    const source = [
      "import { useState } from 'react';",
      "import { Button } from '/components/ui/button';",
      'export default function App() {',
      '  return <Button>Hi</Button>;',
      '}',
    ].join('\n');
    const files = artifactFiles('application/vnd.react', source, 'Counter');
    expect(files).toHaveLength(1);
    expect(files[0].name).toBe('index.html');
    expect(files[0].content).toContain('type="importmap"');
    expect(files[0].content).toContain('cdnjs.cloudflare.com/ajax/libs/babel-standalone');
    expect(files[0].content).toContain('esm.sh/react@18.2.0');
    expect(files[0].content).toContain("__ui('button')");
    expect(files[0].content).not.toContain('/components/ui/button');
  });

  it('falls back to the source file when the React source has no default export', () => {
    const source = 'export const value = 1;';
    expect(artifactFiles('application/vnd.react', source, 'Broken')).toEqual([
      { name: 'App.tsx', content: source },
    ]);
  });

  it('rewrites named and default ui imports', () => {
    const out = inlineUiImports(
      "import { CardHeader, CardTitle as Title } from '/components/ui/card';\nimport Tabs from '/components/ui/tabs';",
    );
    expect(out).toContain("const { CardHeader, CardTitle: Title } = __ui('card');");
    expect(out).toContain("const Tabs = __uiDefault('tabs');");
  });

  it('publishes mermaid as a rendered page plus the source', () => {
    const files = artifactFiles('application/vnd.mermaid', 'graph TD; A-->B', 'Flow');
    expect(files.map((file) => file.name)).toEqual(['index.html', 'diagram.mmd']);
    expect(files[0].content).toContain('mermaid.min.js');
    expect(files[0].content).toContain('graph TD; A--&gt;B');
    expect(files[1].content).toBe('graph TD; A-->B');
  });
});

describe('publish meta', () => {
  it('uses the CDC importer scheme: lc-<slug>-<conversation token>', () => {
    const meta = buildPublishMeta({
      title: 'Weekly report',
      identifier: 'weekly-report',
      conversationId: '4f1cbe2a-9d1e-4c0b-9d8a-1d2e3f4a5b6c',
      tags: ['ops', ' weekly '],
      files: [{ name: 'index.html' }],
    });
    expect(meta).toEqual({
      id: 'lc-weekly-report-4f1cbe2a',
      title: 'Weekly report',
      project: 'librechat',
      private: true,
      tags: ['ops', 'weekly'],
      files: [{ name: 'index.html', field: 'f0' }],
    });
  });

  it('gives the same identifier in two conversations two links', () => {
    const meta = (conversationId) =>
      buildPublishMeta({
        title: 'Report',
        identifier: 'weekly-report',
        conversationId,
        tags: [],
        files: [{ name: 'index.html' }],
      });
    expect(meta('aaaabbbb-1111').id).toBe('lc-weekly-report-aaaabbbb');
    expect(meta('ccccdddd-2222').id).toBe('lc-weekly-report-ccccdddd');
  });

  it('reduces an identifier to the artifactd id alphabet and length', () => {
    const meta = buildPublishMeta({
      title: 'Title',
      identifier: 'My Report #2 / Ünïcode' + 'x'.repeat(80),
      conversationId: 'abcdef01-2345-6789',
      tags: [],
      files: [{ name: 'index.html' }],
    });
    expect(meta.id).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/);
    expect(meta.id.length).toBeLessThanOrEqual(64);
    expect(meta.id).toBe(`lc-my-report-2-n-code${'x'.repeat(34)}-abcdef01`);
  });

  it('derives a stable slug and token when there is no identifier or conversation', () => {
    const meta = (conversationId) =>
      buildPublishMeta({
        title: 'No id',
        identifier: '',
        conversationId,
        hashSource: 'same content',
        tags: [],
        files: [{ name: 'index.html' }],
      });
    expect(meta('').id).toBe(meta('').id);
    expect(meta('').id).toMatch(/^lc-[0-9a-f]{12}-[0-9a-f]{8}$/);
    expect(meta('feedface-0000').id).toMatch(/^lc-[0-9a-f]{12}-feedface$/);
    expect(meta('').id).not.toBe(meta('feedface-0000').id);
  });
});

describe('POST /api/artifacts/share', () => {
  let fake;
  const savedEnv = {};

  beforeEach(async () => {
    for (const key of ['ARTIFACTD_URL', 'ARTIFACTD_TOKEN']) {
      savedEnv[key] = process.env[key];
    }
    fake = await startFakeArtifactd();
    process.env.ARTIFACTD_URL = fake.baseUrl;
    process.env.ARTIFACTD_TOKEN = 'test-token';
    mockGetConvo.mockReset();
    mockShareStore.recordShare.mockClear();
  });

  afterEach(async () => {
    await new Promise((resolve) => fake.server.close(resolve));
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('publishes the artifact with conversation tags and returns the url', async () => {
    mockGetConvo.mockResolvedValue({ conversationId: 'convo-1', tags: ['quarterly', 'ops'] });

    const response = await request(app)
      .post('/api/artifacts/share')
      .send({
        title: 'Revenue',
        type: 'text/html',
        content: '<!DOCTYPE html><h1>Revenue</h1>',
        identifier: 'revenue-page',
        conversationId: 'convo-1',
        messageId: 'msg-1',
      })
      .expect(200);

    expect(response.body.url).toBe('http://artifactd.test/a/lc-revenue-page-convo1');
    expect(mockGetConvo).toHaveBeenCalledWith('user-1', 'convo-1');

    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    expect(call.url).toBe('/api/publish');
    expect(call.authorization).toBe('Bearer test-token');
    expect(call.meta).toEqual({
      id: 'lc-revenue-page-convo1',
      title: 'Revenue',
      project: 'librechat',
      private: true,
      tags: ['quarterly', 'ops'],
      origin: {
        kind: 'librechat',
        conversation_id: 'convo-1',
        user: 'user-1',
        message_id: 'msg-1',
        identifier: 'revenue-page',
      },
      files: [{ name: 'index.html', field: 'f0' }],
    });
    const filePart = call.parts.find((part) => part.name === 'f0');
    expect(filePart.filename).toBe('index.html');
    expect(filePart.content).toBe('<!DOCTYPE html><h1>Revenue</h1>');
  });

  it('keeps the same id on a re-share and drops tags for a conversation it cannot read', async () => {
    mockGetConvo.mockResolvedValue(null);

    const body = {
      title: 'Revenue',
      type: 'text/html',
      content: '<!DOCTYPE html><h1>Revenue v2</h1>',
      identifier: 'revenue-page',
      conversationId: 'not-mine',
    };
    await request(app).post('/api/artifacts/share').send(body).expect(200);
    await request(app)
      .post('/api/artifacts/share')
      .send({ ...body, content: '<!DOCTYPE html><h1>Revenue v3</h1>' })
      .expect(200);

    expect(fake.calls.map((call) => call.meta.id)).toEqual([
      'lc-revenue-page-notmine',
      'lc-revenue-page-notmine',
    ]);
    expect(fake.calls[0].meta.tags).toEqual([]);
  });

  it('records the share so later message edits can follow it', async () => {
    mockGetConvo.mockResolvedValue({ conversationId: 'convo-1', tags: [] });

    const response = await request(app)
      .post('/api/artifacts/share')
      .send({
        title: 'Revenue',
        type: 'text/html',
        content: '<!DOCTYPE html><h1>Revenue</h1>',
        identifier: 'revenue-page',
        conversationId: 'convo-1',
        messageId: 'msg-1',
      })
      .expect(200);

    expect(mockShareStore.recordShare).toHaveBeenCalledTimes(1);
    expect(mockShareStore.recordShare).toHaveBeenCalledWith({
      artifactdId: response.body.id,
      conversationId: 'convo-1',
      identifier: 'revenue-page',
      user: 'user-1',
      title: 'Revenue',
      type: 'text/html',
      lastContentHash: contentHash('text/html', '<!DOCTYPE html><h1>Revenue</h1>'),
      lastVersion: 1,
    });
  });

  it('refuses to share without content and without artifactd configured', async () => {
    await request(app)
      .post('/api/artifacts/share')
      .send({ type: 'text/html', content: '' })
      .expect(400);

    delete process.env.ARTIFACTD_URL;
    const response = await request(app)
      .post('/api/artifacts/share')
      .send({ type: 'text/html', content: '<p>x</p>' })
      .expect(503);
    expect(response.body.error).toContain('artifactd');
    expect(fake.calls).toHaveLength(0);
  });

  it('reports an artifactd failure as a 502', async () => {
    process.env.ARTIFACTD_URL = 'http://127.0.0.1:1';

    const response = await request(app)
      .post('/api/artifacts/share')
      .send({ type: 'text/html', content: '<p>x</p>', identifier: 'broken' })
      .expect(502);
    expect(response.body.error).toBeTruthy();
  });
});
