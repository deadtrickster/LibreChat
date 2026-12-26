import type { ConversationMethods } from '@librechat/data-schemas';
import type { FiltersConfig } from 'librechat-data-provider';
import type { DiscordTriggerRequest } from '~/channels/discord/ask';
import type { TurnConversationRequest } from '~/conversations/save';
import type { AssistantConfig } from '~/protection/assistant';
import { isDiscordAsk, discordAskTitle } from '~/channels/discord/ask';
import { allowsAssistantSideEffects } from '~/protection/assistant';
import { getConversationWriteContext } from '~/conversations/save';
import { publishConversationTitle } from '~/conversations/title';
import { resolveConversationTitle } from '~/protection/title';
import { getOutboundTimeoutMs } from '~/utils/timeouts';
import { getSafeErrorMetadata } from '~/utils/errors';
import { firstWordsTitle, guardGeneratedTitle, isLowContentMessage } from '~/utils/titleFallback';
import { isEnabled } from '~/utils/common';

/** The agent client's title call: from the user's text alone (`immediate`), or with the reply. */
export type TitleClient = {
  options?: { titleConvo?: boolean };
  titleConvo: (input: {
    text: string;
    abortController: AbortController;
    immediate: boolean;
  }) => Promise<string | null | undefined>;
};

/** The request fields title generation reads: its config, retention and owner. */
export type TitleRequest = TurnConversationRequest &
  DiscordTriggerRequest & {
    config?: TurnConversationRequest['config'] &
      AssistantConfig & { filters?: FiltersConfig; timeouts?: { titleMs?: number } };
  };

export type TitleEnvironment = { TITLE_CONVO?: string };

/** Without a resolved client, only request-wide policy can rule out a title. */
export function allowsAgentTitle(
  req: TitleRequest,
  env?: TitleEnvironment,
  enabled?: boolean,
): boolean {
  if (req.body?.isTemporary) {
    return false;
  }
  if (isDiscordAsk(req)) {
    return true;
  }
  return isEnabled(env?.TITLE_CONVO ?? true) && allowsAssistantSideEffects(req.config, enabled);
}

export type TitleGeneration = {
  text: string;
  client?: TitleClient | null;
  immediate?: boolean;
  /** Cancels the title model call. */
  signal?: AbortSignal;
};

type Logger = {
  debug: (message: string) => void;
  warn: (message: string) => void;
  error: (message: string, metadata: ReturnType<typeof getSafeErrorMetadata>) => void;
};

/** A chat with no model title is named by its first prompt, so untitled chats do not pile up
 *  as identical "New Chat" rows. */
export function fallbackTitleFromText(text: unknown): string {
  const line = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!line) {
    return '';
  }
  return line.length > 40 ? `${line.substring(0, 37)}...` : line;
}

/**
 * Generates an Agent conversation's title without saving it, or returns `undefined` when titles
 * are off (`TITLE_CONVO`, output protection) or the conversation is temporary. An endpoint with
 * `titleConvo: false`, a low-content message or a failed model call is named by the message's
 * own words. The title policy (filters) is already applied.
 */
export async function generateAgentTitle(
  deps: {
    logger: Logger;
    env?: TitleEnvironment;
    /** Name an untitled chat by its first prompt (the chat); off, a caller keeps its own. */
    firstPromptFallback?: boolean;
  },
  req: TitleRequest,
  { text, client, immediate = false, signal }: TitleGeneration,
): Promise<string | undefined> {
  if (isDiscordAsk(req) && !req.body?.isTemporary) {
    return (
      resolveConversationTitle({
        filters: req.config?.filters,
        candidate: discordAskTitle(text),
        fallback: 'Discord question',
      }) ?? undefined
    );
  }
  /* The endpoint's `titleConvo: false` turns off the model call only: such a chat is still
   * named by its first prompt. Temporary chats, `TITLE_CONVO` and output protection rule out any
   * title. */
  if (typeof client?.titleConvo !== 'function' || !allowsAgentTitle(req, deps.env, true)) {
    return undefined;
  }
  const policy = (candidate: string) =>
    candidate
      ? (resolveConversationTitle({ filters: req.config?.filters, candidate }) ?? undefined)
      : undefined;
  const fallbacks = deps.firstPromptFallback !== false;
  if (client.options?.titleConvo === false) {
    return fallbacks ? policy(fallbackTitleFromText(text)) : undefined;
  }
  /* A message with too little to name is named by its own words: asked anyway, the titler
   * echoes its instructions. */
  const ownWords = fallbacks && isLowContentMessage(text) ? firstWordsTitle(text) : '';
  if (ownWords !== '') {
    return policy(ownWords);
  }

  const abortController = new AbortController();
  const abort = () => abortController.abort();
  if (signal?.aborted) {
    abort();
  } else {
    signal?.addEventListener('abort', abort, { once: true });
  }
  try {
    const generated = await client.titleConvo({ text, abortController, immediate });
    /* A stopped turn or a missed deadline surfaces no title at all, not even the fallback. */
    if (signal?.aborted) {
      return undefined;
    }
    /* A title that echoes the titler's instructions is replaced by the message's own words; no
     * title at all falls back to the first prompt. */
    const candidate =
      (generated ? guardGeneratedTitle(text, generated) : '') ||
      (fallbacks ? fallbackTitleFromText(text) : '');
    if (!candidate) {
      deps.logger.debug('[generateTitle] No title generated');
      return undefined;
    }
    return policy(candidate);
  } catch (error) {
    deps.logger.error('[generateTitle] Title call failed', getSafeErrorMetadata(error));
    return signal?.aborted || !fallbacks ? undefined : policy(fallbackTitleFromText(text));
  } finally {
    signal?.removeEventListener('abort', abort);
    abort();
  }
}

/**
 * Generates and saves a title in one step, for a resumed approval turn that waits for it and
 * reports it on its own stream. The model call runs under the configured `titleMs` deadline.
 */
export async function publishAgentTitle(
  deps: Pick<ConversationMethods, 'saveConvo' | 'getConvo'> & {
    titleCache: Parameters<typeof publishConversationTitle>[0]['titleCache'];
    logger: Logger;
    env?: TitleEnvironment;
  },
  req: TitleRequest,
  {
    conversationId,
    onTitleGenerated,
    ...generation
  }: Omit<TitleGeneration, 'signal' | 'immediate'> & {
    conversationId?: string;
    onTitleGenerated?: (event: { conversationId: string; title: string }) => Promise<void> | void;
  },
): Promise<void> {
  if (!conversationId) {
    deps.logger.warn('[addTitle] Missing conversationId; skipping title generation');
    return;
  }
  try {
    const title = await generateAgentTitle(deps, req, {
      ...generation,
      signal: AbortSignal.timeout(getOutboundTimeoutMs(req.config, 'titleMs')),
    });
    if (title == null) {
      return;
    }
    await publishConversationTitle(deps, {
      ctx: getConversationWriteContext(req),
      conversationId,
      title,
      onTitleGenerated,
    });
  } catch (error) {
    deps.logger.error('[addTitle] Title publication failed', getSafeErrorMetadata(error));
  }
}
