import { redactMessage } from '@librechat/data-schemas';
import { ErrorTypes, ViolationTypes } from 'librechat-data-provider';
import type { FiltersConfig, MessageFilterPiiConfig } from 'librechat-data-provider';
import type { SafeErrorMetadata } from '../../utils/errors';
import type { ModelErrorTrackerCallback } from './tracker';
import type { LangChainErrorOptions } from '../errors';
import type { ModelCallEnd, ModelStreamEnd } from '../errors';
import {
  readModelCallEnd,
  judgeModelStreamEnd,
  modelStreamEndError,
  resolveLangChainError,
  getModelStreamFailure,
  resolveModelStreamError,
  getProviderErrorMessage,
} from '../errors';
import { getSafeErrorText, getSafeErrorMetadata, isOwnedAbortError } from '../../utils/errors';
import { hasModelBoundContentProtection } from '../../middleware/modelBoundContent';
import { getContentFilterError } from '../../middleware/contentFilter';
import { traceIdForMessage } from '../../langfuse/trace';
import { createModelErrorTracker } from './tracker';

const UPSTREAM_MODEL_ERROR_CODE = 'UPSTREAM_MODEL_ERROR';
const UPSTREAM_MODEL_ERROR_ORIGIN = 'model_provider';
const UNKNOWN_UPSTREAM_MODEL_ERROR_TYPE = '_OTHER';
const UPSTREAM_MODEL_ERROR_FALLBACK = 'The model provider could not complete this request.';

/** What an upstream failure means to the person who reads it: one reason per failure class. */
export type UpstreamFailureReason =
  | 'out_of_balance'
  | 'invalid_key'
  | 'busy'
  | 'provider_down'
  | 'unreachable'
  | 'context_too_long';

/** LangChain's own word for an unreachable provider, and the socket codes a refusal travels as. */
const CONNECTION_CODES: ReadonlySet<string> = new Set([
  'API_CONNECTION_ERROR',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);
const CONNECTION_MESSAGE = /^\s*connection error\b/i;
/** How OpenAI-compatible servers (OpenAI, vLLM, llama.cpp, gateways) word a prompt over the window. */
const CONTEXT_MESSAGE =
  /context[_ ]length[_ ]exceeded|maximum context length|context window|exceeds? the (?:available )?context|too many tokens|prompt is too long|input is too long|reduce the length of the messages/i;
const MAX_CAUSE_DEPTH = 8;

/** An SDK error's accessors may throw or answer with objects, so each is read on its own. */
function readOwn(error: object, key: string): string | undefined {
  try {
    const value = (error as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : undefined;
  } catch {
    return undefined;
  }
}

function readCause(error: object): unknown {
  try {
    return (error as { cause?: unknown }).cause;
  } catch {
    return undefined;
  }
}

/** A rejection that says the prompt does not fit the model's context window. */
function isContextOverflow(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    if (typeof current !== 'object') {
      return typeof current === 'string' && CONTEXT_MESSAGE.test(current);
    }
    for (const key of ['code', 'message', 'type']) {
      const value = readOwn(current, key);
      if (value != null && CONTEXT_MESSAGE.test(value)) {
        return true;
      }
    }
    current = readCause(current);
  }
  return false;
}

/** A request that never reached the provider: a refused, reset or unresolvable connection. */
function isConnectionError(error: unknown): boolean {
  let current = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current != null; depth++) {
    if (typeof current !== 'object') {
      return typeof current === 'string' && CONNECTION_MESSAGE.test(current);
    }
    for (const key of ['code', 'lc_error_code', 'name']) {
      const value = readOwn(current, key);
      if (value != null && CONNECTION_CODES.has(value.toUpperCase())) {
        return true;
      }
    }
    const message = readOwn(current, 'message');
    if (message != null && CONNECTION_MESSAGE.test(message)) {
      return true;
    }
    current = readCause(current);
  }
  return false;
}

/**
 * The one word a reader's copy is chosen by. Undefined for a status that says nothing generic
 * (a 400 or 404, whose provider text is the whole account of what happened).
 */
export function getUpstreamFailureReason(
  error: unknown,
  status?: number,
): UpstreamFailureReason | undefined {
  /* A gateway may drop the status and keep only the provider's words. */
  if ((status == null || status === 400 || status === 413) && isContextOverflow(error)) {
    return 'context_too_long';
  }
  if (status === 402) {
    return 'out_of_balance';
  }
  if (status === 401 || status === 403) {
    return 'invalid_key';
  }
  if (status === 429) {
    return 'busy';
  }
  if (status != null && status >= 500) {
    return 'provider_down';
  }
  return status == null && isConnectionError(error) ? 'unreachable' : undefined;
}

function safelyResolveLangChainError(
  error: unknown,
  options: LangChainErrorOptions,
): string | undefined {
  try {
    return resolveLangChainError(error, options);
  } catch {
    return undefined;
  }
}

