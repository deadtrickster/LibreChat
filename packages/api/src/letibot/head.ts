/**
 * One letibot head-api call: where an endpoint's head is and the key to send, plus the shared
 * timeout and response read. The user's own stored key is the only key a request carries.
 */
import { logger } from '@librechat/data-schemas';
import { extractEnvVariable, normalizeEndpointName } from 'librechat-data-provider';
import type { TEndpoint } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { GetUserKeyValuesFunction } from '~/types';
import { getCustomEndpointConfig } from '~/app/config';
import { validateEndpointURL } from '~/auth';
import { isUserProvided } from '~/utils';

export interface LetibotDeps {
  getUserKeyValues: GetUserKeyValuesFunction;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface LetibotRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
}

const DEFAULT_ENDPOINT = 'letibot';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const MAX_MODEL_LENGTH = 512;

export const present = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/** Whether a custom endpoint is a letibot session: named `letibot`, or marked for pairing. */
export function isLetibotEndpoint(endpoint: Partial<TEndpoint>): boolean {
  return (
    normalizeEndpointName(endpoint.name ?? '') === DEFAULT_ENDPOINT ||
    endpoint.letibotPairing === true
  );
}

export type LetibotTarget =
  | { ok: true; baseURL: string; apiKey: string }
  | { ok: false; status: number; error: string };

/**
 * Where a letibot endpoint's head-api is and the key to send: the endpoint's configured base URL
 * (or the user's own when the endpoint leaves it to them) and the requesting user's stored key.
 * A configured server key is never used for a user request, even when the endpoint has one.
 */
export async function resolveTarget(
  deps: LetibotDeps,
  { appConfig, userId, endpoint }: LetibotRequest,
): Promise<LetibotTarget> {
  if (!present(endpoint)) {
    return { ok: false, status: 400, error: 'endpoint is required' };
  }
  let endpointConfig: Partial<TEndpoint> | undefined;
  try {
    endpointConfig = getCustomEndpointConfig({ endpoint, appConfig: appConfig ?? undefined });
  } catch {
    endpointConfig = undefined;
  }
  if (!endpointConfig) {
    return { ok: false, status: 400, error: `no custom endpoint named ${endpoint} is configured` };
  }
  if (!isLetibotEndpoint(endpointConfig)) {
    return { ok: false, status: 400, error: `endpoint ${endpoint} is not a letibot endpoint` };
  }

  let values: Awaited<ReturnType<GetUserKeyValuesFunction>>;
  try {
    values = await deps.getUserKeyValues({ userId, name: endpoint });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.debug(`[letibot] no readable key for ${endpoint}: ${message}`);
    values = {};
  }
  const apiKey = present(values?.apiKey) ? values.apiKey : '';
  if (!apiKey) {
    return { ok: false, status: 400, error: 'no_user_key' };
  }

  const configuredBase = String(extractEnvVariable(endpointConfig.baseURL ?? '') ?? '');
  const baseURLIsUserProvided = isUserProvided(configuredBase);
  const baseURL = (baseURLIsUserProvided ? String(values?.baseURL ?? '') : configuredBase).replace(
    /\/+$/,
    '',
  );
  if (!/^https?:\/\//i.test(baseURL)) {
    return { ok: false, status: 400, error: `endpoint ${endpoint} has no resolved http baseURL` };
  }
  if (baseURLIsUserProvided) {
    try {
      await validateEndpointURL(baseURL, endpoint, appConfig?.endpoints?.allowedAddresses);
    } catch {
      return { ok: false, status: 400, error: `endpoint ${endpoint} baseURL is not reachable` };
    }
  }
  return { ok: true, baseURL, apiKey };
}

export type HeadAnswer = { status: number; data: unknown };

/** One JSON call to head-api with the user's key; a transport failure reads as `null`. */
export async function headCall(
  deps: LetibotDeps,
  apiKey: string,
  url: string,
  init: { method: string; body?: unknown },
  timeoutMs: number = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
): Promise<HeadAnswer | null> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(url, {
      method: init.method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[letibot] head-api request failed', message);
    return null;
  }
}
