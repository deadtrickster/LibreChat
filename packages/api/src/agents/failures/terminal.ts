import { redactMessage } from '@librechat/data-schemas';
import { ToolResultProtectionError } from '@librechat/agents';
import {
  ErrorTypes,
  ViolationTypes,
  stripLangChainTroubleshootingUrl,
} from 'librechat-data-provider';
import type { FiltersConfig, MessageFilterPiiConfig } from 'librechat-data-provider';
import type { AssistantConfig } from '../../protection/assistant';
import type { SafeErrorMetadata } from '../../utils/errors';
import type { ModelErrorTrackerCallback } from './tracker';
import type { LangChainErrorOptions } from '../errors';
import type { ModelCallEnd, ModelStreamEnd } from '../errors';
import {
  getStackFrames,
  isInternalModelFault,
  getInternalModelFault,
  readModelCallEnd,
  judgeModelStreamEnd,
  modelStreamEndError,
  resolveLangChainError,
  getModelStreamFailure,
  resolveModelStreamError,
  getProviderErrorMessage,
} from '../errors';
import {
  requiresAssistantProtection,
  isAssistantProtectionError,
} from '../../protection/assistant';
import { getSafeErrorText, getSafeErrorMetadata, isOwnedAbortError } from '../../utils/errors';
import { hasModelBoundContentProtection } from '../../middleware/modelBoundContent';
import { getContentFilterError } from '../../middleware/contentFilter';
import { traceIdForMessage } from '../../langfuse/trace';
import { isOutputTruncationError } from '../truncation';
import { createModelErrorTracker } from './tracker';
import { getA2AFailure } from '../a2a/errors';

const UPSTREAM_MODEL_ERROR_CODE = 'UPSTREAM_MODEL_ERROR';
const UPSTREAM_MODEL_ERROR_ORIGIN = 'model_provider';
const UNKNOWN_UPSTREAM_MODEL_ERROR_TYPE = '_OTHER';
const UPSTREAM_MODEL_ERROR_FALLBACK = 'The model provider could not complete this request.';
const INTERNAL_MODEL_FAULT_CODE = 'MODEL_CALL_INTERNAL_ERROR';
const INTERNAL_MODEL_FAULT_ORIGIN = 'host';

function getOutputProtectionFailure(error: unknown): string | undefined {
  if (error instanceof ToolResultProtectionError) {
    return JSON.stringify({ type: ErrorTypes.TOOL_OUTPUT_WITHHELD });
  }
  if (isAssistantProtectionError(error)) {
    return JSON.stringify({ type: ErrorTypes.ASSISTANT_OUTPUT_WITHHELD });
  }
}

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

/** A model call that broke in our own code, logged apart from provider failures. */
export interface InternalModelFaultMetadata extends SafeErrorMetadata {
  readonly errorCode: typeof INTERNAL_MODEL_FAULT_CODE;
  readonly errorOrigin: typeof INTERNAL_MODEL_FAULT_ORIGIN;
  /** The runtime fault class, such as `TypeError`. */
  readonly errorType: string;
  /** Call sites only; the fault's message may quote a value and is never logged. */
  readonly frames: readonly string[];
  readonly traceId?: string;
}

export interface TerminalRunErrorLogger {
  error(
    message: string,
    metadata?: SafeErrorMetadata | UpstreamModelErrorMetadata | InternalModelFaultMetadata,
  ): void;
}

/** What an ingress adds to its failure's log line; never text of the error itself. */
export interface TerminalRunErrorDetails {
  readonly responseId?: string;
  readonly status?: number;
  readonly providerCode?: string;
}

export interface TerminalRunErrorObserver {
  readonly modelCallback: ModelErrorTrackerCallback & {
    readonly handleLLMEnd: (output: unknown) => void;
  };
  /** The error a model call of this run failed with, if it is what `error` comes from. */
  readonly getUpstreamModelError: (error: unknown) => object | null;
  readonly log: (error: unknown, signal?: AbortSignal, details?: TerminalRunErrorDetails) => void;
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
  return (
    isOwnedAbortError(error, signal) ||
    (signal?.aborted === true &&
      error instanceof ToolResultProtectionError &&
      error.code === 'cancelled')
  );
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
    ...getTraceMetadata(responseMessageId),
  };
}

function getTraceMetadata(responseMessageId?: string): { traceId?: string } {
  return typeof responseMessageId === 'string' && responseMessageId !== ''
    ? { traceId: traceIdForMessage(responseMessageId) }
    : {};
}

