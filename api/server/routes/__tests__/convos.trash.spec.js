const express = require('express');
const request = require('supertest');

const MOCKS = '../__test-utils__/convos-route-mocks';
jest.mock('~/server/services/Config/app', () => ({ getAppConfig: jest.fn() }));
const { generationJobManager, resetCheckpointRows } = require(MOCKS);

const priorRetention = process.env.TRASH_RETENTION_DAYS;

jest.mock('@librechat/agents', () => require(MOCKS).agents());
jest.mock('@librechat/api', () =>
  require(MOCKS).api({
    createContentFilter: jest.fn(() => (_req, _res, next) => next()),
    extractStoredMessageContent: jest.fn((input) => [input]),
    inspectContent: jest.fn(() => null),
    extractConversationTitleContent: jest.fn(() => []),
    contentFilterBlockResponse: jest.fn(),
    isContentFilterError: jest.fn(() => false),
  }),
);
jest.mock('@librechat/data-schemas', () => require(MOCKS).dataSchemas());
jest.mock('librechat-data-provider', () => require(MOCKS).dataProvider());
jest.mock('~/models', () => ({
  ...require(MOCKS).sharedModels(),
  trashConvos: jest.fn(),
  restoreConvos: jest.fn(),
  getTrashedConvos: jest.fn(),
  getTrashedConvoIds: jest.fn(),
}));
jest.mock('~/server/services/Config', () => require(MOCKS).appConfig());
jest.mock('~/server/middleware/requireJwtAuth', () => require(MOCKS).requireJwtAuth());
jest.mock('~/server/middleware', () => require(MOCKS).middlewarePassthrough());
jest.mock('~/server/utils/import/fork', () => require(MOCKS).forkUtils());
jest.mock('~/server/utils/import', () => require(MOCKS).importUtils());
jest.mock('~/cache/getLogStores', () => require(MOCKS).logStores());
jest.mock('~/server/routes/files/multer', () => require(MOCKS).multerSetup());
jest.mock('multer', () => require(MOCKS).multerLib());
jest.mock('~/server/services/Endpoints/azureAssistants', () => require(MOCKS).assistantEndpoint());
jest.mock('~/server/services/Endpoints/assistants', () => require(MOCKS).assistantEndpoint());
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () =>
  require(MOCKS).subagentThreadStore(),
);
jest.mock('~/server/services/Endpoints/agents/backgroundCompletion', () => ({
  pendingBackgroundToolCompletions: { list: jest.fn() },
}));
/* The Assistant service lives on another branch; the trash asks it which chat is pinned. */
jest.mock('~/server/services/Trash', () => ({
  ...jest.requireActual('~/server/services/Trash'),
  isUndeletable: jest.fn(),
  undeletableIds: jest.fn(),
}));

