import { useCallback } from 'react';
import { useChatContext } from '~/Providers/ChatContext';
import { shouldStartFollow } from '~/components/Letibot/follow';

/**
 * Starts the follow-on turn of a letibot session whose own card was just answered: the existing
 * submission machinery, with no user text and `letibot: { follow: true }`, so the endpoint streams
 * the session's running turn from now instead of starting a new one. Returns whether it started.
 */
export function useLetibotFollow(): () => boolean {
  const { ask, conversation, getMessages, isSubmitting } = useChatContext();
  const conversationId = conversation?.conversationId ?? null;

  return useCallback(() => {
    if (!conversationId) {
      return false;
    }
    const messages = getMessages(conversationId);
    if (!shouldStartFollow({ follow: true, messages, generating: !!isSubmitting })) {
      return false;
    }
    return ask({ text: '', conversationId }, { isFollow: true }) !== false;
  }, [ask, conversationId, getMessages, isSubmitting]);
}
