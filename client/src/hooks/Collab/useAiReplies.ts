import { useCallback, useContext, useMemo } from 'react';
import { ChatContext } from '@librechat/chat/react';
import { useConversationMembersQuery } from 'librechat-data-provider/react-query';
import type { TCollabReplies } from 'librechat-data-provider';
import { useUpdateConversationSettingsMutation } from '~/data-provider/Social';
import { humanMemberCount, repliesModeOf } from './settings';
import { useSocialEnabled } from '~/data-provider/Social';

/**
 * The shared chat setting "AI replies": any participant may change it, and the change goes to
 * the owner's document (every seat follows) and out live to every open page. A switch shows the
 * current mode; it is absent in chats that are not shared.
 */
export default function useAiReplies() {
  const chat = useContext(ChatContext);
  const conversation = chat?.conversation;
  const conversationId = conversation?.conversationId;
  const socialEnabled = useSocialEnabled();
  const routed = !!conversationId && conversationId !== 'new';
  const { data: members = [] } = useConversationMembersQuery(conversationId ?? '', {
    enabled: socialEnabled && routed,
  });
  const mutation = useUpdateConversationSettingsMutation();
  const replies = repliesModeOf(conversation, members);
  const visible =
    routed && socialEnabled && (!!conversation?.collabOwner || humanMemberCount(members) >= 2);

  const setReplies = useCallback(
    (next: TCollabReplies) => {
      if (!conversationId) {
        return;
      }
      mutation.mutate({ conversationId, replies: next });
    },
    [conversationId, mutation],
  );

  const toggle = useCallback(() => {
    setReplies(replies === 'mentions' ? 'always' : 'mentions');
  }, [replies, setReplies]);

  return useMemo(
    () => ({ visible, replies, setReplies, toggle, pending: mutation.isLoading }),
    [visible, replies, setReplies, toggle, mutation.isLoading],
  );
}
