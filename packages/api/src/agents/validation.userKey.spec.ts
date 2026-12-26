import http from 'node:http';
import { AuthType, EModelEndpoint, ErrorTypes } from 'librechat-data-provider';
import type { AddressInfo } from 'node:net';
import type { AppConfig } from '@librechat/data-schemas';
import type { ServerRequest } from '~/types';
import { createLoadConfigModels } from '~/endpoints/config/models';
import { customEndpointCredentialError } from '~/endpoints/custom/userKey';
import { fetchModels } from '~/endpoints/models';
import { validateAgentModel } from './validation';

const UPSTREAM_TOKEN = 'stored-by-the-user';
const SESSION_MODEL = 'session-model@test';
const ENDPOINT = 'Session';
const USER_ID = 'user-1';

/** A provider that lists one model and answers 401 to any request without the user's bearer. */
let server: http.Server;
let baseURL: string;
const authorizations: Array<string | undefined> = [];

const appConfig = {
  endpoints: {
    [EModelEndpoint.custom]: [
      {
        name: ENDPOINT,
        apiKey: AuthType.USER_PROVIDED,
        baseURL: '',
        models: { default: ['letibot'], fetch: true, fetchNoCache: true },
      },
      {
        name: 'Titles',
        apiKey: 'server-key',
        baseURL: '',
        models: { default: ['mock-title'], fetch: false },
      },
    ],
  },
} as unknown as AppConfig;

/** Stored user keys by `userId:name`, as the database keeps them: a JSON string per record. */
const stored = new Map<string, string>();
const expiries = new Map<string, Date | 'never'>();

const getUserKeyValues = jest.fn(async ({ userId, name }: { userId: string; name: string }) => {
  const value = stored.get(`${userId}:${name}`);
  if (value == null) {
    throw new Error(JSON.stringify({ type: ErrorTypes.NO_USER_KEY }));
  }
  try {
    return JSON.parse(value) as { apiKey?: string; baseURL?: string };
  } catch {
    throw new Error(JSON.stringify({ type: ErrorTypes.INVALID_USER_KEY }));
  }
});

const getUserKeyExpiry = jest.fn(async ({ userId, name }: { userId: string; name: string }) => ({
  expiresAt: expiries.get(`${userId}:${name}`) ?? null,
}));

const req = {
  user: { id: USER_ID, role: 'USER' },
  config: appConfig,
} as unknown as ServerRequest;

const loadConfigModels = createLoadConfigModels({
  getAppConfig: jest.fn().mockResolvedValue(appConfig),
  getUserKeyValues,
  fetchModels,
});
const getEndpointModels = (endpoint: string, options?: { refresh?: boolean }) =>
  loadConfigModels(req, endpoint, options);
const getUserKeyError = (endpoint: string) =>
  customEndpointCredentialError({
    appConfig,
    userId: req.user?.id,
    endpoint,
    getUserKeyValues,
    getUserKeyExpiry,
  });
const reportViolation = jest.fn();

function validate(agent: { provider: string; model: string }, withKeyCheck = true) {
  return validateAgentModel({
    agent: agent as never,
    getEndpointModels,
    ...(withKeyCheck && { getUserKeyError }),
    reportViolation,
  });
}

function storeKey(value: string, expiresAt: Date | 'never' = 'never') {
  stored.set(`${USER_ID}:${ENDPOINT}`, value);
  expiries.set(`${USER_ID}:${ENDPOINT}`, expiresAt);
}

