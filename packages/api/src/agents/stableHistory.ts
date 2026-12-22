import { Providers, getChatModelClass } from '@librechat/agents';
import type { AppConfig } from '@librechat/data-schemas';
import type { TEndpoint } from 'librechat-data-provider';

/**
 * Key set on the OpenAI client configuration of an endpoint with `customParams.stableHistory`.
 * The LangChain completions delegate keeps its configuration, so the replay patch can tell
 * which model instances it applies to.
 */
export const STABLE_HISTORY_CONFIG_KEY = 'stableHistory';

type CustomParams =
  | { stableHistory?: boolean; includeReasoningHistory?: boolean }
  | undefined
  | null;

/** Whether an endpoint's `customParams` turn on byte-stable history. */
export function isStableHistoryEnabled(customParams: CustomParams): boolean {
  return customParams?.stableHistory === true;
}

/** Whether persisted reasoning is rebuilt into history: `includeReasoningHistory` or `stableHistory`. */
export function resolveIncludeReasoningHistory(customParams: CustomParams): boolean | undefined {
  if (isStableHistoryEnabled(customParams)) {
    return true;
  }
  return customParams?.includeReasoningHistory;
}

/**
 * The time prompt variables resolve against. A stable-history endpoint uses the conversation's
 * creation time, so the system prompt does not change between turns and the cached prefix holds.
 */
export function resolvePromptTime({
  stableHistory,
  turnStartedAt,
  conversationCreatedAt,
}: {
  stableHistory: boolean;
  turnStartedAt?: number;
  conversationCreatedAt?: string;
}): number | string | undefined {
  if (stableHistory && conversationCreatedAt != null) {
    const anchored = Date.parse(conversationCreatedAt);
    if (!Number.isNaN(anchored)) {
      return anchored;
    }
  }
  return turnStartedAt;
}

/** Whether the custom endpoint behind a provider name turns on byte-stable history. */
export function isStableHistoryProvider(
  provider: string | undefined | null,
  appConfig: AppConfig | undefined,
): boolean {
  if (!provider) {
    return false;
  }
  const custom = appConfig?.endpoints?.custom as Partial<TEndpoint>[] | undefined;
  const config = custom?.find((endpoint) => endpoint?.name === provider);
  return isStableHistoryEnabled(config?.customParams);
}

type ReplayMessage = { role?: string; reasoning_content?: unknown };
type SourceMessage = {
  getType?: () => string;
  additional_kwargs?: Record<string, unknown>;
};

/**
 * Copies each assistant message's `reasoning_content` from the LangChain message it was converted
 * from into the outgoing request. The converter only sends it on tool-call turns, so a past
 * text-only answer would render without its thinking and the server's cached prefix would end
 * there. Request and source must align one to one; anything else is left as it is.
 */
export function replayReasoningContent(
  requestMessages: ReplayMessage[] | undefined,
  sourceMessages: SourceMessage[] | undefined,
): number {
  if (!Array.isArray(requestMessages) || !Array.isArray(sourceMessages)) {
    return 0;
  }
  if (requestMessages.length !== sourceMessages.length) {
    return 0;
  }
  for (let i = 0; i < requestMessages.length; i++) {
    const isAssistant = requestMessages[i]?.role === 'assistant';
    const isAI = sourceMessages[i]?.getType?.() === 'ai';
    if (isAssistant !== isAI) {
      return 0;
    }
  }
  let restored = 0;
  for (let i = 0; i < requestMessages.length; i++) {
    const request = requestMessages[i];
    if (request.role !== 'assistant' || request.reasoning_content != null) {
      continue;
    }
    const reasoning = sourceMessages[i].additional_kwargs?.reasoning_content;
    if (typeof reasoning === 'string' && reasoning !== '') {
      request.reasoning_content = reasoning;
      restored++;
    }
  }
  return restored;
}

type CompletionsPrototype = {
  _streamResponseChunks: (
    messages: SourceMessage[],
    options: object,
    runManager?: unknown,
  ) => AsyncGenerator<unknown>;
  completionWithRetry: (request: { messages?: ReplayMessage[] }, options?: object) => unknown;
  clientConfig?: Record<string, unknown>;
};

const PATCHED = Symbol.for('librechat:stableHistoryReplay');

/**
 * Patches the OpenAI chat-completions delegate once so that instances whose configuration carries
 * `stableHistory` resend every past assistant turn with its reasoning. Other instances are not
 * touched. Returns false when the delegate cannot be found.
 */
export function installStableHistoryReplay(): boolean {
  let proto: CompletionsPrototype & { [PATCHED]?: boolean };
  try {
    const ChatOpenAI = getChatModelClass(Providers.OPENAI) as unknown as new (
      fields: Record<string, unknown>,
    ) => { completions?: object };
    const probe = new ChatOpenAI({ apiKey: 'unused', model: 'unused' });
    if (probe.completions == null) {
      return false;
    }
    proto = Object.getPrototypeOf(probe.completions);
  } catch {
    return false;
  }
  if (proto[PATCHED] === true) {
    return true;
  }
  if (
    typeof proto._streamResponseChunks !== 'function' ||
    typeof proto.completionWithRetry !== 'function'
  ) {
    return false;
  }

  const sources = new WeakMap<object, SourceMessage[]>();
  const stream = proto._streamResponseChunks;
  const complete = proto.completionWithRetry;

  proto._streamResponseChunks = function (
    this: CompletionsPrototype,
    messages: SourceMessage[],
    options: object,
    runManager?: unknown,
  ) {
    if (this.clientConfig?.[STABLE_HISTORY_CONFIG_KEY] === true && options != null) {
      sources.set(options, messages);
    }
    return stream.call(this, messages, options, runManager);
  };
  proto.completionWithRetry = function (
    this: CompletionsPrototype,
    request: { messages?: ReplayMessage[] },
    options?: object,
  ) {
    const source = options != null ? sources.get(options) : undefined;
    if (source != null && this.clientConfig?.[STABLE_HISTORY_CONFIG_KEY] === true) {
      replayReasoningContent(request?.messages, source);
    }
    return complete.call(this, request, options);
  };
  proto[PATCHED] = true;
  return true;
}