describe('chat trash routes', () => {
  let app;
  const db = require('~/models');
  const {
    deleteAllSharedLinksWithCleanup,
    deleteConvoSharedLinksWithCleanup,
  } = require('@librechat/api');
  const Trash = require('~/server/services/Trash');
  const pinAssistant = (id) => {
    Trash.isUndeletable.mockImplementation(async (_user, conversationId) => conversationId === id);
    Trash.undeletableIds.mockResolvedValue(id ? [id] : []);
  };

  beforeAll(() => {
    const router = require('../convos');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: 'user-1', role: 'USER' };
      req.config = {};
      next();
    });
    app.use('/api/convos', router);
  });

  afterAll(() => {
    if (priorRetention == null) delete process.env.TRASH_RETENTION_DAYS;
    else process.env.TRASH_RETENTION_DAYS = priorRetention;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.TRASH_RETENTION_DAYS = '30';
    generationJobManager.getCleanupJob.mockResolvedValue(null);
    generationJobManager.abortJob.mockResolvedValue({ success: true });
    generationJobManager.getCleanupBlockingJobIdsForUser.mockResolvedValue([]);
    generationJobManager.getCleanupBlockingJobIdsForConversations.mockResolvedValue([]);
    resetCheckpointRows();
    pinAssistant(null);
    db.deleteConvos.mockResolvedValue({
      acknowledged: true,
      deletedCount: 1,
      conversationIds: ['c1'],
    });
    db.deleteToolCalls.mockResolvedValue({});
    deleteConvoSharedLinksWithCleanup.mockResolvedValue({});
    deleteAllSharedLinksWithCleanup.mockResolvedValue({});
  });

  it('moves a deleted chat to the trash and destroys nothing', async () => {
    db.trashConvos.mockResolvedValue({ trashedCount: 1, conversationIds: ['c1'] });
    const res = await request(app)
      .delete('/api/convos')
      .send({ arg: { conversationId: 'c1', source: 'button' } });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      acknowledged: true,
      deletedCount: 1,
      conversationIds: ['c1'],
      trashed: true,
    });
    expect(db.trashConvos).toHaveBeenCalledWith('user-1', { conversationIds: ['c1'] });
    expect(db.deleteConvos).not.toHaveBeenCalled();
    expect(db.deleteMessages).not.toHaveBeenCalled();
    expect(deleteConvoSharedLinksWithCleanup).not.toHaveBeenCalled();
  });

  it('deletes at once when TRASH_RETENTION_DAYS is 0', async () => {
    process.env.TRASH_RETENTION_DAYS = '0';
    const res = await request(app)
      .delete('/api/convos')
      .send({ arg: { conversationId: 'c1', source: 'button' } });
    expect(res.status).toBe(201);
    expect(db.trashConvos).not.toHaveBeenCalled();
    expect(db.deleteConvos).toHaveBeenCalledWith(
      'user-1',
      { conversationId: 'c1' },
      expect.objectContaining({ allowEmpty: true }),
    );
    expect(deleteConvoSharedLinksWithCleanup).toHaveBeenCalledWith('user-1', 'c1');
  });

  it('deletes a provider-thread chat at once, since local rows cannot restore it', async () => {
    const threads = { delete: jest.fn().mockResolvedValue({ deleted: true }) };
    require('~/server/services/Endpoints/assistants').initializeClient.mockResolvedValue({
      openai: { beta: { threads } },
    });
    const res = await request(app)
      .delete('/api/convos')
      .send({ arg: { conversationId: 'c1', endpoint: 'assistants', thread_id: 't1' } });
    expect(res.status).toBe(201);
    expect(db.trashConvos).not.toHaveBeenCalled();
    expect(threads.delete).toHaveBeenCalledWith('t1');
    expect(db.deleteConvos).toHaveBeenCalled();
  });

  it('refuses to delete or trash the pinned Assistant chat', async () => {
    pinAssistant('assistant-chat');
    const res = await request(app)
      .delete('/api/convos')
      .send({ arg: { conversationId: 'assistant-chat', source: 'button' } });
    expect(res.status).toBe(409);
    expect(db.trashConvos).not.toHaveBeenCalled();
    expect(db.deleteConvos).not.toHaveBeenCalled();
  });

  it('moves every chat to the trash on delete-all, keeping the Assistant chat', async () => {
    pinAssistant('assistant-chat');
    db.trashConvos.mockResolvedValue({ trashedCount: 2, conversationIds: ['a', 'b'] });
    const res = await request(app).delete('/api/convos/all');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ deletedCount: 2, conversationIds: ['a', 'b'], trashed: true });
    expect(db.trashConvos).toHaveBeenCalledWith(
      'user-1',
      { all: true },
      { exclude: ['assistant-chat'] },
    );
    expect(db.deleteConvos).not.toHaveBeenCalled();
    expect(deleteAllSharedLinksWithCleanup).not.toHaveBeenCalled();
  });

  it('lists the trash with each chat’s purge date', async () => {
    const trashedAt = new Date('2026-12-01T00:00:00Z');
    db.getTrashedConvos.mockResolvedValue([{ conversationId: 'c1', title: 'One', trashedAt }]);
    const res = await request(app).get('/api/convos/trash');
    expect(res.status).toBe(200);
    expect(res.body.retentionDays).toBe(30);
    expect(res.body.conversations).toEqual([
      {
        conversationId: 'c1',
        title: 'One',
        trashedAt: trashedAt.toISOString(),
        purgeAt: '2026-12-31T00:00:00.000Z',
      },
    ]);
  });

  it('restores the listed chats and validates the body', async () => {
    db.restoreConvos.mockResolvedValue({ restoredCount: 1, conversationIds: ['c1'] });
    const ok = await request(app)
      .post('/api/convos/trash/restore')
      .send({ conversationIds: ['c1', 'c1'] });
    expect(ok.status).toBe(200);
    expect(db.restoreConvos).toHaveBeenCalledWith('user-1', ['c1']);

    for (const body of [{}, { conversationIds: [] }, { conversationIds: [1] }]) {
      const bad = await request(app).post('/api/convos/trash/restore').send(body);
      expect(bad.status).toBe(400);
    }
    expect(db.restoreConvos).toHaveBeenCalledTimes(1);
  });

  it('deletes forever only chats that are in the trash, through the full delete path', async () => {
    db.getTrashedConvoIds.mockResolvedValue(['c1']);
    const res = await request(app)
      .delete('/api/convos/trash')
      .send({ conversationIds: ['c1', 'live-chat'] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deletedCount: 1, conversationIds: ['c1'] });
    expect(db.getTrashedConvoIds).toHaveBeenCalledWith('user-1', ['c1', 'live-chat']);
    expect(db.deleteConvos).toHaveBeenCalledWith(
      'user-1',
      { conversationId: 'c1' },
      expect.any(Object),
    );
    expect(JSON.stringify(db.deleteConvos.mock.calls)).not.toContain('live-chat');
    expect(db.deleteToolCalls).toHaveBeenCalledWith('user-1', 'c1');
    expect(deleteConvoSharedLinksWithCleanup).toHaveBeenCalledWith('user-1', 'c1');
  });

  it('empties the whole trash', async () => {
    db.getTrashedConvoIds.mockResolvedValue(['c1', 'c2']);
    db.deleteConvos.mockImplementation(async (_user, filter) => ({
      acknowledged: true,
      deletedCount: 1,
      conversationIds: [filter.conversationId],
    }));
    const res = await request(app).delete('/api/convos/trash/all');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deletedCount: 2, conversationIds: ['c1', 'c2'] });
    expect(db.getTrashedConvoIds).toHaveBeenCalledWith('user-1', undefined);
    const roots = db.deleteConvos.mock.calls
      .map(([, filter]) => filter.conversationId)
      .filter((id) => typeof id === 'string');
    expect([...new Set(roots)].sort()).toEqual(['c1', 'c2']);
  });
});
