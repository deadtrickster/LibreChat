/**
 * The one way the fork reaches a letibot session's head-api: where it is, the key to send, and a
 * call to it. Every route here forwards with the requesting user's own stored key for the endpoint
 * (never a server key; a user with no key gets `no_user_key`).
 */
import { logger } from '@librechat/data-schemas';
import { extractEnvVariable, isLetibotEndpoint } from 'librechat-data-provider';
import type { TEndpoint } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { GetUserKeyValuesFunction } from '~/types';
import { getCustomEndpointConfig } from '~/app/config';
import { validateEndpointURL } from '~/auth';
import { isUserProvided } from '~/utils';

const DEFAULT_TIMEOUT_MS = 15_000;

/** A refusal every head-api route answers as `{ error }` under `status`. */
export type LetibotHeadFailure = { ok: false; status: number; error: string };

export interface LetibotHeadDeps {
  getUserKeyValues: GetUserKeyValuesFunction;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface LetibotHeadRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
}

export const present = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/** Whether a custom endpoint is a letibot session: the one definition, in the data provider. */
export { isLetibotEndpoint };

/** head-api's `{"error":"stale"}` or `{"error":{"message":"…"}}`, or our own wording. */
export function headError(data: unknown, fallback: string): string {
  if (typeof data !== 'object' || data === null) {
    return fallback;
  }
  const error = (data as { error?: unknown }).error;
  if (present(error)) {
    return error.trim();
  }
  const message = (error as { message?: unknown } | null)?.message;
  return present(message) ? message.trim() : fallback;
}

export type LetibotHeadTarget = { ok: true; baseURL: string; apiKey: string } | LetibotHeadFailure;

/**
 * Where a letibot endpoint's head-api is and the key to send: the endpoint's configured base URL
 * (or the user's own when the endpoint leaves it to them) and the requesting user's stored key.
 */
export async function resolveHeadTarget(
  deps: LetibotHeadDeps,
  {
    appConfig,
    userId,
    endpoint,
  }: { appConfig?: AppConfig | null; userId: string; endpoint: string },
): Promise<LetibotHeadTarget> {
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

/** One JSON call to head-api with the bearer key; null when it could not be reached. */
export async function headCall(
  deps: LetibotHeadDeps,
  apiKey: string,
  url: string,
  init: { method: string; body?: unknown },
  timeoutMs: number = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  /** What the failure line may say. A value's own request names the failure and stops there: the
   *  error text is somebody else's words and could carry what was sent. */
  failureNote: string | null = null,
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
    logger.warn('[letibot] head-api request failed', failureNote ?? message);
    return null;
  }
}

/*
 * The names the session routes (models, sessions) were written against: the same deps, request,
 * target and limit as above.
 */
export type LetibotDeps = LetibotHeadDeps;
export type LetibotRequest = LetibotHeadRequest;
export const MAX_MODEL_LENGTH = 512;
export const resolveTarget: typeof resolveHeadTarget = resolveHeadTarget;
