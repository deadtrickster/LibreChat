/**
 * Keeps a shared artifact current: whenever a message is saved in a
 * conversation with tracked shares, the artifact blocks in it are parsed and
 * any whose content changed are published again to the same artifactd id.
 *
 * Runs off the save path (fire-and-forget): a slow or failing artifactd must
 * never slow or fail a chat turn. Idempotent by content hash.
 *
 * When LibreChat's Mongo becomes a replica set, a change stream on `messages`
 * can replace the saveMessage/updateMessage wrapper installed here; this stays
 * the fallback for a standalone Mongo.
 */
const { logger } = require('@librechat/data-schemas');
const publish = require('./publish');
const store = require('./shareStore');

function artifactdConfig() {
  const baseUrl = process.env.ARTIFACTD_URL?.trim();
  const token = process.env.ARTIFACTD_TOKEN?.trim();
  if (!baseUrl || !token) {
    return null;
  }
  return { baseUrl, token };
}

function resolveDb(db) {
  if (db && typeof db.getConvo === 'function') {
    return db;
  }
  try {
    /* Required lazily: this module is loaded by ~/models itself. */
    return require('~/models');
  } catch {
    return db;
  }
}

async function conversationTags(db, userId, conversationId) {
  if (!db || typeof db.getConvo !== 'function' || !userId || !conversationId) {
    return [];
  }
  try {
    const convo = await db.getConvo(userId, conversationId);
    return Array.isArray(convo?.tags) ? convo.tags : [];
  } catch (error) {
    logger.warn('[artifactsShare] could not read conversation tags', error);
    return [];
  }
}

/** Record a share once the Share route has published it. Never throws: the
 *  publish already succeeded, a bookkeeping miss must not turn it into a 502. */
async function recordShare({
  artifactdId,
  conversationId,
  identifier,
  user,
  title,
  type,
  content,
  version,
}) {
  if (!artifactdId) {
    return null;
  }
  try {
    return await store.recordShare({
      artifactdId,
      conversationId,
      identifier: identifier ?? '',
      user: user ?? '',
      title: title ?? '',
      type: type ?? '',
      lastContentHash: publish.contentHash(type, content),
      lastVersion: version ?? null,
    });
  } catch (error) {
    logger.warn('[artifactsShare] could not record the share', error);
    return null;
  }
}

/** Which tracked share a parsed block belongs to, if any. */
function findShare(shares, block, user) {
  const identifier = block.identifier ?? '';
  const candidates = shares.filter(
    (share) =>
      (share.identifier ?? '') === identifier &&
      (!share.user || !user || String(share.user) === String(user)),
  );
  if (candidates.length <= 1 || identifier !== '') {
    return candidates[0];
  }
  /* Shares made without an identifier are keyed by their title in the id. */
  return candidates.find((share) => (share.title ?? '') === (block.title ?? '')) ?? candidates[0];
}

/**
 * Republish every shared artifact whose content changed in this message.
 * Returns the publishes it made (for tests); errors are logged, never thrown.
 */
async function syncSharedArtifactsForMessage(message, userId, db) {
  const config = artifactdConfig();
  if (!config || !message) {
    return [];
  }
  try {
    let candidate = message;
    const user = candidate.user ? String(candidate.user) : userId;
    const conversationId = candidate.conversationId;
    if (!conversationId) {
      return [];
    }
    const data = resolveDb(db);
    const hasBody =
      (Array.isArray(candidate.content) && candidate.content.length > 0) ||
      typeof candidate.text === 'string';
    if (!hasBody && candidate.messageId && typeof data?.getMessage === 'function') {
      const full = await data.getMessage({ user, messageId: candidate.messageId });
      if (full) {
        candidate = full;
      }
    }

    const blocks = publish.extractArtifactBlocks(candidate);
    if (blocks.length === 0) {
      return [];
    }
    const shares = await store.getSharesForConversation(conversationId);
    if (!Array.isArray(shares) || shares.length === 0) {
      return [];
    }

    const publishedIds = [];
    for (const block of blocks) {
      const share = findShare(shares, block, user);
      if (!share) {
        continue;
      }
      const previousHash = share.lastContentHash ?? null;
      const nextHash = publish.contentHash(block.type, block.content);
      if (nextHash === previousHash) {
        continue;
      }
      const claimed = await store.claimShareContent({
        artifactdId: share.artifactdId,
        previousHash,
        nextHash,
      });
      if (!claimed) {
        continue;
      }
      const title = block.title || share.title;
      try {
        const tags = await conversationTags(data, user, conversationId);
        const files = publish.artifactFiles(block.type, block.content, title);
        const meta = publish.buildPublishMeta({
          title,
          identifier: share.identifier,
          conversationId,
          tags,
          files,
          hashSource: `${title ?? ''}\n${block.content}`,
        });
        /* Same id the share created: a share without an identifier hashed its
         * content into the id, which would otherwise change on every edit. */
        meta.id = share.artifactdId;
        const published = await publish.publishToArtifactd({ ...config, meta, files });
        await store.updateShareVersion({
          artifactdId: share.artifactdId,
          version: published.version,
        });
        publishedIds.push(share.artifactdId);
      } catch (error) {
        logger.warn(
          `[artifactsShare] could not republish shared artifact ${share.artifactdId}`,
          error,
        );
        try {
          await store.revertShareHash({
            artifactdId: share.artifactdId,
            nextHash,
            previousHash,
          });
        } catch (revertError) {
          logger.warn('[artifactsShare] could not revert the share hash', revertError);
        }
      }
    }
    return publishedIds;
  } catch (error) {
    logger.warn('[artifactsShare] shared-artifact update failed', error);
    return [];
  }
}

function queueSync(message, userId, db) {
  if (!message) {
    return;
  }
  try {
    void syncSharedArtifactsForMessage(message, userId, db).catch((error) => {
      logger.warn('[artifactsShare] shared-artifact update failed', error);
    });
  } catch (error) {
    logger.warn('[artifactsShare] shared-artifact update failed', error);
  }
}

/**
 * Wrap the message write methods once so every save/update in the api is
 * followed by a share sync, still off the request path.
 */
function installShareUpdates(methods, db = methods) {
  if (!methods || typeof methods !== 'object') {
    return methods;
  }
  if (typeof methods.saveMessage === 'function' && !methods.saveMessage.__artifactdShareHook) {
    const saveMessage = methods.saveMessage;
    const wrapped = async function (ctx, params, metadata) {
      const saved = await saveMessage.call(this, ctx, params, metadata);
      try {
        queueSync(saved, ctx?.userId ?? saved?.user, db);
      } catch (error) {
        logger.warn('[artifactsShare] could not queue a share sync', error);
      }
      return saved;
    };
    wrapped.__artifactdShareHook = true;
    methods.saveMessage = wrapped;
  }
  if (typeof methods.updateMessage === 'function' && !methods.updateMessage.__artifactdShareHook) {
    const updateMessage = methods.updateMessage;
    const wrapped = async function (userId, message, metadata) {
      const updated = await updateMessage.call(this, userId, message, metadata);
      try {
        if (updated && (message?.text != null || message?.content != null)) {
          queueSync(
            message?.content != null ? { ...updated, content: message.content } : updated,
            userId,
            db,
          );
        }
      } catch (error) {
        logger.warn('[artifactsShare] could not queue a share sync', error);
      }
      return updated;
    };
    wrapped.__artifactdShareHook = true;
    methods.updateMessage = wrapped;
  }
  return methods;
}

module.exports = {
  recordShare,
  syncSharedArtifactsForMessage,
  installShareUpdates,
};
