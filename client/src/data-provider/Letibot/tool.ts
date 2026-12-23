import { useQuery } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type { LetibotToolPayload } from 'librechat-data-provider';

/**
 * The whole of one tool call behind a letibot tool row. The fence carries a preview; this reads
 * the rest with the user's own stored key server-side, so the token never reaches the browser.
 */
export const letibotToolUrl = (endpoint: string, model: string, callId: string): string =>
  `${apiBaseUrl()}/api/letibot/tool?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(
    model,
  )}&call_id=${encodeURIComponent(callId)}`;

export const letibotToolKey = (endpoint: string, model: string, callId: string) => [
  QueryKeys.letibotTool,
  endpoint,
  model,
  callId,
];

/** A refusal with a code: head-api's own (`no_call`, `no_session`), or ours. */
export type LetibotToolRefusal = { status: number; code: string; message: string };

/** head-api's session routes are owner-only, and a paired key is usually not one. */
export const TOOL_OWNER_ONLY_MESSAGE = 'This key cannot read the call - pair an owner key';

/** What the status alone says, when the body carried no sentence of its own. */
function statusText(status: number, code: string): string {
  if (status === 403 || code === 'not_owner') {
    return TOOL_OWNER_ONLY_MESSAGE;
  }
  if (code === 'no_call') {
    return 'The session holds no such call';
  }
  if (code === 'no_session' || status === 502) {
    return 'The session cannot be reached right now';
  }
  if (status === 0) {
    return 'The session did not answer';
  }
  return `The call could not be read (${status})`;
}

/** The route's `{ error: { code, message } }`, read out of whatever axios threw. */
export function toolRefusal(error: unknown): LetibotToolRefusal {
  const response = (error as { response?: { status?: number; data?: unknown } })?.response;
  const status = typeof response?.status === 'number' ? response.status : 0;
  const body = (response?.data as { error?: { code?: unknown; message?: unknown } } | undefined)
    ?.error;
  const code = typeof body?.code === 'string' && body.code.trim() ? body.code.trim() : '';
  const message =
    typeof body?.message === 'string' && body.message.trim() ? body.message.trim() : '';
  const named = code || (status === 403 ? 'not_owner' : 'request_failed');
  return { status, code: named, message: message || statusText(status, named) };
}

export const fetchLetibotTool = (
  endpoint: string,
  model: string,
  callId: string,
): Promise<LetibotToolPayload> => request.get(letibotToolUrl(endpoint, model, callId));

/** The whole call, read once when a reader asks for it; both sections of a row share one read. */
export const useLetibotToolQuery = (
  endpoint: string,
  model: string,
  callId: string,
  enabled: boolean,
) =>
  useQuery<LetibotToolPayload>(
    letibotToolKey(endpoint, model, callId),
    () => fetchLetibotTool(endpoint, model, callId),
    {
      enabled: enabled && endpoint !== '' && model !== '' && callId !== '',
      staleTime: Infinity,
      retry: false,
    },
  );
