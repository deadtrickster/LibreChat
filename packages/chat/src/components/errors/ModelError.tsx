import { useLocalize } from '@librechat/client';
import {
  ErrorTypes,
  ViolationTypes,
  isCodeWorkspaceSelectionErrorReason,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TranslationKeys } from '@librechat/client';
import type { ErrorPayload } from '../../core/errors';
import type { ErrorRendererProps } from './parts';
import { readNumber, readString, getProviderName, codeWorkspaceErrorKeys } from '../../core/errors';
import { useErrorEndpoint } from '../../react/errors';
import { ErrorWithDetail } from './parts';

/**
 * What an upstream failure means to the person who reads it: the server's own class (`reason`),
 * else what its status says. One copy per class, each saying what to do next.
 */
type UpstreamCopy = { named: TranslationKeys; unnamed: TranslationKeys };

const UPSTREAM_COPY: Record<string, UpstreamCopy> = {
  out_of_balance: {
    named: 'com_error_upstream_balance',
    unnamed: 'com_error_upstream_balance_unknown',
  },
  invalid_key: {
    named: 'com_error_upstream_key',
    unnamed: 'com_error_upstream_key_unknown',
  },
  busy: {
    named: 'com_error_upstream_busy',
    unnamed: 'com_error_upstream_busy_unknown',
  },
  provider_down: {
    named: 'com_error_upstream_down',
    unnamed: 'com_error_upstream_down_unknown',
  },
  unreachable: {
    named: 'com_error_upstream_unreachable',
    unnamed: 'com_error_upstream_unreachable_unknown',
  },
  context_too_long: {
    named: 'com_error_context_too_long',
    unnamed: 'com_error_context_too_long',
  },
};

/** How providers word a prompt over the window, for rows saved before the server said so. */
const CONTEXT_MESSAGE =
  /context[_ ]length[_ ]exceeded|maximum context length|context window|exceeds? the (?:available )?context|too many tokens|prompt is too long|input is too long/i;

const STATUS_CODE: Record<number, string> = {
  401: 'invalid_key',
  402: 'out_of_balance',
  403: 'invalid_key',
  429: 'busy',
};

/** A payload from a server that classes the failure says so; an older one is read by status. */
export function upstreamReason(json: ErrorPayload, status?: number): string | undefined {
  const declared = readString(json, 'reason');
  if (declared != null && UPSTREAM_COPY[declared] != null) {
    return declared;
  }
  const words = readString(json, 'message');
  if (
    (status == null || status === 400 || status === 413) &&
    words != null &&
    CONTEXT_MESSAGE.test(words)
  ) {
    return 'context_too_long';
  }
  if (status != null) {
    return STATUS_CODE[status] ?? (status >= 500 ? 'provider_down' : undefined);
  }
  return undefined;
}

/**
 * Failures naming a provider, a model or a workspace selection. Each payload carries the identity
 * it is about (`info`, `reason`, `status`), so the only resolution done here is turning an
 * endpoint id into the name a reader recognizes.
 */
export default function ModelError({ json, message }: ErrorRendererProps): ReactNode {
  const localize = useLocalize();
  const { provider: conversationProvider, userProvidesCredentials } = useErrorEndpoint(message);
  const errorKey = readString(json, 'code') ?? readString(json, 'type');
  const info = readString(json, 'info');
  /** `info` is an endpoint id on these payloads; the conversation's own provider is the fallback. */
  const provider = info != null ? getProviderName(info, localize) : conversationProvider;

  if (errorKey === ErrorTypes.MISSING_MODEL) {
    return provider != null
      ? localize('com_error_missing_model', { 0: provider })
      : localize('com_error_models_not_loaded');
  }

  if (errorKey === ErrorTypes.ENDPOINT_MODELS_NOT_LOADED) {
    return provider != null
      ? localize('com_error_endpoint_models_not_loaded', { 0: provider })
      : localize('com_error_models_not_loaded');
  }

  if (errorKey === ViolationTypes.ILLEGAL_MODEL_REQUEST) {
    const [endpoint, model] = info?.split('|') ?? [];
    const requestedProvider =
      endpoint != null && endpoint !== ''
        ? getProviderName(endpoint, localize)
        : conversationProvider;
    if (model == null || model === '' || requestedProvider == null) {
      return localize('com_error_model_not_found');
    }
    return localize('com_error_illegal_model_request', { 0: model, 1: requestedProvider });
  }

  if (errorKey === ErrorTypes.CODE_WORKSPACE_UNAVAILABLE) {
    const reason = readString(json, 'reason');
    return isCodeWorkspaceSelectionErrorReason(reason)
      ? localize(codeWorkspaceErrorKeys[reason])
      : localize('com_error_code_workspace_unavailable');
  }

  const status = readNumber(json, 'status');
  const reason = upstreamReason(json, status);
  const copy = reason != null ? UPSTREAM_COPY[reason] : undefined;
  const detail = readString(json, 'message');
  const providerDetail = localize('com_error_details_provider');
  /** Plain words first; the status and the provider's text are details, never the headline. */
  const headline =
    copy == null
      ? localize('com_error_upstream_model')
      : provider != null
        ? localize(copy.named, { 0: provider })
        : localize(copy.unnamed);
  return (
    <ErrorWithDetail
      headline={headline}
      detail={detail}
      status={status}
      label={providerDetail}
      userProvidesCredentials={userProvidesCredentials}
    />
  );
}
