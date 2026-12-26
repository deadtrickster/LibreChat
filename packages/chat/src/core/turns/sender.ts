import {
  getResponseSender,
  getEphemeralSender,
  isAgentsEndpoint,
  isLetibotEndpoint,
} from 'librechat-data-provider';
import type {
  TModelSpec,
  TEndpointOption,
  TEndpointsConfig,
  LocalizedLocaleInput,
} from 'librechat-data-provider';

/**
 * The response sender label for an endpoint option, mirroring the server's resolution
 * (`modelLabel`, then the spec label, then the endpoint's `modelDisplayLabel`, then
 * `getResponseSender`) so the optimistic label matches the persisted `message.sender`.
 *
 * Agent conversations skip the label chain: their display name is the agent's, and a model or
 * spec label would reveal the model an agent author may intend to keep private.
 *
 * A letibot session is its own speaker: its models are live sessions, so the header names the
 * session (its model, `artifacts@box1`) rather than the endpoint's label or a provider heuristic.
 */
export function resolveSender(
  endpointOption: TEndpointOption,
  endpointsConfig: TEndpointsConfig | undefined,
  modelSpecs: TModelSpec[] | undefined,
  lang?: LocalizedLocaleInput,
): string {
  const endpoint = endpointOption.endpoint ?? '';
  const endpointConfig = endpointsConfig?.[endpoint];
  const { modelDisplayLabel } = endpointConfig ?? {};
  if (isAgentsEndpoint(endpointOption.endpoint)) {
    return getResponseSender({ ...endpointOption, modelDisplayLabel });
  }
  if (isLetibotEndpoint({ name: endpoint, letibotPairing: endpointConfig?.letibotPairing })) {
    const session = endpointOption.model?.trim();
    if (session) {
      return session;
    }
  }
  const specName = endpointOption.spec;
  const modelSpec = specName ? modelSpecs?.find((spec) => spec.name === specName) : undefined;
  const sender = getEphemeralSender({
    modelLabel: endpointOption.modelLabel,
    specLabel: modelSpec?.label,
    modelDisplayLabel,
    lang,
  });
  return sender || getResponseSender({ ...endpointOption, modelDisplayLabel });
}
