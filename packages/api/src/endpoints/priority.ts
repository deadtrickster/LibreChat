/**
 * Priority marking for background model work — calls no person is waiting on (titles,
 * memory, compaction, activity labels, mind-map summaries).
 *
 * A self-hosted model server schedules requests by the `X-Llama-Priority` header: `batch`
 * queues behind interactive turns, anything else is served first. The mark goes only to a
 * base URL on a private network (a self-hosted server); the cloud APIs never receive it.
 */
import { isPrivateIP } from '~/auth/ip';
import { mergeHeaders } from '~/utils/headers';

export const BACKGROUND_PRIORITY_HEADER = 'X-Llama-Priority';
export const BACKGROUND_PRIORITY_VALUE = 'batch';

/** Hostname suffixes that name a server on a private network or a container network. */
const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

/**
 * Whether a base URL reaches a self-hosted server: an address in a private range, or a bare
 * service name (no dot) as a compose network or a LAN search domain hands out. A parseable
 * public host — the cloud APIs — is not self-hosted.
 */
export function isSelfHostedBaseURL(baseURL?: string | null): boolean {
  if (typeof baseURL !== 'string') {
    return false;
  }
  const trimmed = baseURL.trim();
  if (trimmed === '') {
    return false;
  }
  let hostname: string;
  try {
    hostname = new URL(trimmed).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (hostname === '' || hostname.endsWith('.')) {
    return false;
  }
  if (hostname === 'localhost' || PRIVATE_HOST_SUFFIXES.some((name) => hostname.endsWith(name))) {
    return true;
  }
  /** A single-label name resolves only inside the deployment's own network. */
  if (!hostname.includes('.') && !hostname.includes(':')) {
    return true;
  }
  return isPrivateIP(hostname);
}

/** The priority mark a background call carries, or undefined when the endpoint is not self-hosted. */
export function backgroundPriorityHeaders(
  baseURL?: string | null,
): Record<string, string> | undefined {
  return isSelfHostedBaseURL(baseURL)
    ? { [BACKGROUND_PRIORITY_HEADER]: BACKGROUND_PRIORITY_VALUE }
    : undefined;
}

/** The headers of one model call, with the background mark added when the call is background.
 *  A priority the configured headers already state wins over the mark. */
export function withBackgroundPriority({
  baseURL,
  headers,
  background,
}: {
  baseURL?: string | null;
  headers?: Record<string, string>;
  background?: boolean;
}): Record<string, string> | undefined {
  if (background !== true) {
    return headers;
  }
  return mergeHeaders(backgroundPriorityHeaders(baseURL), headers);
}

/**
 * A copy of an OpenAI client configuration carrying the background mark, or undefined when
 * the endpoint is not self-hosted. The copy is deliberate: the configuration it copies
 * belongs to the person's own turn, whose requests keep their interactive priority.
 *
 * `baseURL`, when given, is the URL the request reaches and decides the answer; the
 * configuration's own `baseURL` is used only when the caller has not resolved one.
 */
export function backgroundPriorityConfiguration(
  configuration?: Record<string, unknown> | null,
  baseURL?: string | null,
): Record<string, unknown> | undefined {
  const resolved =
    baseURL ??
    (typeof configuration?.baseURL === 'string' ? (configuration.baseURL as string) : undefined);
  const headers = backgroundPriorityHeaders(resolved);
  if (headers == null) {
    return undefined;
  }
  return {
    ...(configuration ?? {}),
    defaultHeaders: mergeHeaders(
      configuration?.defaultHeaders as Record<string, string> | undefined,
      headers,
    ),
  };
}
