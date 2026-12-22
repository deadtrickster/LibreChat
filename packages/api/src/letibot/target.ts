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
export type LetibotHeadAnswer = HeadAnswer;
export const isPresent: typeof present = present;
export {
  isLetibotEndpoint,
  resolveHeadTarget as resolveLetibotTarget,
  headCall as letibotHeadCall,
};
