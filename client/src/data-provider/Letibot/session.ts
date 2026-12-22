import { useQuery } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type {
  LetibotInterruptPayload,
  LetibotInterruptResponse,
  LetibotSessionStatus,
} from 'librechat-data-provider';

/** The fork's session routes; head-api is asked with the user's own stored letibot key server-side. */
export const letibotInterruptUrl = (): string => `${apiBaseUrl()}/api/letibot/interrupt`;
export const letibotStatusUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/status?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;

export const letibotStatusKey = (endpoint: string, model: string) => [
  QueryKeys.letibotSessionStatus,
  endpoint,
  model,
];

/** Stops the session's turn. Closing the completion stream alone does not. */
export const interruptLetibot = (
  payload: LetibotInterruptPayload,
): Promise<LetibotInterruptResponse> => request.post(letibotInterruptUrl(), payload);

/** The session's state and its latest unresolved notice, as the banner above the composer reads it. */
export const fetchLetibotStatus = (
  endpoint: string,
  model: string,
): Promise<LetibotSessionStatus> => request.get(letibotStatusUrl(endpoint, model));

/** How often the session is asked again while its chat is open and the tab visible. */
export const LETIBOT_STATUS_POLL_MS = 15_000;

/** A refused read shows nothing: the next poll asks again, and a chat without a key stays quiet. */
export const useLetibotStatusQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotSessionStatus>(
    letibotStatusKey(endpoint, model),
    () => fetchLetibotStatus(endpoint, model),
    {
      enabled: enabled && endpoint !== '' && model !== '',
      staleTime: 0,
      refetchOnWindowFocus: true,
      refetchInterval: LETIBOT_STATUS_POLL_MS,
      retry: false,
    },
  );