export interface UpstreamModelErrorMetadata extends SafeErrorMetadata {
  readonly errorCode: typeof UPSTREAM_MODEL_ERROR_CODE;
  readonly errorOrigin: typeof UPSTREAM_MODEL_ERROR_ORIGIN;
  readonly errorType: string;
  readonly traceId?: string;
}

export interface TerminalRunErrorLogger {
  error(message: string, metadata: SafeErrorMetadata | UpstreamModelErrorMetadata): void;
}

export interface TerminalRunErrorObserver {
  readonly modelCallback: ModelErrorTrackerCallback & {
    readonly handleLLMEnd: (output: unknown) => void;
  };
  readonly log: (error: unknown, signal?: AbortSignal) => void;
  readonly getUserFacingError: (error: unknown, fallback: () => string) => string;
  /**
   * The error a run that resolved normally still earned: a stream cut without a finish reason,
   * or an answer with nothing in it. Undefined when the last model call ended well.
   */
  readonly getStreamEndError: (options: {
    provider?: string;
    turnHasAnswer: boolean;
  }) => { kind: ModelStreamEnd; text: string } | undefined;
}

/** A run cancellation requires host-owned abort state plus its own reason or an abort shape. */
export function isAgentRunCancellation(error: unknown, signal?: AbortSignal): boolean {
  return isOwnedAbortError(error, signal);
}

/** Preserve rejection status; a successful status can still precede a broken response body. */
function getUpstreamErrorType(error: unknown, status?: number): string {
  if (status != null && status >= 400) {
    return String(status);
  }
  const streamFailure = getModelStreamFailure(error);
  if (streamFailure != null) {
    return `stream_${streamFailure}`;
  }
  return status == null ? UNKNOWN_UPSTREAM_MODEL_ERROR_TYPE : String(status);
}

export function getUpstreamModelErrorMetadata(
  error: unknown,
  responseMessageId?: string,
): UpstreamModelErrorMetadata {
  const safeMetadata = getSafeErrorMetadata(error);
  return {
    ...safeMetadata,
    errorCode: UPSTREAM_MODEL_ERROR_CODE,
    errorOrigin: UPSTREAM_MODEL_ERROR_ORIGIN,
    errorType: getUpstreamErrorType(error, safeMetadata.status),
    ...(typeof responseMessageId === 'string' && responseMessageId !== ''
      ? { traceId: traceIdForMessage(responseMessageId) }
      : {}),
  };
}

/** Applies one terminal-run log taxonomy to every agent ingress. */
export function createTerminalRunErrorObserver({
  logger,
  responseMessageId,
  source,
  protectionEnabled,
  maxProviderErrorChars,
  genericMessage = `${source} Error:`,
}: {
  logger: TerminalRunErrorLogger;
  responseMessageId?: string;
  source: string;
  /**
   * Whether a content policy inspects this deployment's traffic. A provider error body may echo
   * submitted content, so its text stays out of the failure a reader sees while one is active —
   * the same condition every other user-facing failure text is decided by. Omission fails closed
   * for JavaScript callers and older integrations.
   */
  protectionEnabled?: boolean;
  maxProviderErrorChars?: number;
  genericMessage?: string;
}): TerminalRunErrorObserver {
  const modelErrorTracker = createModelErrorTracker();
  let lastModelEnd: ModelCallEnd | undefined;
  return Object.freeze({
    modelCallback: Object.freeze({
      ...modelErrorTracker.callback,
      handleLLMEnd(output: unknown) {
        lastModelEnd = readModelCallEnd(output) ?? lastModelEnd;
      },
    }),
    getStreamEndError(options: { provider?: string; turnHasAnswer: boolean }) {
      const kind = judgeModelStreamEnd(lastModelEnd, options);
      return kind == null ? undefined : { kind, text: modelStreamEndError(kind) };
    },
    getUserFacingError(error: unknown, fallback: () => string) {
      const upstreamModelError = modelErrorTracker.getUpstreamModelError(error);
      if (upstreamModelError == null) {
        return fallback();
      }

      const { status } = getSafeErrorMetadata(upstreamModelError);
      const langChainOptions: LangChainErrorOptions = {
        includeProviderMessage: protectionEnabled === false,
        maxProviderErrorChars,
      };
      const classifiedError =
        safelyResolveLangChainError(error, langChainOptions) ??
        safelyResolveLangChainError(upstreamModelError, langChainOptions) ??
        (status == null || status < 400
          ? (resolveModelStreamError(upstreamModelError) ?? resolveModelStreamError(error))
          : undefined);
      if (classifiedError != null) {
        return classifiedError;
      }

      /** Unclassified: the provider's own explanation is the only account of what happened, and a
       *  rejection from a gateway or proxy carries it as the whole point of the 400. The status
       *  headlines it either way, so a deployment withholding provider text loses no taxonomy. */
      const providerMessage =
        protectionEnabled !== false
          ? undefined
          : (getProviderErrorMessage(upstreamModelError, maxProviderErrorChars) ??
            getProviderErrorMessage(error, maxProviderErrorChars));
      /* `reason`, never `code`: the client reads a top-level `code` as the error's type. */
      const reason =
        getUpstreamFailureReason(upstreamModelError, status) ??
        getUpstreamFailureReason(error, status) ??
        (providerMessage != null && isConnectionError(providerMessage) ? 'unreachable' : undefined);
      return `${UPSTREAM_MODEL_ERROR_FALLBACK}\n${JSON.stringify({
        type: ErrorTypes.UPSTREAM_MODEL_ERROR,
        ...(status != null ? { status } : {}),
        ...(reason != null ? { reason } : {}),
        ...(providerMessage != null ? { message: providerMessage } : {}),
      })}`;
    },
    log(error: unknown, signal?: AbortSignal) {
      if (isAgentRunCancellation(error, signal)) {
        return;
      }

      const upstreamModelError = modelErrorTracker.getUpstreamModelError(error);
      if (upstreamModelError == null) {
        logger.error(genericMessage, getSafeErrorMetadata(error));
        return;
      }

      logger.error(
        `${source} Upstream model error`,
        getUpstreamModelErrorMetadata(upstreamModelError, responseMessageId),
      );
    },
  });
}

