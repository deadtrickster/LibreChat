import { useContext } from 'react';
import { AuthContext } from '~/hooks/AuthContext';
import { useAssistantMeQuery } from '~/data-provider/Assistant';

/** The person's assistant, and whether a conversation is its pinned chat. */
export default function useAssistantChat(conversationId?: string | null) {
  /* Read without the throwing accessor: a surface rendered outside the app shell has no assistant. */
  const isAuthenticated = useContext(AuthContext)?.isAuthenticated === true;
  const { data: me } = useAssistantMeQuery(isAuthenticated);
  const isAssistantChat =
    me != null && conversationId != null && me.profile.conversationId === conversationId;
  return { me, isAssistantChat };
}
