import { useCallback } from 'react';
import { useGetEndpointsQuery } from '~/data-provider';
import type { LetibotSession } from '~/data-provider/Letibot/sessions';
import { useGetConversation, useNewConvo } from '~/hooks';
import useSelectMention from '~/hooks/Input/useSelectMention';

/**
 * Opens a letibot session the way the model selector opens a model on an endpoint: the conversation
 * takes that endpoint and the session's own model, so the composer is ready to answer it.
 */
export default function useOpenLetibotSession(endpoint: string) {
  const { data: endpointsConfig } = useGetEndpointsQuery();
  const getConversation = useGetConversation(0);
  const { newConversation } = useNewConvo();
  const { onSelectEndpoint } = useSelectMention({
    modelSpecs: [],
    endpointsConfig: endpointsConfig ?? {},
    getConversation,
    newConversation,
    returnHandlers: true,
  });

  return useCallback(
    (session: LetibotSession) => {
      if (endpoint === '' || onSelectEndpoint == null) {
        return;
      }
      onSelectEndpoint(endpoint, { model: session.model_id });
    },
    [endpoint, onSelectEndpoint],
  );
}
