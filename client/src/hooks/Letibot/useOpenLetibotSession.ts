import { useCallback } from 'react';
import { useGetEndpointsQuery } from '~/data-provider';
import { fetchLetibotSessionConversation } from '~/data-provider/Letibot/sessions';
import type { LetibotSession } from '~/data-provider/Letibot/sessions';
import { useGetConversation, useNavigateToConvo, useNewConvo } from '~/hooks';
import useSelectMention from '~/hooks/Input/useSelectMention';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';

/**
 * Opens the user's chat with a session, or starts one on its model when there is none. Selecting the
 * endpoint alone was a no-op on a new chat already addressed to that session. On a drawer viewport
 * the drawer closes first, so the chat it opened is what the user sees.
 */
export default function useOpenLetibotSession(endpoint: string) {
  const { data: endpointsConfig } = useGetEndpointsQuery();
  const getConversation = useGetConversation(0);
  const { newConversation } = useNewConvo();
  const { navigateToConvo } = useNavigateToConvo();
  const isSmallScreen = useDrawerViewport();
  const { setSidebarOpen } = useSidebarToggle();
  const { onSelectEndpoint } = useSelectMention({
    modelSpecs: [],
    endpointsConfig: endpointsConfig ?? {},
    getConversation,
    newConversation,
    returnHandlers: true,
  });

  return useCallback(
    async (session: LetibotSession) => {
      if (endpoint === '' || onSelectEndpoint == null) {
        return;
      }
      /* A failed lookup still opens the session: a new chat on it is better than a dead row. */
      const found = await fetchLetibotSessionConversation(endpoint, session).catch(() => null);
      const open = () => {
        const current = getConversation();
        if (found?.conversationId != null && found.conversationId !== '') {
          if (current?.conversationId !== found.conversationId) {
            navigateToConvo(found, { currentConvoId: current?.conversationId ?? undefined });
          }
          return;
        }
        onSelectEndpoint(endpoint, { model: session.model_id });
      };
      if (isSmallScreen) {
        setSidebarOpen(false, open);
        return;
      }
      open();
    },
    [endpoint, getConversation, isSmallScreen, navigateToConvo, onSelectEndpoint, setSidebarOpen],
  );
}
