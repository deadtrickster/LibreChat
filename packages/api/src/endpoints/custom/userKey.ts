import { ErrorTypes, extractEnvVariable } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { GetUserKeyExpiryFunction, GetUserKeyValuesFunction } from '~/types';
import { isUserProvided } from '~/utils';
import { resolveServedCustomEndpoints } from './config';

/** Why a custom endpoint's per-user credential cannot be used, as the payload the client acts on. */
export interface CustomEndpointCredentialError {
  type: ErrorTypes;
  endpoint: string;
  expiredAt?: string;
}

export interface CustomEndpointCredentialErrorParams {
  appConfig?: AppConfig | null;
  userId?: string;
  endpoint: string;
  getUserKeyValues: GetUserKeyValuesFunction;
  getUserKeyExpiry?: GetUserKeyExpiryFunction;
}

function isExpired(expiresAt: Date | string): { at: Date } | null {
  const at = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  if (Number.isNaN(at.getTime()) || at.getTime() > Date.now()) {
    return null;
  }
  return { at };
}

/**
 * The error to refuse a send with when a custom endpoint takes the user's own key (or base URL)
 * and the requesting user has none stored, the stored value cannot be read, or it expired.
 *
 * A model list cannot stand in for that credential: fetching without it answers 401 and falls
 * back to `models.default`, which would blame the model for a missing key. Checking the key
 * before the list keeps the send refused with the error whose action fixes it — the same error
 * `initializeCustom` throws once the request reaches the provider.
 */
export async function customEndpointCredentialError({
  appConfig,
  userId,
  endpoint,
  getUserKeyValues,
  getUserKeyExpiry,
}: CustomEndpointCredentialErrorParams): Promise<CustomEndpointCredentialError | null> {
  const definitions = appConfig?.endpoints?.custom;
  if (!Array.isArray(definitions) || !userId) {
    return null;
  }
  const endpointConfig = resolveServedCustomEndpoints(definitions).get(endpoint);
  if (!endpointConfig) {
    return null;
  }
  const apiKeyIsUserProvided = isUserProvided(extractEnvVariable(endpointConfig.apiKey ?? ''));
  const baseURLIsUserProvided = isUserProvided(extractEnvVariable(endpointConfig.baseURL ?? ''));
  if (!apiKeyIsUserProvided && !baseURLIsUserProvided) {
    return null;
  }

  if (getUserKeyExpiry) {
    try {
      const { expiresAt } = await getUserKeyExpiry({ userId, name: endpoint });
      if (expiresAt != null && expiresAt !== 'never') {
        const expired = isExpired(expiresAt);
        if (expired) {
          return {
            type: ErrorTypes.EXPIRED_USER_KEY,
            endpoint,
            expiredAt: expired.at.toISOString(),
          };
        }
      }
    } catch {
      /** A storage failure says nothing about the key; the read below decides. */
    }
  }

  let values: Awaited<ReturnType<GetUserKeyValuesFunction>>;
  try {
    values = await getUserKeyValues({ userId, name: endpoint });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes(ErrorTypes.INVALID_USER_KEY)) {
      return { type: ErrorTypes.INVALID_USER_KEY, endpoint };
    }
    if (message.includes(ErrorTypes.NO_USER_KEY)) {
      return { type: ErrorTypes.NO_USER_KEY, endpoint };
    }
    return null;
  }

  if (apiKeyIsUserProvided && !values?.apiKey) {
    return { type: ErrorTypes.NO_USER_KEY, endpoint };
  }
  if (baseURLIsUserProvided && !values?.baseURL) {
    return { type: ErrorTypes.NO_BASE_URL, endpoint };
  }
  return null;
}
