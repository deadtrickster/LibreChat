const {
  isEnabled,
  firstWordsTitle,
  raceWithTimeout,
  guardGeneratedTitle,
  isLowContentMessage,
  publishConversationTitle,
} = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { CacheKeys } = require('librechat-data-provider');
const getLogStores = require('~/cache/getLogStores');
const { saveConvo, getConvo } = require('~/models');

/** A chat with no model title is named by its first prompt, so untitled chats do not pile up
 *  as identical "New Chat" rows. */
const fallbackTitleFromText = (text) => {
  const line = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!line) {
    return '';
  }
  return line.length > 40 ? `${line.substring(0, 37)}...` : line;
};

/**
 * Generates an Agent conversation's title without saving it; the chat hands this to the
 * conversation's title task, which owns the deadline, the save and delivery.
 * @param {ServerRequest} req
 * @param {{ text: string, client: AgentClient, immediate?: boolean, signal?: AbortSignal }} params
 * @returns {Promise<string | undefined>}
 */
const generateTitle = (req, params) =>
  generateAgentTitle({ logger, env: process.env }, req, params);

  if (client.options.titleConvo === false) {
    return;
  }

  // Skip title generation for temporary conversations
  if (req?.body?.isTemporary) {
    return;
  }

  const convoId = conversationId ?? response?.conversationId;
  if (!convoId) {
    logger.warn('[addTitle] Missing conversationId; skipping title generation');
    return;
  }

  const titleCache = getLogStores(CacheKeys.GEN_TITLE);
  const key = `${req.user.id}-${convoId}`;
  try {
    let titlePromise;
    let abortController = new AbortController();
    /** Propagate a request abort (Stop) to the title generation so a cancelled
     *  turn does not consume the title model or surface a title. */
    if (signal) {
      if (signal.aborted) {
        abortController.abort();
      } else {
        signal.addEventListener('abort', () => abortController.abort(), { once: true });
      }
    }
    /* A message with too little to name is named by its own words: asked anyway, the titler
     * echoes its instructions. */
    const ownWords = isLowContentMessage(text) ? firstWordsTitle(text) : '';
    if (!modelTitles) {
      titlePromise = Promise.resolve(null);
    } else if (ownWords !== '') {
      titlePromise = Promise.resolve(ownWords);
    } else if (client && typeof client.titleConvo === 'function') {
      titlePromise = raceWithTimeout(
        client
          .titleConvo({
            text,
            abortController,
            immediate,
          })
          .catch((error) => {
            logger.error('Client title error:', error);
          }),
        45000,
        logger,
        'Title generation',
      );
    } else {
      return;
    }

    /* A title that echoes the titler's instructions is replaced by the message's own words; no title
     * at all falls through to the first prompt below. */
    const raw = await titlePromise;
    const generatedTitle = raw ? guardGeneratedTitle(text, raw) : '';
    if (!abortController.signal.aborted) {
      abortController.abort();
    }

    if (!generatedTitle) {
      logger.debug(`[${key}] No title generated`);
      return;
    }

    const title = resolveConversationTitle(req, generatedTitle);
    if (title == null) {
      return;
    }

    await publishConversationTitle(
      { saveConvo, getConvo, titleCache },
      {
        ctx: {
          userId: req?.user?.id,
          isTemporary: req?.resolvedConversation?.isTemporary ?? req?.body?.isTemporary,
          expiredAt: req?.resolvedConversation?.expiredAt,
          interfaceConfig: req?.config?.interfaceConfig,
        },
        conversationId: convoId,
        title,
        convoReady,
        discardSignal,
        signal,
        onTitleGenerated,
      },
    );
  } catch (error) {
    logger.error('Error generating title:', error);
  }
};

module.exports = addTitle;
module.exports.fallbackTitleFromText = fallbackTitleFromText;
