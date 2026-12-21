import { apiBaseUrl, request } from 'librechat-data-provider';
import type { LetibotInterruptPayload, LetibotInterruptResponse } from 'librechat-data-provider';

/** The fork's session routes; head-api is asked with the user's own stored letibot key server-side. */
export const letibotInterruptUrl = (): string => `${apiBaseUrl()}/api/letibot/interrupt`;
export const letibotStatusUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/status?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;

/** Stops the session's turn. Closing the completion stream alone does not. */
export const interruptLetibot = (
  payload: LetibotInterruptPayload,
): Promise<LetibotInterruptResponse> => request.post(letibotInterruptUrl(), payload);
