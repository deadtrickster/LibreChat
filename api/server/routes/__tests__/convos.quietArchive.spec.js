const express = require('express');
const request = require('supertest');

jest.mock('~/server/services/Config/app', () => ({ getAppConfig: jest.fn() }));
const MOCKS = '../__test-utils__/convos-route-mocks';

jest.mock('~/server/services/Integrations', () => ({ service: null }));
jest.mock('../imports', () => ({
  status: jest.fn(),
  upload: jest.fn(),
  inspect: jest.fn(),
  update: jest.fn(),
}));
jest.mock('~/server/services/Endpoints/agents/titles', () => require('~/test/helpers/titleTasks'));
jest.mock('@librechat/agents', () => require(MOCKS).agents());
jest.mock('@librechat/api', () =>
  require(MOCKS).api({
    createContentFilter: jest.fn(() => (req, res, next) => next()),
    extractStoredMessageContent: jest.fn((input) => [input]),
    inspectContent: jest.fn(() => null),
    extractConversationTitleContent: jest.fn(() => []),
    contentFilterBlockResponse: jest.fn(),
    isContentFilterError: jest.fn((error) => error?.code === 'content_filter_block'),
  }),
);
jest.mock('@librechat/data-schemas', () => require(MOCKS).dataSchemas());
jest.mock('librechat-data-provider', () => require(MOCKS).dataProvider());
jest.mock('~/models', () => require(MOCKS).sharedModels());
jest.mock('~/server/services/Config', () => require(MOCKS).appConfig());
jest.mock('~/server/middleware/requireJwtAuth', () => require(MOCKS).requireJwtAuth());
jest.mock('~/server/middleware', () => require(MOCKS).middlewarePassthrough());
jest.mock('~/server/utils/import/fork', () => require(MOCKS).forkUtils());
jest.mock('~/server/utils/import', () => require(MOCKS).importUtils());
jest.mock('~/cache/getLogStores', () => require(MOCKS).logStores());
jest.mock('~/server/routes/files/multer', () => require(MOCKS).multerSetup());
jest.mock('multer', () => require(MOCKS).multerLib());
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () =>
  require(MOCKS).subagentThreadStore(),
);
jest.mock('~/server/services/Endpoints/agents/backgroundCompletion', () => ({
  pendingBackgroundToolCompletions: { list: jest.fn() },
}));

/** The list route archives single-question chats on the server, lazily, when the user asked it. */
describe('GET /api/convos quiet-chat archival', () => {
  let app;
  let archiveDays;
  const { getConvosByCursor, archiveQuietConvos } = require('~/models');

  beforeAll(() => {
    const convosRouter = require('../convos');
    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.user = { id: 'test-user-123', role: 'USER' };
      if (archiveDays != null) {
        req.user.personalization = { quietChatArchiveDays: archiveDays };
      }
      req.config = {};
      next();
    });
    app.use('/api/convos', convosRouter);
  });

  beforeEach(() => {
    archiveDays = 0;
    getConvosByCursor.mockResolvedValue({ conversations: [], nextCursor: null });
    archiveQuietConvos.mockResolvedValue({ archivedCount: 0 });
  });

  it('archives before listing when the user asked for a window', async () => {
    archiveDays = 7;

    const response = await request(app).get('/api/convos');

    expect(response.status).toBe(200);
    expect(archiveQuietConvos).toHaveBeenCalledWith('test-user-123', 7);
    expect(archiveQuietConvos.mock.invocationCallOrder[0]).toBeLessThan(
      getConvosByCursor.mock.invocationCallOrder[0],
    );
  });

  it('does not archive when the window is 0', async () => {
    archiveDays = 0;

    const response = await request(app).get('/api/convos');

    expect(response.status).toBe(200);
    expect(archiveQuietConvos).not.toHaveBeenCalled();
  });

  it('lists anyway when the archive sweep throws', async () => {
    archiveDays = 7;
    archiveQuietConvos.mockRejectedValue(new Error('archive failed'));

    const response = await request(app).get('/api/convos');

    expect(response.status).toBe(200);
    expect(getConvosByCursor).toHaveBeenCalledWith(
      'test-user-123',
      expect.objectContaining({ limit: 25 }),
    );
  });
});
