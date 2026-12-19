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

/** In-memory stand-in for the `artifactd_shares` collection. */
jest.mock('./shareStore', () => {
  const docs = new Map();
  return {
    __reset: () => docs.clear(),
    __docs: () => [...docs.values()],
    recordShare: jest.fn(async (doc) => {
      const saved = { ...(docs.get(doc.artifactdId) ?? {}), ...doc };
      docs.set(doc.artifactdId, saved);
      return saved;
    }),
    getSharesForConversation: jest.fn(async (conversationId) =>
      [...docs.values()]
        .filter((doc) => doc.conversationId === conversationId)
        .map((doc) => ({ ...doc })),
    ),
    claimShareContent: jest.fn(async ({ artifactdId, previousHash, nextHash }) => {
      const doc = docs.get(artifactdId);
      if (!doc || (doc.lastContentHash ?? null) !== (previousHash ?? null)) {
        return false;
      }
      doc.lastContentHash = nextHash;
      return true;
    }),
    revertShareHash: jest.fn(async ({ artifactdId, nextHash, previousHash }) => {
      const doc = docs.get(artifactdId);
      if (doc && doc.lastContentHash === nextHash) {
        doc.lastContentHash = previousHash ?? null;
      }
    }),
    updateShareVersion: jest.fn(async ({ artifactdId, version }) => {
      const doc = docs.get(artifactdId);
      if (doc && version != null) {
        doc.lastVersion = version;
      }
    }),
  };
});

const artifactsShare = require('~/server/routes/artifactsShare');
const store = require('./shareStore');
const {
  recordShare,
  syncSharedArtifactsForMessage,
  installShareUpdates,
} = require('./shareUpdates');
const { contentHash, parseArtifactBlock, extractArtifactBlocks } = require('./publish');

const app = express();
app.use(express.json());
app.use('/api/artifacts', artifactsShare);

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
  let failNext = false;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (failNext) {
        failNext = false;
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('boom');
        return;
      }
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
          version: calls.length + 1,
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        calls,
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        failNext: () => {
          failNext = true;
        },
      });
    });
  });
}

function artifactMessage(content, overrides = {}) {
  return {
    messageId: 'msg-1',
    conversationId: 'convo-1',
    user: 'user-1',
    isCreatedByUser: false,
    text: `Here you go\n:::artifact{identifier="demo" type="text/html" title="Demo"}\n\`\`\`html\n${content}\n\`\`\`\n:::\n`,
    ...overrides,
  };
}

const doc = (content) => `<div>${content}</div>`;

describe('artifact block parsing', () => {
  it('reads the attributes and the fenced body the panel would show', () => {
    const block = parseArtifactBlock(
      ':::artifact{identifier="demo" type="application/vnd.react" title="Demo App"}\n```tsx\nexport default function App() {\n  return <div />;\n}\n```\n:::',
    );
    expect(block).toEqual({
      identifier: 'demo',
      type: 'application/vnd.react',
      title: 'Demo App',
      content: 'export default function App() {\n  return <div />;\n}',
    });
  });

  it('reads an unfenced body and finds blocks inside content parts', () => {
    const message = {
      content: [
        { type: 'text', text: 'Intro' },
        {
          type: 'text',
          text: ':::artifact{identifier="note" type="text/markdown"}\n# Hi\n:::',
        },
      ],
    };
    expect(extractArtifactBlocks(message)).toEqual([
      { identifier: 'note', type: 'text/markdown', title: '', content: '# Hi' },
    ]);
  });
});

