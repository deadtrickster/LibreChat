import { useMutation, useQuery } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type {
  LetibotVerbPayload,
  LetibotVerbRunResponse,
  LetibotVerbsResponse,
} from 'librechat-data-provider';

/**
 * The fork's verb routes: what a letibot chat may run on its session, and one line of it. Both
 * carry the user's own stored key server-side, and a typed message is never one of them — the
 * client only posts a line the user picked.
 */
export const letibotVerbsUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/verbs?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(
    model,
  )}`;
export const letibotVerbRunUrl = (): string => `${apiBaseUrl()}/api/letibot/verb`;

export const letibotVerbsKey = (endpoint: string, model: string) => [
  QueryKeys.letibotVerbs,
  endpoint,
  model,
];

/** A refusal with a code: head-api's own, or ours when the head was never reached. */
export type LetibotVerbRefusal = { status: number; code: string; message: string };

/** head-api's session commands are owner-only, and a paired key is usually not one. */
export const OWNER_ONLY_MESSAGE = 'This key cannot run session commands - pair an owner key';

/** The whole line head-api runs: the verb and its arguments as one command line. */
export const verbCommandLine = (verb: string, args = ''): string => {
  const rest = args.trim();
  return `/${verb}${rest ? ` ${rest}` : ''}`;
};

/** The route's `{ error: { code, message } }`, read out of whatever axios threw. */
export function verbRefusal(error: unknown): LetibotVerbRefusal {
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  const status = typeof response?.status === 'number' ? response.status : 0;
  const body = (response?.data as { error?: unknown } | undefined)?.error;
  const code = (body as { code?: unknown } | null)?.code;
  const message = (body as { message?: unknown } | null)?.message;
  if (typeof body === 'string' && body.trim()) {
    return { status, code: status === 403 ? 'not_owner' : 'request_failed', message: body.trim() };
  }
  if (typeof code === 'string' && code.trim()) {
    return {
      status,
      code: code.trim(),
      message: typeof message === 'string' && message.trim() ? message.trim() : statusText(status),
    };
  }
  return {
    status,
    code: status === 403 ? 'not_owner' : 'request_failed',
    message: statusText(status),
  };
}

/** What the status alone says, when the body carried no sentence of its own. */
function statusText(status: number): string {
  if (status === 403) {
    return OWNER_ONLY_MESSAGE;
  }
  if (status === 502) {
    return 'The session cannot be reached right now';
  }
  if (status === 0) {
    return 'The session did not answer';
  }
  return `The session refused the command (${status})`;
}

export const isOwnerOnly = (refusal: LetibotVerbRefusal): boolean =>
  refusal.status === 403 || refusal.code === 'not_owner';

/** The sentence to show for a refusal: the owner-only case in its own words. */
export const refusalMessage = (refusal: LetibotVerbRefusal): string =>
  isOwnerOnly(refusal) ? OWNER_ONLY_MESSAGE : refusal.message;

export const fetchLetibotVerbs = (endpoint: string, model: string): Promise<LetibotVerbsResponse> =>
  request.get(letibotVerbsUrl(endpoint, model));

export const runLetibotVerb = (payload: LetibotVerbPayload): Promise<LetibotVerbRunResponse> =>
  request.post(letibotVerbRunUrl(), payload);

/** The verbs this session's chat may run, in head-api's order. Read when the menu is opened. */
export const useLetibotVerbsQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotVerbsResponse>(
    letibotVerbsKey(endpoint, model),
    () => fetchLetibotVerbs(endpoint, model),
    {
      enabled: enabled && endpoint !== '' && model !== '',
      staleTime: 60_000,
      retry: false,
    },
  );

/** Runs exactly one line. The refusal is the caller's to show; nothing here is a chat message. */
export const useRunLetibotVerbMutation = () => useMutation(runLetibotVerb);