beforeAll(async () => {
  server = http.createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    if (!request.url?.endsWith('/models')) {
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bearer ${UPSTREAM_TOKEN}`) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'invalid token' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({ object: 'list', data: [{ id: SESSION_MODEL, object: 'model' }] }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  for (const endpoint of appConfig.endpoints![EModelEndpoint.custom]!) {
    endpoint.baseURL = baseURL;
  }
  /* The provider is a local server: private addresses must be allowed by name and port. */
  (appConfig.endpoints as { allowedAddresses?: string[] }).allowedAddresses = [
    `127.0.0.1:${(server.address() as AddressInfo).port}`,
  ];
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  stored.clear();
  expiries.clear();
  authorizations.length = 0;
  reportViolation.mockReset();
  getUserKeyValues.mockClear();
  getUserKeyExpiry.mockClear();
});

describe('validateAgentModel — a user_provided custom endpoint', () => {
  it('validates the model the upstream lists for the user who stored the key', async () => {
    storeKey(JSON.stringify({ apiKey: UPSTREAM_TOKEN, baseURL: '' }));

    const result = await validate({ provider: ENDPOINT, model: SESSION_MODEL });

    expect(result).toEqual({ isValid: true });
    expect(authorizations).toContain(`Bearer ${UPSTREAM_TOKEN}`);
    expect(reportViolation).not.toHaveBeenCalled();
  });

  it('refuses with the missing-key error, and fetches nothing, when the user stored no key', async () => {
    const result = await validate({ provider: ENDPOINT, model: SESSION_MODEL });

    expect(result.isValid).toBe(false);
    expect(JSON.parse(result.error!.message)).toMatchObject({
      type: ErrorTypes.NO_USER_KEY,
      endpoint: ENDPOINT,
    });
    expect(authorizations).toEqual([]);
    expect(reportViolation).not.toHaveBeenCalled();
  });

  it('refuses with the expired-key error when the stored key passed its expiry', async () => {
    const expiredAt = new Date(Date.now() - 60_000);
    storeKey(JSON.stringify({ apiKey: UPSTREAM_TOKEN, baseURL: '' }), expiredAt);

    const result = await validate({ provider: ENDPOINT, model: SESSION_MODEL });

    expect(result.isValid).toBe(false);
    expect(JSON.parse(result.error!.message)).toMatchObject({
      type: ErrorTypes.EXPIRED_USER_KEY,
      endpoint: ENDPOINT,
      expiredAt: expiredAt.toISOString(),
    });
    expect(authorizations).toEqual([]);
  });

  it('refuses with the invalid-key error when the stored key cannot be read', async () => {
    storeKey('not-json');

    const result = await validate({ provider: ENDPOINT, model: SESSION_MODEL });

    expect(result.isValid).toBe(false);
    expect(JSON.parse(result.error!.message)).toMatchObject({
      type: ErrorTypes.INVALID_USER_KEY,
      endpoint: ENDPOINT,
    });
    expect(authorizations).toEqual([]);
  });

  it('fetches with the user key even when the provider rejects it, and falls back to defaults', async () => {
    storeKey(JSON.stringify({ apiKey: 'rejected-by-upstream', baseURL: '' }));

    const result = await validate({ provider: ENDPOINT, model: SESSION_MODEL });

    /** The miss is re-checked once (fetchNoCache), and every attempt carries the user's key. */
    expect(authorizations.length).toBeGreaterThan(0);
    expect(authorizations).toEqual(authorizations.map(() => 'Bearer rejected-by-upstream'));
    expect(result.isValid).toBe(false);
    expect(JSON.parse(result.error!.message)).toMatchObject({
      type: 'illegal_model_request',
      info: `${ENDPOINT}|${SESSION_MODEL}`,
    });
  });

  it('keeps the model-unavailable refusal for a caller that supplies no key check', async () => {
    const result = await validate({ provider: ENDPOINT, model: SESSION_MODEL }, false);

    expect(result.isValid).toBe(false);
    expect(JSON.parse(result.error!.message)).toMatchObject({ type: 'illegal_model_request' });
    expect(authorizations).toEqual([]);
    expect(reportViolation).toHaveBeenCalledTimes(1);
  });

  it('leaves an admin-key endpoint validating its configured model without a user key', async () => {
    const result = await validate({ provider: 'Titles', model: 'mock-title' });

    expect(result).toEqual({ isValid: true });
    expect(getUserKeyValues).not.toHaveBeenCalled();
    expect(getUserKeyExpiry).not.toHaveBeenCalled();
  });

  it('asks nothing of a user for a built-in endpoint', async () => {
    expect(await getUserKeyError(EModelEndpoint.openAI)).toBeNull();
    expect(getUserKeyValues).not.toHaveBeenCalled();
  });
});
