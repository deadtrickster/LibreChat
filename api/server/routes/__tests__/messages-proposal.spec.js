const express = require('express');
const request = require('supertest');

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  prepareToolCallPreviews: jest.fn(() => (messages) => Promise.resolve(messages)),
  createToolCallPartHandler: jest.fn(() => (_req, res) => res.status(404).end()),
  createSubagentAttachmentCallsHandler: jest.fn(() => (_req, res) => res.status(404).end()),
  rejectToolCallPreviewWrites: (_req, _res, next) => next(),
  withMessageToolCallPreviews: (_req, message) => message,
  countTokens: jest.fn().mockResolvedValue(2),
  createPrivateTextView: jest.fn(() => (_req, _res, next) => next()),
  createContentFilter: jest.fn(() => (_req, _res, next) => next()),
  sendFeedbackScore: jest.fn().mockResolvedValue(undefined),
  mergeQuotedTextForCount: jest.fn((text) => text),
  assertStoredMessageMutationAllowed: jest.fn(),
  assertChatMutationAllowed: jest.fn(),
  assertStoredMessageBranchAllowed: jest.fn(),
  mergeUserSubmittedPaths: (...lists) => [...new Set(lists.flat().filter(Boolean))],
  mergeUserSubmittedMessageFieldPaths: (...lists) => lists.flat().filter(Boolean),
  isContentFilterError: jest.fn(() => false),
  CHILD_THREAD_READ_ONLY_ERROR: 'Child thread is view-only.',
  isSubagentThreadWriteBlocked: jest.fn().mockResolvedValue(false),
  requireFeedbackEnabled: (_req, _res, next) => next(),
  applyForcedRetention: jest.fn(),
}));

jest.mock('~/server/services/Config', () => ({ getAppConfig: jest.fn() }));
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () => ({
  isThreadActiveForOwner: jest.fn().mockReturnValue(false),
}));

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('~/models', () => ({
  getConvo: jest.fn().mockResolvedValue(null),
  saveConvo: jest.fn(),
  saveMessage: jest.fn(),
  getMessages: jest.fn(),
  updateMessage: jest.fn(),
  stampForcedRetention: jest.fn(),
}));

jest.mock('~/server/services/Artifacts/update', () => ({
  findAllArtifacts: jest.fn(),
  replaceArtifactContent: jest.fn(),
}));

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, res, next) => next(),
  validateMessageReq: (req, res, next) => next(),
  configMiddleware: (req, res, next) => next(),
  sendValidationResponse: jest.fn(),
  prepareMessageRequestValidation: jest.fn(),
}));

jest.mock('~/server/services/Collab', () => ({
  enabled: jest.fn(() => false),
  resolveAccess: jest.fn(),
  getAuthorIds: (convo) => convo.collabAuthors ?? [],
  sharedHistoryFilter: (filter, authorIds) => ({ ...filter, user: { $in: authorIds } }),
}));
const Collab = require('~/server/services/Collab');

const FENCE = '```proposal kind=commit id=p1\nFix the login redirect\n```';

describe('POST /proposal/:conversationId/:messageId', () => {
  let app;
  const { getMessages, saveMessage } = require('~/models');

  beforeAll(() => {
    const messagesRouter = require('../messages');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: 'user-1' };
      next();
    });
    app.use('/api/messages', messagesRouter);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Collab.enabled.mockReturnValue(false);
    saveMessage.mockImplementation(async (_ctx, params) => ({
      messageId: params.messageId,
      conversationId: params.conversationId,
      metadata: params.metadata,
    }));
  });

  const message = (extra = {}) => ({
    messageId: 'message-1',
    conversationId: 'conversation-1',
    user: 'author-1',
    text: '',
    content: [{ type: 'text', text: 'Here:\n\n' + FENCE }],
    ...extra,
  });

  it('appends v2 under metadata.proposals and keeps other metadata and the author', async () => {
    getMessages.mockResolvedValue([message({ metadata: { other: 1 } })]);
    const response = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p1', kind: 'commit', version: 2, text: 'Keep the return path' });
    expect(response.status).toBe(200);
    const [, params, options] = saveMessage.mock.calls[0];
    expect(params.user).toBe('author-1');
    expect(params.metadata).toEqual({
      other: 1,
      proposals: { p1: { kind: 'commit', versions: ['Keep the return path'] } },
    });
    expect(options.context).toContain('proposal');
    expect(response.body.proposal).toEqual({ kind: 'commit', versions: ['Keep the return path'] });
  });

  it('answers 409 for a version that is not the next one', async () => {
    getMessages.mockResolvedValue([
      message({ metadata: { proposals: { p1: { versions: ['v2'] } } } }),
    ]);
    const response = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p1', version: 2, text: 'again' });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: 'version_conflict', latest: 2 });
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('appends a restore as a copy at the next version (S12)', async () => {
    getMessages.mockResolvedValue([
      message({ metadata: { proposals: { p1: { kind: 'commit', versions: ['v2'] } } } }),
    ]);
    const response = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p1', kind: 'commit', version: 3, text: 'Fix the login redirect' });
    expect(response.status).toBe(200);
    expect(saveMessage.mock.calls[0][1].metadata.proposals.p1).toEqual({
      kind: 'commit',
      versions: ['v2', 'Fix the login redirect'],
    });
  });

  it('refuses a body without text', async () => {
    getMessages.mockResolvedValue([message()]);
    const response = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p1', version: 2 });
    expect(response.status).toBe(400);
  });

  it('answers 409 when the message has no proposal with that id', async () => {
    getMessages.mockResolvedValue([message()]);
    const response = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p2', version: 2, text: 'x' });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: 'no_proposal' });
  });

  it('finds the fence in message text and refuses a bad id', async () => {
    getMessages.mockResolvedValue([message({ content: undefined, text: FENCE })]);
    const ok = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p1', version: 2, text: 'x' });
    expect(ok.status).toBe(200);
    const bad = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: '../p1', version: 2, text: 'x' });
    expect(bad.status).toBe(400);
  });

  it('answers 404 for a message the caller cannot reach', async () => {
    getMessages.mockResolvedValue([]);
    const response = await request(app)
      .post('/api/messages/proposal/conversation-1/message-1')
      .send({ id: 'p1', version: 2, text: 'x' });
    expect(response.status).toBe(404);
  });
});
