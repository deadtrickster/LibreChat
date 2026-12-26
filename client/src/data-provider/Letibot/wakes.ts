import { apiBaseUrl, request } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

/** The wake turns the session answered since the chat's record ends, each saved as a reply. */
export type LetibotWakesResponse = { messages: TMessage[] };

export const letibotWakesUrl = (): string => `${apiBaseUrl()}/api/letibot/wakes`;

export const readLetibotWakes = (payload: {
  conversationId: string;
}): Promise<LetibotWakesResponse> => request.post(letibotWakesUrl(), payload);
