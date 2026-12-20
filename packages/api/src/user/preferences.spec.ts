import type { IUser } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { MAX_QUIET_CHAT_ARCHIVE_DAYS, createUserPreferencesHandler } from './preferences';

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

function createRequest(body: object, authenticated = true): Request & { user?: Partial<IUser> } {
  return {
    body,
    user: authenticated ? { id: 'user-1' } : undefined,
  } as Request & { user?: Partial<IUser> };
}

const createDeps = (
  overrides: Partial<Parameters<typeof createUserPreferencesHandler>[0]> = {},
) => ({
  updateStatefulCodeEnvironment: jest.fn(),
  updateQuietChatArchiveDays: jest.fn(),
  ...overrides,
});

describe('createUserPreferencesHandler', () => {
  it.each(['user', 'agent-user', 'conversation'] as const)(
    'persists the %s stateful workspace default',
    async (statefulCodeEnvironment) => {
      const updateStatefulCodeEnvironment = jest.fn().mockResolvedValue({
        personalization: { statefulCodeEnvironment },
      });
      const handler = createUserPreferencesHandler(createDeps({ updateStatefulCodeEnvironment }));
      const response = createResponse();

      await handler(
        createRequest({ statefulCodeEnvironment }) as Parameters<typeof handler>[0],
        response as Response,
      );

      expect(updateStatefulCodeEnvironment).toHaveBeenCalledWith('user-1', statefulCodeEnvironment);
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        updated: true,
        preferences: { statefulCodeEnvironment },
      });
    },
  );

  it('rejects an invalid stateful workspace default', async () => {
    const deps = createDeps();
    const handler = createUserPreferencesHandler(deps);
    const response = createResponse();

    await handler(
      createRequest({ statefulCodeEnvironment: 'agent' }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(deps.updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(400);
  });

  it('rejects a valid scope excluded by deployment policy', async () => {
    const deps = createDeps();
    const handler = createUserPreferencesHandler(deps);
    const response = createResponse();
    const request = createRequest({ statefulCodeEnvironment: 'conversation' }) as Parameters<
      typeof handler
    >[0];
    request.config = {
      endpoints: {
        agents: {
          statefulCodeSessions: { allowedEnvironments: ['user', 'agent-user'] },
        },
      },
    } as NonNullable<typeof request.config>;

    await handler(request, response as Response);

    expect(deps.updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(403);
  });

  it('requires an authenticated user', async () => {
    const deps = createDeps();
    const handler = createUserPreferencesHandler(deps);
    const response = createResponse();

    await handler(
      createRequest({ statefulCodeEnvironment: 'user' }, false) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(deps.updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(401);
  });

  it('returns not found when the user no longer exists', async () => {
    const updateStatefulCodeEnvironment = jest.fn().mockResolvedValue(null);
    const handler = createUserPreferencesHandler(createDeps({ updateStatefulCodeEnvironment }));
    const response = createResponse();

    await handler(
      createRequest({ statefulCodeEnvironment: 'user' }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(response.statusCode).toBe(404);
  });

  it('persists the quiet-chat archive window on its own', async () => {
    const updateQuietChatArchiveDays = jest.fn().mockResolvedValue({
      personalization: { quietChatArchiveDays: 7 },
    });
    const deps = createDeps({ updateQuietChatArchiveDays });
    const handler = createUserPreferencesHandler(deps);
    const response = createResponse();

    await handler(
      createRequest({ quietChatArchiveDays: 7 }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateQuietChatArchiveDays).toHaveBeenCalledWith('user-1', 7);
    expect(deps.updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      updated: true,
      preferences: { quietChatArchiveDays: 7 },
    });
  });

  it('accepts zero to switch the quiet-chat archive off', async () => {
    const updateQuietChatArchiveDays = jest.fn().mockResolvedValue({
      personalization: { quietChatArchiveDays: 0 },
    });
    const handler = createUserPreferencesHandler(createDeps({ updateQuietChatArchiveDays }));
    const response = createResponse();

    await handler(
      createRequest({ quietChatArchiveDays: 0 }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateQuietChatArchiveDays).toHaveBeenCalledWith('user-1', 0);
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ updated: true, preferences: { quietChatArchiveDays: 0 } });
  });

  it.each([-1, 1.5, MAX_QUIET_CHAT_ARCHIVE_DAYS + 1, '7', null])(
    'rejects the quiet-chat archive window %p',
    async (quietChatArchiveDays) => {
      const deps = createDeps();
      const handler = createUserPreferencesHandler(deps);
      const response = createResponse();

      await handler(
        createRequest({ quietChatArchiveDays }) as Parameters<typeof handler>[0],
        response as Response,
      );

      expect(deps.updateQuietChatArchiveDays).not.toHaveBeenCalled();
      expect(response.statusCode).toBe(400);
    },
  );

  it('rejects a body that names no preference', async () => {
    const deps = createDeps();
    const handler = createUserPreferencesHandler(deps);
    const response = createResponse();

    await handler(createRequest({}) as Parameters<typeof handler>[0], response as Response);

    expect(deps.updateStatefulCodeEnvironment).not.toHaveBeenCalled();
    expect(deps.updateQuietChatArchiveDays).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(400);
  });

  it('writes both preferences when both are named', async () => {
    const updateStatefulCodeEnvironment = jest.fn().mockResolvedValue({
      personalization: { statefulCodeEnvironment: 'agent-user', quietChatArchiveDays: 14 },
    });
    const updateQuietChatArchiveDays = jest.fn().mockResolvedValue({
      personalization: { statefulCodeEnvironment: 'agent-user', quietChatArchiveDays: 14 },
    });
    const handler = createUserPreferencesHandler(
      createDeps({ updateStatefulCodeEnvironment, updateQuietChatArchiveDays }),
    );
    const response = createResponse();

    await handler(
      createRequest({
        statefulCodeEnvironment: 'agent-user',
        quietChatArchiveDays: 14,
      }) as Parameters<typeof handler>[0],
      response as Response,
    );

    expect(updateStatefulCodeEnvironment).toHaveBeenCalledWith('user-1', 'agent-user');
    expect(updateQuietChatArchiveDays).toHaveBeenCalledWith('user-1', 14);
    expect(response.body).toEqual({
      updated: true,
      preferences: { statefulCodeEnvironment: 'agent-user', quietChatArchiveDays: 14 },
    });
  });
});
