import { AuthType, EModelEndpoint, ErrorTypes } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import { customEndpointCredentialError } from './userKey';

const appConfig = {
  endpoints: {
    [EModelEndpoint.custom]: [
      {
        name: 'Session',
        apiKey: AuthType.USER_PROVIDED,
        baseURL: 'https://provider.test/v1',
        models: { default: ['letibot'], fetch: true },
      },
      {
        name: 'Url',
        apiKey: 'server-key',
        baseURL: AuthType.USER_PROVIDED,
        models: { default: ['listed'], fetch: true },
      },
      {
        name: 'Titles',
        apiKey: 'server-key',
        baseURL: 'https://provider.test/v1',
        models: { default: ['mock-title'] },
      },
    ],
  },
} as unknown as AppConfig;

const noKey = async () => {
  throw new Error(JSON.stringify({ type: ErrorTypes.NO_USER_KEY }));
};

describe('customEndpointCredentialError', () => {
  it('reports a missing key for a user_provided key endpoint', async () => {
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Session',
        getUserKeyValues: noKey,
      }),
    ).resolves.toEqual({ type: ErrorTypes.NO_USER_KEY, endpoint: 'Session' });
  });

  it('reports an unreadable stored key as invalid', async () => {
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Session',
        getUserKeyValues: async () => {
          throw new Error(JSON.stringify({ type: ErrorTypes.INVALID_USER_KEY }));
        },
      }),
    ).resolves.toEqual({ type: ErrorTypes.INVALID_USER_KEY, endpoint: 'Session' });
  });

  it('reports an expired stored key with the moment it expired', async () => {
    const expiredAt = new Date(Date.now() - 1000);
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Session',
        getUserKeyValues: async () => ({ apiKey: 'k' }),
        getUserKeyExpiry: async () => ({ expiresAt: expiredAt }),
      }),
    ).resolves.toEqual({
      type: ErrorTypes.EXPIRED_USER_KEY,
      endpoint: 'Session',
      expiredAt: expiredAt.toISOString(),
    });
  });

  it('accepts a stored key that never expires and one that has not expired', async () => {
    for (const expiresAt of ['never' as const, new Date(Date.now() + 60_000)]) {
      await expect(
        customEndpointCredentialError({
          appConfig,
          userId: 'u1',
          endpoint: 'Session',
          getUserKeyValues: async () => ({ apiKey: 'k' }),
          getUserKeyExpiry: async () => ({ expiresAt }),
        }),
      ).resolves.toBeNull();
    }
  });

  it('reports a missing user-provided base URL', async () => {
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Url',
        getUserKeyValues: async () => ({ apiKey: 'k', baseURL: '' }),
      }),
    ).resolves.toEqual({ type: ErrorTypes.NO_BASE_URL, endpoint: 'Url' });
  });

  it('asks nothing of an endpoint with an admin key', async () => {
    const getUserKeyValues = jest.fn();
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Titles',
        getUserKeyValues,
      }),
    ).resolves.toBeNull();
    expect(getUserKeyValues).not.toHaveBeenCalled();
  });

  it('asks nothing for an endpoint it does not serve or when no user is known', async () => {
    const getUserKeyValues = jest.fn();
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Missing',
        getUserKeyValues,
      }),
    ).resolves.toBeNull();
    await expect(
      customEndpointCredentialError({ appConfig, endpoint: 'Session', getUserKeyValues }),
    ).resolves.toBeNull();
    await expect(
      customEndpointCredentialError({ userId: 'u1', endpoint: 'Session', getUserKeyValues }),
    ).resolves.toBeNull();
    expect(getUserKeyValues).not.toHaveBeenCalled();
  });

  it('leaves a storage failure to the model check', async () => {
    await expect(
      customEndpointCredentialError({
        appConfig,
        userId: 'u1',
        endpoint: 'Session',
        getUserKeyValues: async () => {
          throw new Error('DB connection timeout');
        },
      }),
    ).resolves.toBeNull();
  });
});
