const { isEnabled, withContextAnchorSelect } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { Constants, ViolationTypes, Time } = require('librechat-data-provider');
const denyRequest = require('~/server/middleware/denyRequest');
const { logViolation, getLogStores } = require('~/cache');
const { searchConversation } = require('~/models');
const Collab = require('~/server/services/Collab');

const { USE_REDIS, CONVO_ACCESS_VIOLATION_SCORE: score = 0 } = process.env ?? {};

/** A member list that cannot be read is not a list without this person in it. */
const MEMBERS_UNAVAILABLE = {
  type: 'collab_members_unavailable',
  error: 'collab_members_unavailable',
  message: 'This chat’s member list could not be read. Try again in a moment.',
};

/** A request that asks for a turn rather than a change to the conversation's settings. */
const isTurnRequest = (body) =>
  typeof body?.text === 'string' ||
  body?.isContinued === true ||
  body?.isRegenerate === true ||
  body?.editedContent != null;

/**
 * Helper function to get conversationId from different request body structures.
 * @param {Object} body - The request body.
 * @returns {string|undefined} The conversationId.
 */
const getConversationId = (body) => {
  return body.conversationId ?? body.arg?.conversationId;
};

/**
 * Middleware to validate user's authorization for a conversation.
 *
 * This middleware checks if a user has the right to access a specific conversation.
 * If the user doesn't have access, an error is returned. If the conversation doesn't exist,
 * a not found error is returned. If the access is valid, the middleware allows the request to proceed.
 * If the `cache` store is not available, the middleware will skip its logic.
 *
 * @function
 * @param {ServerRequest} req - Express request object containing user information.
 * @param {Express.Response} res - Express response object.
 * @param {function} next - Express next middleware function.
 * @throws {Error} Throws an error if the user doesn't have access to the conversation.
 */
const checkConvoAccess = async (req, res, next, select) => {
  const namespace = ViolationTypes.CONVO_ACCESS;
  const cache = getLogStores(namespace);

  const conversationId = getConversationId(req.body);

  if (!conversationId || conversationId === Constants.NEW_CONVO) {
    req.resolvedConversation = null;
    return next();
  }

  const userId = req.user?.id ?? req.user?._id ?? '';
  const type = ViolationTypes.CONVO_ACCESS;
  const key = `${isEnabled(USE_REDIS) ? namespace : ''}:${userId}:${conversationId}`;

  try {
    if (cache) {
      const cachedAccess = await cache.get(key);
      // An access marker contains no retention policy. Resolve it once at admission
      // when independent deadlines are active, then reuse the document downstream.
      const needsRetention =
        req.config?.interfaceConfig?.retentionMode === 'all' &&
        req.config.interfaceConfig.generalChatRetention !== undefined;
      if (cachedAccess === 'authorized' && !needsRetention) {
        return next();
      }
    }

    /** One read serves the subagent guard, agent initialization, and the first save via
     *  `req.resolvedConversation`. `messages` is the only unbounded field and no consumer
     *  reads it, so it stays excluded — ownership is not yet known at this point. */
    const conversation = await searchConversation(conversationId, select);

    if (!conversation) {
      req.resolvedConversation = null;
      return next();
    }

    if (conversation.user !== userId || conversation.collabOwner) {
      return await validateSharedConvoAccess(req, res, next, conversationId, userId);
    }

    if (conversation.user !== userId) {
      const errorMessage = {
        type,
        error: 'User not authorized for this conversation',
      };

      if (cache) {
        await logViolation(req, res, type, errorMessage, score);
      }
      return await denyRequest(req, res, errorMessage, false);
    }

    if (cache) {
      /** The marker only short-circuits the next check; the violations store is file-backed
       *  without Redis and its debounced write takes ~100ms, so it must not gate this request. */
      cache.set(key, 'authorized', Time.TEN_MINUTES).catch((error) => {
        logger.warn('[validateConvoAccess] Failed to cache conversation access', error);
      });
    }
    req.resolvedConversation = conversation;
    next();
  } catch (error) {
    console.error('Error validating conversation access:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

const validateConvoAccess = (req, res, next) =>
  checkConvoAccess(req, res, next, '-messages +sessionStarted');

/** Chat ingress: the turn context anchor is read with the conversation, not in a read of its own. */
const validateChatConvoAccess = (req, res, next) =>
  checkConvoAccess(
    req,
    res,
    next,
    withContextAnchorSelect(req.config, '-messages +sessionStarted'),
  );

/**
 * Shared conversations: the owner proceeds with their own document, a member with their seat.
 * Neither is cached, so removing a member cuts access on the next request.
 */
async function validateSharedConvoAccess(req, res, next, conversationId, userId) {
  const access = await Collab.resolveAccess(conversationId, userId);
  if (access.unavailable) {
    return res.status(503).json(MEMBERS_UNAVAILABLE);
  }
  if (access.role === 'owner') {
    req.resolvedConversation = access.ownerConvo;
    if (access.shared) {
      req.collab = {
        role: 'owner',
        ownerId: userId,
        conversationId,
        authorIds: Collab.getAuthorIds(access.ownerConvo),
        selection: Collab.selectionOf(access.ownerConvo),
        replies: Collab.effectiveReplies(access.ownerConvo, access.humanCount),
      };
    }
    return next();
  }
  if (access.role === 'member') {
    const seat = access.seat ?? (await Collab.ensureSeat(access, userId));
    req.resolvedConversation = seat;
    req.collab = {
      role: 'member',
      ownerId: access.ownerId,
      conversationId,
      authorIds: [...new Set([...Collab.getAuthorIds(access.ownerConvo), userId])],
      selection: Collab.selectionOf(access.ownerConvo),
      replies: Collab.effectiveReplies(access.ownerConvo, access.humanCount),
    };
    return next();
  }
  if (access.seat && Collab.isSeat(access.seat)) {
    await Collab.dropSeat(conversationId, userId);
  }
  /* A turn refused here is a send the sender's page shows as failed: leave the line in the
   * chat and the warning, so the next such case is not blind after a reload. */
  if (isTurnRequest(req.body)) {
    await Collab.refuseTurn({
      conversationId,
      user: req.user,
      type: ViolationTypes.CONVO_ACCESS,
      status: 403,
    });
  }
  const errorMessage = {
    type: ViolationTypes.CONVO_ACCESS,
    error: 'User not authorized for this conversation',
  };
  if (getLogStores(ViolationTypes.CONVO_ACCESS)) {
    await logViolation(req, res, ViolationTypes.CONVO_ACCESS, errorMessage, score);
  }
  return await denyRequest(req, res, errorMessage, false);
}

/** Drops the cached access marker so the next request sees the conversation as shared. */
async function forgetConvoAccess(userId, conversationId) {
  const cache = getLogStores(ViolationTypes.CONVO_ACCESS);
  if (!cache) {
    return;
  }
  const namespace = ViolationTypes.CONVO_ACCESS;
  await cache.delete(`${isEnabled(USE_REDIS) ? namespace : ''}:${userId}:${conversationId}`);
}

module.exports = validateConvoAccess;
module.exports.validateChatConvoAccess = validateChatConvoAccess;
module.exports.forgetConvoAccess = forgetConvoAccess;
