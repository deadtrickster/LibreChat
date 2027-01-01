import React, { useEffect } from 'react';
import { isAgentsEndpoint, isAssistantsEndpoint } from 'librechat-data-provider';
import type { SelectedValues } from '~/common';

export type SelectorConversation = {
  /** The conversation's endpoint name, which the config may extend beyond the built-ins. */
  endpoint?: string | null;
  model?: string | null;
  spec?: string | null;
  agent_id?: string | null;
  assistant_id?: string | null;
};

/**
 * What the selector follows from the conversation it belongs to: a conversation that names an
 * endpoint or a model. A model whose endpoint the selector's list has not resolved yet still
 * reaches the label; a conversation with neither has nothing to show.
 */
export function conversationForSelector(
  fields: SelectorConversation | null | undefined,
): SelectorConversation | null {
  if (!fields || (!fields.endpoint && !fields.model)) {
    return null;
  }
  return fields;
}

export default function useSelectorEffects({
  conversation,
  setSelectedValues,
}: {
  conversation: SelectorConversation | null;
  setSelectedValues: React.Dispatch<React.SetStateAction<SelectedValues>>;
}) {
  const { endpoint, model: selectedModel, spec, agent_id, assistant_id } = conversation ?? {};
  useEffect(() => {
    if (!endpoint && !selectedModel) return;
    let model = selectedModel ?? '';
    if (isAgentsEndpoint(endpoint)) model = agent_id ?? '';
    if (isAssistantsEndpoint(endpoint)) model = assistant_id ?? '';
    const timer = setTimeout(
      () =>
        setSelectedValues({
          endpoint: endpoint ?? '',
          model,
          modelSpec: spec ?? '',
        }),
      150,
    );
    return () => clearTimeout(timer);
  }, [endpoint, selectedModel, spec, agent_id, assistant_id, setSelectedValues]);
}