const TYPED_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ...Object.values(ErrorTypes),
  ...Object.values(ViolationTypes),
]);

type TypedErrorPayload = Record<string, unknown> & { type: string };

/** A host-thrown `{"type": ...}` payload whose type the client maps to localized copy. */
function parseTypedErrorMessage(message: string): TypedErrorPayload | undefined {
  if (!message.trimStart().startsWith('{')) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(message);
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined;
    }
    const type = (parsed as { type?: unknown }).type;
    return typeof type === 'string' && TYPED_ERROR_CODES.has(type)
      ? (parsed as TypedErrorPayload)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The typed payload as a reader may see it: credentials and emails are always redacted, and while
 * a content policy is active only the code and its numeric and boolean fields (a balance, a limit)
 * remain, since any string field may carry provider or submitted content.
 */
function getSafeTypedErrorText(
  message: string,
  payload: TypedErrorPayload,
  protectionEnabled: boolean,
): string {
  if (!protectionEnabled) {
    return redactMessage(message);
  }
  const safe: Record<string, unknown> = { type: payload.type };
  for (const [key, value] of Object.entries(payload)) {
    if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') {
      safe[key] = value;
    }
  }
  return JSON.stringify(safe);
}

/** The deployment config that decides whether a failure may show its own text. */
export interface GenerationErrorConfig {
  readonly filters?: FiltersConfig | null;
  readonly messageFilter?: { readonly pii?: MessageFilterPiiConfig | null } | null;
  readonly endpoints?: {
    readonly agents?: { readonly maxProviderErrorChars?: number } | null;
  } | null;
}

/**
 * The typed payload of a LangChain-classified provider failure, or `undefined` for any other error.
 * The provider's message rides along as `info`, bounded by `endpoints.agents.maxProviderErrorChars`,
 * only while no content policy is active; `formatProviderMessage` applies the caller's redaction.
 */
export function resolveClassifiedProviderError(
  error: unknown,
  appConfig: GenerationErrorConfig | null | undefined,
  formatProviderMessage?: (message: string) => string,
): string | undefined {
  return safelyResolveLangChainError(error, {
    includeProviderMessage: !hasModelBoundContentProtection(
      appConfig?.filters,
      appConfig?.messageFilter?.pii,
    ),
    maxProviderErrorChars: appConfig?.endpoints?.agents?.maxProviderErrorChars,
    formatProviderMessage,
  });
}

/**
 * The error text a failed generation publishes and persists on its error row, under the same rule
 * the run's content error parts follow. Host-authored outcomes keep their wording: a typed
 * `{"type": ...}` payload (redacted, and reduced to its code and numeric fields under a content policy), a LangChain-classified provider failure (with the provider's redacted message as `info` when no
 * content policy is active), or a content policy block.
 * Any other exception may echo submitted content, so while a content policy is active the turn
 * carries `fallback`; otherwise it carries the message with URLs, credentials (API keys, tokens, auth headers) and email
 * addresses redacted. The exception
 * itself reaches the logs only through `getSafeErrorMetadata`.
 */
export function getUserFacingGenerationError(
  error: unknown,
  appConfig: GenerationErrorConfig | null | undefined,
  fallback: string,
): string {
  const policyError = getContentFilterError(error);
  if (policyError != null) {
    return policyError.message;
  }
  const message = error instanceof Error ? error.message : undefined;
  const protectionEnabled = hasModelBoundContentProtection(
    appConfig?.filters,
    appConfig?.messageFilter?.pii,
  );
  const typed = message != null ? parseTypedErrorMessage(message) : undefined;
  if (message != null && typed != null) {
    return getSafeTypedErrorText(message, typed, protectionEnabled);
  }
  const classified = resolveClassifiedProviderError(error, appConfig, (text) =>
    redactMessage(getSafeErrorText(text)),
  );
  if (classified != null) {
    return classified;
  }
  if (message == null || protectionEnabled) {
    return fallback;
  }
  const trimmed = message.trim();
  return trimmed === '' ? fallback : redactMessage(getSafeErrorText(trimmed));
}
