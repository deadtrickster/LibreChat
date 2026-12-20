import type { Response } from 'express';
import type { ServerRequest } from '~/types';
import { createListConversationsHandler } from './list';

interface MockResponse extends Partial<Response> {
  statusCode: number;
  body?: object;
  status: jest.Mock;
  json: jest.Mock;
}

function createResponse(): MockResponse {
  const response: MockResponse = {
    statusCode: 200,
    status: jest.fn((statusCode: number) => {
      response.statusCode = statusCode;
      return response;
    }),
    json: jest.fn((body: object) => {
      response.body = body;
      return response;
    }),
  };
  return response;
}

const createRequest = (query: Record<string, unknown>, user?: object): ServerRequest =>
  ({
    query,
    user: user ?? { id: 'user-1' },
  }) as unknown as ServerRequest;

const createDeps = (overrides: Record<string, unknown> = {}) => ({
  getConvosByCursor: jest.fn().mockResolvedValue({ conversations: [], nextCursor: null }),
  refreshConvoImportanceScores: jest.fn().mockResolvedValue({ refreshed: 0, backfilled: 0 }),
  archiveQuietConvos: jest.fn().mockResolvedValue({ archivedCount: 0 }),
  resolveConversationListFilters: jest.fn().mockResolvedValue({ filters: {} }),
  getAppConfig: jest.fn().mockResolvedValue({}),
  ...overrides,
});

describe('createListConversationsHandler', () => {
  it('refreshes scores, archives quiet chats, then lists', async () => {
    const order: string[] = [];
    const deps = createDeps({
      refreshConvoImportanceScores: jest.fn(async () => {
        order.push('refresh');
        return { refreshed: 1, backfilled: 0 };
      }),
      archiveQuietConvos: jest.fn(async () => {
        order.push('archive');
        return { archivedCount: 1 };
      }),
      getConvosByCursor: jest.fn(async () => {
        order.push('list');
        return { conversations: [], nextCursor: null };
      }),
    });
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(
      createRequest(
        { sortBy: 'importance', limit: '30' },
        {
          id: 'user-1',
          personalization: { quietChatArchiveDays: 7 },
        },
      ),
      response as Response,
    );

    expect(order).toEqual(['refresh', 'archive', 'list']);
    expect(deps.archiveQuietConvos).toHaveBeenCalledWith('user-1', 7);
    expect(deps.refreshConvoImportanceScores).toHaveBeenCalledWith('user-1');
    expect(response.statusCode).toBe(200);
  });

  it('forwards the importance sort and page size to the query', async () => {
    const deps = createDeps();
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(
      createRequest({ sortBy: 'importance', sortDirection: 'desc', limit: '30' }),
      response as Response,
    );

    expect(deps.getConvosByCursor).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ sortBy: 'importance', sortDirection: 'desc', limit: 30 }),
    );
  });

  it('does not archive when the quiet-chat window is off', async () => {
    const deps = createDeps();
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(
      createRequest({}, { id: 'user-1', personalization: { quietChatArchiveDays: 0 } }),
      response as Response,
    );

    expect(deps.archiveQuietConvos).not.toHaveBeenCalled();
  });

  it('does not archive when the preference is absent', async () => {
    const deps = createDeps();
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(createRequest({}, { id: 'user-1' }), response as Response);

    expect(deps.archiveQuietConvos).not.toHaveBeenCalled();
  });

  it('still lists when the archive sweep fails', async () => {
    const deps = createDeps({
      archiveQuietConvos: jest.fn().mockRejectedValue(new Error('archive down')),
    });
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(
      createRequest({}, { id: 'user-1', personalization: { quietChatArchiveDays: 7 } }),
      response as Response,
    );

    expect(response.statusCode).toBe(200);
    expect(deps.getConvosByCursor).toHaveBeenCalled();
  });

  it('still lists when the score refresh fails', async () => {
    const deps = createDeps({
      refreshConvoImportanceScores: jest.fn().mockRejectedValue(new Error('refresh down')),
    });
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(createRequest({}), response as Response);

    expect(response.statusCode).toBe(200);
    expect(deps.getConvosByCursor).toHaveBeenCalled();
  });

  it('rejects an invalid project filter before touching the database', async () => {
    const deps = createDeps();
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(createRequest({ projectId: 'nope' }), response as Response);

    expect(response.statusCode).toBe(400);
    expect(deps.getConvosByCursor).not.toHaveBeenCalled();
  });

  it('answers 400 when the list filters are malformed', async () => {
    const deps = createDeps({
      resolveConversationListFilters: jest
        .fn()
        .mockResolvedValue({ filters: {}, error: 'createdAfter must be an ISO 8601 date' }),
    });
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(createRequest({ createdAfter: 'yesterday' }), response as Response);

    expect(response.statusCode).toBe(400);
    expect(deps.getConvosByCursor).not.toHaveBeenCalled();
  });

  it('refuses a request with no authenticated user', async () => {
    const deps = createDeps();
    const handler = createListConversationsHandler(deps as never);
    const response = createResponse();

    await handler(createRequest({}, { id: undefined }), response as Response);

    expect(response.statusCode).toBe(401);
    expect(deps.getConvosByCursor).not.toHaveBeenCalled();
  });
});
