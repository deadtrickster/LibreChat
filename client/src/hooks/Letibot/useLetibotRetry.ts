import { useCallback } from 'react';
import { useChatContext } from '~/Providers';

/**
 * Sends the conversation's last user message again, as the Regenerate button does: the tail of
 * the branch is the response to redo, or the prompt itself when it never got one.
 */
export function useLetibotRetry(): () => void {
  const { regenerate, getMessages, latestMessageId } = useChatContext();
  return useCallback(() => {
    const tail = getMessages()?.find((message) => message.messageId === latestMessageId);
    if (!tail) {
      return;
    }
    regenerate(tail.isCreatedByUser ? tail : { parentMessageId: tail.parentMessageId });
  }, [regenerate, getMessages, latestMessageId]);
}
