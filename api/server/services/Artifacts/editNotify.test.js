jest.mock('mongoose', () => ({
  models: {
    Conversation: { findOne: jest.fn() },
  },
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

jest.mock('@librechat/api', () => ({
  fetchLetibotSessions: jest.fn(),
  generateShortLivedToken: jest.fn(() => 'short-jwt'),
  isLetibotEndpoint: (definition) => definition?.letibotPairing === true,
}));

jest.mock('~/models', () => ({
  getMessages: jest.fn(),
  getUserKeyValues: jest.fn(),
}));

const mongoose = require('mongoose');
const { fetchLetibotSessions, generateShortLivedToken } = require('@librechat/api');
const { getMessages } = require('~/models');
const {
  handleArtifactEdited,
  handleArtifactEditCheck,
  editPromptText,
  parseSeat,
  equalSecret,
  modelAliases,
} = require('./editNotify');

const Conversation = mongoose.models.Conversation;

function convoQuery(result) {
  return {
    sort: jest.fn(() => ({ lean: jest.fn(async () => result) })),
    lean: jest.fn(async () => result),
  };
}

const APP_CONFIG = {
  endpoints: {
    custom: [{ name: 'letibot', letibotPairing: true }],
  },
};

const EDIT = {
  artifact_id: 'note',
  version: 2,
  base_version: 1,
  file: 'note.md',
  title: 'Note',
  diff: '--- a/note.md\n+++ b/note.md\n@@ -1 +1 @@\n-old\n+new',
  diff_truncated: false,
  url: 'https://chat.example/artifacts/a/note',
  origin: { kind: 'letibot', seat: 'box1/s-123' },
};

const SESSION = {
  id: 's-123',
  title: 'Live',
  model_id: 'Live@box1',
  host: 'local',
  remote_control: true,
};

const CONVO = {
  conversationId: 'c1',
  user: 'op1',
  endpoint: 'letibot',
  endpointType: 'custom',
  model: 'Live@box1',
};

function deps(over = {}) {
  return {
    operatorUserId: 'op1',
    uuid: () => 'uuid-1',
    fetchImpl: jest.fn(async () => ({ ok: true, status: 200, text: async () => '{}' })),
    getMessages: jest.fn(async () => [{ messageId: 'm-prev' }]),
    generateShortLivedToken: jest.fn(() => 'short-jwt'),
    internalBase: 'http://internal.test',
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchLetibotSessions.mockResolvedValue({ ok: true, sessions: [SESSION] });
  getMessages.mockResolvedValue([{ messageId: 'm-prev' }]);
  generateShortLivedToken.mockReturnValue('short-jwt');
  Conversation.findOne.mockImplementation(() => convoQuery(CONVO));
});

describe('edit check', () => {
  it('reports a remote-controlled session with a bound chat', async () => {
    const out = await handleArtifactEditCheck(
      { origin: { kind: 'letibot', seat: 'box1/s-123' } },
      { appConfig: APP_CONFIG, deps: deps() },
    );
    expect(out).toEqual({ bound: true, remote_control: true, session: 's-123' });
  });

  it('reports remote_control false for a session that is not exposed', async () => {
    fetchLetibotSessions.mockResolvedValue({
      ok: true,
      sessions: [{ ...SESSION, remote_control: false }],
    });
    const out = await handleArtifactEditCheck(
      { origin: { kind: 'letibot', seat: 'box1/s-123' } },
      { appConfig: APP_CONFIG, deps: deps() },
    );
    expect(out).toEqual({ bound: true, remote_control: false, session: 's-123' });
  });

  it('reports bound false when no chat follows the session', async () => {
    Conversation.findOne.mockImplementation(() => convoQuery(null));
    const out = await handleArtifactEditCheck(
      { origin: { kind: 'letibot', seat: 'box1/s-123' } },
      { appConfig: APP_CONFIG, deps: deps() },
    );
    expect(out).toEqual({ bound: false, remote_control: true, session: 's-123' });
  });

  it('reports a head-api failure instead of guessing', async () => {
    fetchLetibotSessions.mockResolvedValue({
      ok: false,
      status: 502,
      error: { code: 'unreachable', message: 'letibot head-api is unreachable' },
    });
    const out = await handleArtifactEditCheck(
      { origin: { kind: 'letibot', seat: 'box1/s-123' } },
      { appConfig: APP_CONFIG, deps: deps() },
    );
    expect(out.bound).toBe(false);
    expect(out.remote_control).toBe(false);
    expect(out.error).toBe('letibot head-api is unreachable');
  });

  it('does not ask the letibot question for other origins', async () => {
    const out = await handleArtifactEditCheck(
      { origin: { kind: 'librechat', conversation_id: 'c1', user: 'u1' } },
      { appConfig: APP_CONFIG, deps: deps() },
    );
    expect(out).toEqual({ bound: true, remote_control: true, session: '' });
    expect(fetchLetibotSessions).not.toHaveBeenCalled();
  });
});

describe('letibot edit callback', () => {
  it('skips a session that is not remote-controlled', async () => {
    fetchLetibotSessions.mockResolvedValue({
      ok: true,
      sessions: [{ ...SESSION, remote_control: false }],
    });
    const out = await handleArtifactEdited(EDIT, { appConfig: APP_CONFIG, deps: deps() });
    expect(out).toEqual({ notified: false, skipped: 'session is not remote-controlled' });
  });

  it('skips when remote-controlled but no chat is bound', async () => {
    Conversation.findOne.mockImplementation(() => convoQuery(null));
    const out = await handleArtifactEdited(EDIT, { appConfig: APP_CONFIG, deps: deps() });
    expect(out).toEqual({ notified: false, skipped: 'no chat bound to session' });
  });

  it('sends the edit line as the operator prompt through the chat route', async () => {
    const d = deps();
    const out = await handleArtifactEdited(EDIT, { appConfig: APP_CONFIG, deps: d });
    expect(out).toEqual({ notified: true, conversation_id: 'c1' });
    expect(d.fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = d.fetchImpl.mock.calls[0];
    expect(url).toBe('http://internal.test/api/agents/chat/letibot');
    expect(init.headers.authorization).toBe('Bearer short-jwt');
    expect(init.headers['x-librechat-generation-protocol']).toBe('2');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      conversationId: 'c1',
      parentMessageId: 'm-prev',
      endpoint: 'letibot',
      endpointType: 'custom',
      model: 'Live@box1',
      sender: 'User',
      isCreatedByUser: true,
      generationProtocolVersion: 2,
      messageId: 'uuid-1',
      clientRequestId: 'uuid-1',
    });
    expect(body.text).toContain('edited artifact note: Note v1 -> v2');
    expect(body.text).toContain('-old\n+new');
  });

  it('reports a chat start failure as an error, not a notification', async () => {
    const d = deps({
      fetchImpl: jest.fn(async () => ({ ok: false, status: 429, text: async () => 'busy' })),
    });
    const out = await handleArtifactEdited(EDIT, { appConfig: APP_CONFIG, deps: d });
    expect(out.notified).toBe(false);
    expect(out.error).toContain('chat start failed (429)');
  });
});

describe('librechat edit callback', () => {
  const origin = { kind: 'librechat', conversation_id: 'c1', user: 'u1' };

  it('sends the edit line to the originating agents conversation', async () => {
    const agentsConvo = {
      conversationId: 'c1',
      user: 'u1',
      endpoint: 'agents',
      model: 'agent-1',
    };
    Conversation.findOne.mockImplementation(() => convoQuery(agentsConvo));
    const d = deps();
    const out = await handleArtifactEdited({ ...EDIT, origin }, { deps: d });
    expect(out).toEqual({ notified: true, conversation_id: 'c1' });
    const [url, init] = d.fetchImpl.mock.calls[0];
    expect(url).toBe('http://internal.test/api/agents/chat/agents');
    const body = JSON.parse(init.body);
    expect(body.endpointType).toBe('agents');
    expect(body.model).toBe('agent-1');
  });

  it('skips when the originating conversation is gone', async () => {
    Conversation.findOne.mockImplementation(() => convoQuery(null));
    const out = await handleArtifactEdited({ ...EDIT, origin }, { deps: deps() });
    expect(out).toEqual({ notified: false, skipped: 'no such conversation' });
  });
});

describe('helpers', () => {
  it('splits a seat into box and session', () => {
    expect(parseSeat('box1/s-123')).toEqual({ box: 'box1', session: 's-123' });
    expect(parseSeat('s-123')).toEqual({ box: '', session: 's-123' });
  });

  it('builds aliases for a renamed session model', () => {
    const aliases = modelAliases({ modelId: 'Live@box1', sessionId: 's-0123456789abcdef' });
    expect(aliases).toContain('Live@box1');
    expect(aliases).toContain('s-0123456789abcdef');
    expect(aliases).toContain('…3456789abcdef@box1'.replace('3456789abcdef', '89abcdef'));
  });

  it('writes artifact id, versions, link and diff into the prompt', () => {
    const text = editPromptText({ ...EDIT, diff_truncated: true });
    expect(text).toContain('edited artifact note: Note v1 -> v2');
    expect(text).toContain('file: note.md');
    expect(text).toContain('url: https://chat.example/artifacts/a/note');
    expect(text).toContain('(diff truncated)');
  });

  it('compares the callback token in constant time', () => {
    expect(equalSecret('tok', 'tok')).toBe(true);
    expect(equalSecret('tok', 'other')).toBe(false);
    expect(equalSecret('', '')).toBe(false);
  });
});
