import { useEffect, useMemo, useRef } from 'react';
import { useConversationMembersQuery } from 'librechat-data-provider/react-query';
import type { TCollabSelection, TConversation } from 'librechat-data-provider';
import {
  isRoutedConversation,
  humanMemberCount,
  selectionOfConversation,
  settingsPatchOf,
} from './settings';
import { useUpdateConversationSettingsMutation } from '~/data-provider/Social';

/**
 * A shared chat's model is the chat's, not one person's: when this page's selection changes to
 * something other than the last selection it saw, the change is sent to the owner's document
 * (and every seat) and announced live. Somebody else's change echoes back with the same
 * selection, which the server treats as no change at all.
 */
export default function useSharedConversationSettings(conversation?: TConversation | null) {
  const mutation = useUpdateConversationSettingsMutation();
  const mutateRef = useRef(mutation.mutate);
  mutateRef.current = mutation.mutate;
  const selection = useMemo(() => selectionOfConversation(conversation), [conversation]);
  const selectionKey = JSON.stringify(selection);
  const baselineRef = useRef<{ id?: string; key: string } | null>(null);
  const conversationId = conversation?.conversationId;
  const routed = isRoutedConversation(conversationId);
  const { data: members } = useConversationMembersQuery(conversationId ?? '', { enabled: routed });
  /* The owner's copy is marked shared when the first person joins. Until that refetch lands, a
   * chat with a second person in it is shared already: the server answers from the owner doc. */
  const shared = !!conversation?.collabOwner || humanMemberCount(members) >= 2;

  useEffect(() => {
    if (!isRoutedConversation(conversationId) || !conversation) {
      return;
    }
    const id = conversationId as string;
    if (baselineRef.current?.id !== id || !shared) {
      baselineRef.current = { id, key: selectionKey };
      return;
    }
    if (baselineRef.current.key === selectionKey) {
      return;
    }
    const before = JSON.parse(baselineRef.current.key) as TCollabSelection;
    const after = JSON.parse(selectionKey) as TCollabSelection;
    baselineRef.current = { id, key: selectionKey };
    const patch = settingsPatchOf(before, after);
    if (patch) {
      mutateRef.current({ conversationId: id, ...patch });
    }
  }, [conversationId, conversation, shared, selectionKey]);
}