/** Metadata for a model call that broke in our code, or `undefined` for a provider failure. */
export function getInternalModelFaultMetadata(
  error: unknown,
  responseMessageId?: string,
): InternalModelFaultMetadata | undefined {
  const safeMetadata = getSafeErrorMetadata(error);
  const fault = getInternalModelFault(error, safeMetadata.status);
  if (fault == null) {
    return undefined;
  }
  return {
    ...safeMetadata,
    errorCode: INTERNAL_MODEL_FAULT_CODE,
    errorOrigin: INTERNAL_MODEL_FAULT_ORIGIN,
    errorType: fault,
    frames: getStackFrames(error),
    ...getTraceMetadata(responseMessageId),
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
    getUpstreamModelError: modelErrorTracker.getUpstreamModelError,
    getStreamEndError(options: { provider?: string; turnHasAnswer: boolean }) {
      const kind = judgeModelStreamEnd(lastModelEnd, options);
      return kind == null ? undefined : { kind, text: modelStreamEndError(kind) };
    },
    getUserFacingError(error: unknown, fallback: () => string) {
      const upstreamModelError = modelErrorTracker.getUpstreamModelError(error);
      const withheld =
        getOutputProtectionFailure(error) ?? getOutputProtectionFailure(upstreamModelError);
      if (withheld != null) return withheld;
      const remote = getA2AFailure(error, upstreamModelError);
      if (remote != null) return remote;
      if (isOutputTruncationError(error) || isOutputTruncationError(upstreamModelError)) {
        return JSON.stringify({ type: ErrorTypes.TOOL_CALL_TRUNCATED });
      }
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
      /** `internal` lets the client tell our own fault from a refusal it cannot explain, so it
       *  does not suggest leaving the conversation's files out of a failure they did not cause. */
      return `${UPSTREAM_MODEL_ERROR_FALLBACK}\n${JSON.stringify({
        type: ErrorTypes.UPSTREAM_MODEL_ERROR,
        ...(status != null ? { status } : {}),
        ...(isInternalModelFault(upstreamModelError, status) ? { internal: true } : {}),
        ...(reason != null ? { reason } : {}),
        ...(providerMessage != null ? { message: providerMessage } : {}),
      })}`;
    },
    log(error: unknown, signal?: AbortSignal, details?: TerminalRunErrorDetails) {
      if (isAgentRunCancellation(error, signal)) {
        return;
      }

      const upstreamModelError = modelErrorTracker.getUpstreamModelError(error);
      if (
        upstreamModelError == null ||
        getOutputProtectionFailure(error) != null ||
        getOutputProtectionFailure(upstreamModelError) != null
      ) {
        logger.error(genericMessage, { ...getSafeErrorMetadata(error), ...details });
        return;
      }

      const fault = getInternalModelFaultMetadata(upstreamModelError, responseMessageId);
      if (fault != null) {
        logger.error(`${source} Model call failed in host code`, { ...fault, ...details });
        return;
      }

      logger.error(`${source} Upstream model error`, {
        ...getUpstreamModelErrorMetadata(upstreamModelError, responseMessageId),
        ...details,
      });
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
export interface GenerationErrorConfig extends AssistantConfig {
  readonly filters?: FiltersConfig | null;
  readonly messageFilter?: { readonly pii?: MessageFilterPiiConfig | null } | null;
  readonly endpoints?: {
    readonly agents?: { readonly maxProviderErrorChars?: number } | null;
  } | null;
}

export function hasGenerationContentProtection(appConfig?: GenerationErrorConfig | null): boolean {
  return (
    requiresAssistantProtection(appConfig) ||
    hasModelBoundContentProtection(appConfig?.filters, appConfig?.messageFilter?.pii)
  );
}

/** User-facing fallback for an Agent chat run that failed outside the provider. */
export function getUserFacingRequestError(
  baseMessage: string,
  error: Error | undefined,
  appConfig?: GenerationErrorConfig | null,
): string {
  if (error?.name === 'ManualSummarizationSkippedError') {
    const { reason } = error as Error & { reason?: string };
    return JSON.stringify({ type: ErrorTypes.COMPACTION_SKIPPED, reason });
  }
  const withheld = getOutputProtectionFailure(error);
  if (withheld != null) return withheld;
  const remote = getA2AFailure(error);
  if (remote != null) return remote;
  if (isOutputTruncationError(error)) {
    return JSON.stringify({ type: ErrorTypes.TOOL_CALL_TRUNCATED });
  }
  if (hasGenerationContentProtection(appConfig) || !error?.message) return baseMessage;
  const classified = resolveClassifiedProviderError(error, appConfig);
  if (classified != null) return classified;
  const message = stripLangChainTroubleshootingUrl(error.message);
  return message ? `${baseMessage}: ${message}` : baseMessage;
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
    includeProviderMessage: !hasGenerationContentProtection(appConfig),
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
  const withheld = getOutputProtectionFailure(error);
  if (withheld != null) return withheld;
  const remote = getA2AFailure(error);
  if (remote != null) return remote;
  if (isOutputTruncationError(error)) {
    return JSON.stringify({ type: ErrorTypes.TOOL_CALL_TRUNCATED });
  }
  const policyError = getContentFilterError(error);
  if (policyError != null) {
    return policyError.message;
  }
  const message = error instanceof Error ? error.message : undefined;
  const protectionEnabled = hasGenerationContentProtection(appConfig);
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