describe('shared artifact follows later message edits', () => {
  let fake;
  const savedEnv = {};

  beforeEach(async () => {
    for (const key of ['ARTIFACTD_URL', 'ARTIFACTD_TOKEN']) {
      savedEnv[key] = process.env[key];
    }
    fake = await startFakeArtifactd();
    process.env.ARTIFACTD_URL = fake.baseUrl;
    process.env.ARTIFACTD_TOKEN = 'test-token';
    store.__reset();
    mockGetConvo.mockReset();
    mockGetConvo.mockResolvedValue({ conversationId: 'convo-1', tags: ['ops'] });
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

  async function shareLatest(content) {
    await request(app)
      .post('/api/artifacts/share')
      .send({
        title: 'Demo',
        type: 'text/html',
        content,
        identifier: 'demo',
        conversationId: 'convo-1',
        messageId: 'msg-1',
      })
      .expect(200);
  }

  it('publishes an edited message once more to the same artifactd id', async () => {
    await shareLatest(doc('v1'));
    expect(fake.calls).toHaveLength(1);
    const sharedId = fake.calls[0].meta.id;

    const published = await syncSharedArtifactsForMessage(artifactMessage(doc('v2')), 'user-1');
    expect(published).toEqual([sharedId]);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].meta.id).toBe(sharedId);
    expect(fake.calls[1].meta.tags).toEqual(['ops']);
    const file = fake.calls[1].parts.find((part) => part.name === 'f0');
    expect(file.content).toBe(doc('v2'));
  });

  it('does not publish again when the content hash is unchanged', async () => {
    await shareLatest(doc('v1'));
    await syncSharedArtifactsForMessage(artifactMessage(doc('v1')), 'user-1');
    await syncSharedArtifactsForMessage(artifactMessage(doc('v1')), 'user-1');
    expect(fake.calls).toHaveLength(1);
  });

  it('ignores an artifact that was never shared', async () => {
    await shareLatest(doc('v1'));
    const other = artifactMessage(doc('v9'), {
      text: `:::artifact{identifier="other" type="text/html" title="Other"}\n\`\`\`\n${doc('v9')}\n\`\`\`\n:::`,
    });
    await syncSharedArtifactsForMessage(other, 'user-1');
    await syncSharedArtifactsForMessage(
      artifactMessage(doc('v9'), { conversationId: 'convo-2' }),
      'user-1',
    );
    expect(fake.calls).toHaveLength(1);
  });

  it('keeps the previous hash when artifactd refuses, so the next save retries', async () => {
    await shareLatest(doc('v1'));
    fake.failNext();
    await expect(
      syncSharedArtifactsForMessage(artifactMessage(doc('v2')), 'user-1'),
    ).resolves.toEqual([]);
    expect(fake.calls).toHaveLength(1);
    expect(store.__docs()[0].lastContentHash).toBe(contentHash('text/html', doc('v1')));

    await syncSharedArtifactsForMessage(artifactMessage(doc('v2')), 'user-1');
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].parts.find((part) => part.name === 'f0').content).toBe(doc('v2'));
  });

  it('fires off the save path and never throws into saveMessage', async () => {
    await shareLatest(doc('v1'));
    store.getSharesForConversation.mockRejectedValueOnce(new Error('mongo down'));
    const methods = {
      saveMessage: jest.fn(async () => artifactMessage(doc('v2'))),
      updateMessage: jest.fn(async () => ({ messageId: 'msg-1', conversationId: 'convo-1' })),
    };
    installShareUpdates(methods, methods);
    await expect(
      methods.saveMessage({ userId: 'user-1' }, { messageId: 'msg-1' }),
    ).resolves.toEqual(artifactMessage(doc('v2')));
    await new Promise((resolve) => setTimeout(resolve, 20));

    fake.failNext();
    store.getSharesForConversation.mockRejectedValueOnce(new Error('mongo down'));
    await expect(
      syncSharedArtifactsForMessage(artifactMessage(doc('v3')), 'user-1'),
    ).resolves.toEqual([]);
  });

  it('follows an edit made through updateMessage too', async () => {
    await shareLatest(doc('v1'));
    const sharedId = fake.calls[0].meta.id;
    const methods = {
      saveMessage: jest.fn(async () => undefined),
      updateMessage: jest.fn(async () => ({
        messageId: 'msg-1',
        conversationId: 'convo-1',
        text: 'ignored',
      })),
    };
    installShareUpdates(methods, methods);
    await methods.updateMessage('user-1', {
      messageId: 'msg-1',
      content: [{ type: 'text', text: artifactMessage(doc('v2')).text }],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].meta.id).toBe(sharedId);
    expect(fake.calls[1].parts.find((part) => part.name === 'f0').content).toBe(doc('v2'));
  });

  it('ignores an updateMessage that carries no message body', async () => {
    await shareLatest(doc('v1'));
    const methods = {
      saveMessage: jest.fn(async () => undefined),
      updateMessage: jest.fn(async () => ({
        messageId: 'msg-1',
        conversationId: 'convo-1',
        feedback: { rating: 'thumbsUp' },
      })),
    };
    installShareUpdates(methods, methods);
    await methods.updateMessage('user-1', { messageId: 'msg-1', feedback: { rating: 'thumbsUp' } });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fake.calls).toHaveLength(1);
  });

  it('publishes once when two saves of the same edit race', async () => {
    await shareLatest(doc('v1'));
    const message = artifactMessage(doc('v2'));
    await Promise.all([
      syncSharedArtifactsForMessage(message, 'user-1'),
      syncSharedArtifactsForMessage(message, 'user-1'),
    ]);
    expect(fake.calls).toHaveLength(2);
  });

  it('recordShare swallows a store failure: the publish already succeeded', async () => {
    store.recordShare.mockRejectedValueOnce(new Error('mongo down'));
    await expect(
      recordShare({
        artifactdId: 'lc-demo-convo1',
        conversationId: 'convo-1',
        identifier: 'demo',
        user: 'user-1',
        title: 'Demo',
        type: 'text/html',
        content: doc('v1'),
        version: 1,
      }),
    ).resolves.toBeNull();
  });
});
