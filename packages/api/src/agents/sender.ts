import {
  getResponseSender,
  getEphemeralSender,
  isEphemeralAgentId,
  isLetibotEndpoint,
} from 'librechat-data-provider';
import type { Agent, LocalizedStringInput, TEndpointOption } from 'librechat-data-provider';

/**
 * Resolves the display name persisted as `message.sender` for a response.
 *
 * Real agents use their own name. A letibot session is named by its model, ahead of any label on
 * the endpoint. Ephemeral agents run the label chain (`modelLabel` → spec label → endpoint
 * `modelDisplayLabel`), recomputed here from the exact source values rather than decoded from the
 * id — the id encoding is lossy for labels containing `__`/`___` sequences, and the persisted
 * sender must match the configured label verbatim. `getResponseSender` remains the fallback for
 * label-less agents (model-derived names such as `Claude` or `GPT-5`, family heuristics, `'AI'`).
 */
export function resolveSender({
  agent,
  specLabel,
  endpointOption,
  letibotPairing,
}: {
  agent: Partial<Pick<Agent, 'id' | 'name'>>;
  specLabel?: LocalizedStringInput | null;
  endpointOption: Partial<TEndpointOption>;
  /** The endpoint config's `letibotPairing`, for a session endpoint paired under another name. */
  letibotPairing?: boolean | null;
}): string {
  if (agent.name != null) {
    return agent.name;
  }
  if (agent.id != null && isEphemeralAgentId(agent.id)) {
    const session = endpointOption.model?.trim();
    if (session && isLetibotEndpoint({ name: endpointOption.endpoint, letibotPairing })) {
      return session;
    }
    const sender = getEphemeralSender({
      modelLabel: endpointOption.modelLabel,
      specLabel,
      modelDisplayLabel: endpointOption.modelDisplayLabel,
    });
    if (sender) {
      return sender;
    }
  }
  return getResponseSender(endpointOption);
}
