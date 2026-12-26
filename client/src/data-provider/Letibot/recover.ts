import { apiBaseUrl, request } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

/** What the session's history said about a turn whose stored reply lost its end. */
export type LetibotRecoverResponse =
  | { state: 'found'; message: Partial<TMessage> & { messageId: string } }
  | { state: 'running' }
  | { state: 'missing' };

export const letibotRecoverUrl = (): string => `${apiBaseUrl()}/api/letibot/recover`;

export const recoverLetibotReply = (payload: {
  conversationId: string;
  messageId: string;
}): Promise<LetibotRecoverResponse> => request.post(letibotRecoverUrl(), payload);
