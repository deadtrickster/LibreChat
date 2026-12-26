const express = require('express');
const request = require('supertest');

const MXFILE =
  '<mxfile host="app.diagrams.net"><diagram id="d1"><mxGraphModel><root><mxCell id="0" /></root></mxGraphModel></diagram></mxfile>';
const EDITED =
  '<mxfile host="app.diagrams.net"><diagram id="d1"><mxGraphModel><root><mxCell id="2" value="New" /></root></mxGraphModel></diagram></mxfile>';
const fence = (xml) => '```drawio\n' + xml + '\n```';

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

describe('POST /drawio/:conversationId/:messageId', () => {
  let app;
  const { getMessages, saveMessage } = require('~/models');
  const { assertStoredMessageMutationAllowed } = require('@librechat/api');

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
      text: params.text,
      content: params.content,
    }));
  });

  it('writes the edited diagram back into the message text and keeps its author', async () => {
    getMessages.mockResolvedValue([
      {
        messageId: 'message-1',
        conversationId: 'conversation-1',
        user: 'author-1',
        text: 'Here it is:\n\n' + fence(MXFILE),
        content: [{ type: 'text', text: 'Here it is:\n\n' + fence(MXFILE) }],
      },
    ]);

    const response = await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    expect(response.status).toBe(200);
    expect(saveMessage).toHaveBeenCalledTimes(1);
    const [ctx, params] = saveMessage.mock.calls[0];
    expect(ctx.userId).toBe('user-1');
    expect(params.user).toBe('author-1');
    expect(params.content[0].text).toBe('Here it is:\n\n' + fence(EDITED));
    expect(params.text).toBe('Here it is:\n\n' + fence(EDITED));
    expect(response.body).toMatchObject({
      conversationId: 'conversation-1',
      messageId: 'message-1',
    });
    expect(response.body.content[0].text).toContain(EDITED);
  });

  it('writes into message text when the message has no content parts', async () => {
    getMessages.mockResolvedValue([
      { messageId: 'message-1', conversationId: 'conversation-1', text: fence(MXFILE) },
    ]);

    const response = await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    expect(response.status).toBe(200);
    expect(saveMessage.mock.calls[0][1].text).toBe(fence(EDITED));
  });

  it('filters the text it is about to store', async () => {
    getMessages.mockResolvedValue([
      { messageId: 'message-1', conversationId: 'conversation-1', text: fence(MXFILE) },
    ]);

    await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    expect(assertStoredMessageMutationAllowed).toHaveBeenCalled();
  });

  it('answers 400 for a document that is not a draw.io diagram', async () => {
    getMessages.mockResolvedValue([
      { messageId: 'message-1', conversationId: 'conversation-1', text: fence(MXFILE) },
    ]);

    const response = await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: '<svg/>', previous: MXFILE });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ type: 'invalid_xml', error: 'invalid_xml' });
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('answers 409 when the message holds no diagram to replace', async () => {
    getMessages.mockResolvedValue([
      { messageId: 'message-1', conversationId: 'conversation-1', text: 'just words' },
    ]);

    const response = await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ error: 'no_fence' });
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('answers 404 for a message the caller cannot reach', async () => {
    getMessages.mockResolvedValue([]);
    Collab.enabled.mockReturnValue(true);
    Collab.resolveAccess.mockResolvedValue({ role: null, shared: false });

    const response = await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    expect(response.status).toBe(404);
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('lets a participant of a shared chat edit another author’s diagram', async () => {
    getMessages.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        messageId: 'message-1',
        conversationId: 'conversation-1',
        user: 'owner-1',
        text: fence(MXFILE),
      },
    ]);
    Collab.enabled.mockReturnValue(true);
    Collab.resolveAccess.mockResolvedValue({
      role: 'member',
      shared: true,
      ownerConvo: { collabAuthors: ['owner-1', 'member-1'] },
    });

    const response = await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    expect(response.status).toBe(200);
    const [, params] = saveMessage.mock.calls[0];
    expect(params.user).toBe('owner-1');
    expect(params.text).toBe(fence(EDITED));
  });

  it('saves through saveMessage so a shared chat publishes the new diagram', async () => {
    getMessages.mockResolvedValue([
      { messageId: 'message-1', conversationId: 'conversation-1', text: fence(MXFILE) },
    ]);

    await request(app)
      .post('/api/messages/drawio/conversation-1/message-1')
      .send({ xml: EDITED, previous: MXFILE });

    const [, params, options] = saveMessage.mock.calls[0];
    expect(params.messageId).toBe('message-1');
    expect(params.conversationId).toBe('conversation-1');
    expect(options.context).toContain('drawio');
  });
});
