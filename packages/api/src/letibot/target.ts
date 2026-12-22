/**
 * The one way a letibot request finds head-api and the key it sends: the endpoint's configured
 * base URL (or the user's own when the endpoint leaves it to them) and the requesting user's own
 * stored key. Cards, verbs and whatever comes next resolve through here; a configured server key
 * is never used for a per-session request, even when the endpoint has one.
 */
import { extractEnvVariable, normalizeEndpointName } from 'librechat-data-provider';
import { logger } from '@librechat/data-schemas';
import type { TEndpoint } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { GetUserKeyValuesFunction } from '~/types';
import { validateEndpointURL } from '~/auth';
import { getCustomEndpointConfig } from '~/app/config';
import { isUserProvided } from '~/utils';

const DEFAULT_ENDPOINT = 'letibot';
const DEFAULT_TIMEOUT_MS = 15_000;
/** A session model is head-api's `name@box`; nothing longer is a model id. */
export const MAX_MODEL_LENGTH = 512;

/** A refusal the route answers as `{ error }` under `status`. */
export type LetibotRefusal = { ok: false; status: number; error: string };

export interface LetibotHeadDeps {
  getUserKeyValues: GetUserKeyValuesFunction;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export type LetibotHeadTarget = { ok: true; baseURL: string; apiKey: string };

/** head-api's answer, or null when the request never got one. */
export type LetibotHeadAnswer = { status: number; data: unknown };

export function isPresent(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Whether a custom endpoint is a letibot session: named `letibot`, or marked for pairing. */
export function isLetibotEndpoint(endpoint: Partial<TEndpoint>): boolean {
  return (
    normalizeEndpointName(endpoint.name ?? '') === DEFAULT_ENDPOINT ||
    endpoint.letibotPairing === true
  );
}

/**
 * Where a letibot endpoint's head-api is and the key to send it. A configured server key is never
 * used here, only the requesting user's stored key for that endpoint.
 */
export async function resolveLetibotTarget(
  deps: LetibotHeadDeps,
  {
    appConfig,
    userId,
    endpoint,
  }: { appConfig?: AppConfig | null; userId: string; endpoint: string },
): Promise<LetibotHeadTarget | LetibotRefusal> {
  if (!isPresent(endpoint)) {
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
  const apiKey = isPresent(values?.apiKey) ? values.apiKey : '';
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

/** One JSON call to head-api with the user's key; null when no answer came back. */
export async function letibotHeadCall(
  deps: LetibotHeadDeps,
  apiKey: string,
  url: string,
  init: { method: string; body?: unknown },
  timeoutMs: number = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
): Promise<LetibotHeadAnswer | null> {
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
