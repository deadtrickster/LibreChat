const multer = require('multer');
const express = require('express');
const {
  reportLocatorTraversalFailure,
  isEnabled,
  resolveConversationListFilters,
  openCheckpointDeletion,
  openChatFiles,
  waitForGenerationPersistence,
  createArchiveAllHandler,
  createArchiveHandler,
  createSubagentActivityStreamHandler,
  createSubagentTaskContentHandler,
  createChildThreadMessagesHandler,
  createChildThreadToolCallPartHandler,
  prepareToolCallPreviews,
  createSubagentControlHandler,
  createSubagentControlReceiptHandler,
  isValidSubagentControlRequest,
  exemptAgentTriggerFromIpLimiter,
  createParentSubagentIndexHandler,
  createBackgroundTaskIndexHandler,
  createBackgroundTaskCancelHandler,
  createBackgroundTaskPolicyMiddleware,
  createConversationPullRequestHandler,
  createListConversationsHandler,
  createPullRequestSource,
  createProxyAwareFetch,
  createPullRequestLookup,
  createPullRequestLookupStore,
  keyvRedisClient,
  cacheConfig,
  createPullRequestUserTokenFromEnv,
  createIntegrationPullRequestToken,
  createConversationPullRequestsHandler,
  backgroundTaskRegistry,
  createSubagentThreadViewHandler,
  createGeneratedTitleHandler,
  createRenameConversationHandler,
  createMarkConvoSeenHandler,
  createMarkConvoUnreadHandler,
  createFileExclusionHandler,
  createCodeApprovalModeHandler,
  createFileExclusionReadHandler,
  createGetConversationHandler,
  createSavedSpecTargetResolver,
  resolveImportMaxFileSize,
  restoreTenantContextFromReq,
  deleteAllSharedLinksWithCleanup,
  deleteConvoSharedLinksWithCleanup,
  createContentFilter,
  isContentFilterError,
  isConversationImportError,
  extractConversationTitleContent,
  extractStoredMessageContent,
  GenerationJobManager,
  isStopConfirmed,
  withToolCallPreviews,
} = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const integrations = require('~/server/services/Integrations');
const { CacheKeys, EModelEndpoint } = require('librechat-data-provider');
const {
  createImportLimiters,
  validateConvoAccess,
  createForkLimiters,
  configMiddleware,
  messageIpLimiter,
  messageUserLimiter,
  moderateText,
} = require('~/server/middleware');
const { forkConversation, duplicateConversation } = require('~/server/utils/import/fork');
const { storage, importFileFilter } = require('~/server/routes/files/multer');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const { importConversations } = require('~/server/utils/import');
const { getAppConfig, getEndpointsConfig } = require('~/server/services/Config');
const { getEndpointModelsConfig } = require('~/server/controllers/ModelController');
const { resolveFallbackModel } = require('~/server/services/Endpoints/fallback');
const subagentThreadTaskStore = require('~/server/services/Endpoints/agents/subagentThreadStore');
const { titleTasks, titleStreamHandler } = require('~/server/services/Endpoints/agents/titles');
const {
  pendingBackgroundToolCompletions,
} = require('~/server/services/Endpoints/agents/backgroundCompletion');
const getLogStores = require('~/cache/getLogStores');
const Collab = require('~/server/services/Collab');
const Trash = require('~/server/services/Trash');
const db = require('~/models');

const imports = require('./imports');
const router = express.Router();

const archiveAllHandler = createArchiveAllHandler({ archiveAllConvos: db.archiveAllConvos });
const archiveHandler = createArchiveHandler({
  saveConvo: db.saveConvo,
  getConvoRetention: db.getConvoRetention,
});
const subagentThreadViewHandler = createSubagentThreadViewHandler({
  getConvoOwnership: db.getConvoOwnership,
  getSubagentThreadForParent: db.getSubagentThreadForParent,
  getMessagesForSubagentThreadView: db.getMessagesForSubagentThreadView,
});
const childThreadMessagesHandler = createChildThreadMessagesHandler({
  getConvoOwnership: db.getConvoOwnership,
  getSubagentThreadForParent: db.getSubagentThreadForParent,
  getMessagesByCursor: db.getMessagesByCursor,
  previewToolCalls: (req) => prepareToolCallPreviews(req, { getAppConfig }),
});
const childThreadToolCallPartHandler = createChildThreadToolCallPartHandler({
  getConvoOwnership: db.getConvoOwnership,
  getSubagentThreadForParent: db.getSubagentThreadForParent,
  getMessages: db.getMessages,
});
const parentSubagentIndexHandler = createParentSubagentIndexHandler({
  getConvoOwnership: db.getConvoOwnership,
  listSubagentThreadsForParent: db.listSubagentThreadsForParent,
  listSubagentTasksForThreads: db.listSubagentTasksForThreads,
});
const filterConversationTitle = createContentFilter({
  onTraversalFailure: reportLocatorTraversalFailure,
  getFilters: (req) => req.config?.filters,
  extract: (req) => extractConversationTitleContent(req.body),
});
const filterSubagentControlMessage = createContentFilter({
  onTraversalFailure: reportLocatorTraversalFailure,
  getFilters: (req) => req.config?.filters,
  getLegacyPii: (req) => req.config?.messageFilter?.pii,
  extract: (req) =>
    ['steer', 'queue', 'interrupt'].includes(req.body?.action)
      ? extractStoredMessageContent({ text: req.body?.message })
      : [],
});
const unless = (isExempt, middleware) => (req, res, next) =>
  isExempt(req) ? next() : middleware(req, res, next);
const subagentControlLimiters = [];
if (isEnabled(process.env.LIMIT_MESSAGE_IP)) {
  subagentControlLimiters.push(unless(exemptAgentTriggerFromIpLimiter, messageIpLimiter));
}
if (isEnabled(process.env.LIMIT_MESSAGE_USER)) {
  subagentControlLimiters.push(messageUserLimiter);
}

function validateSubagentControlRequest(req, res, next) {
  if (!isValidSubagentControlRequest(req.body)) {
    return res.status(400).json({ error: 'Invalid subagent control request' });
  }
  next();
}

/** Present guidance to the existing moderation middleware as ordinary user text.
 * The controller continues to consume `message`; `text` is restored before it runs. */
async function moderateSubagentControlMessage(req, res, next) {
  const body = (req.body ??= {});
  if (!['steer', 'queue', 'interrupt'].includes(body.action)) {
    next();
    return;
  }
  const hadText = Object.prototype.hasOwnProperty.call(body, 'text');
  const originalText = body.text;
  if (typeof body.message === 'string') {
    body.text = body.message;
  }
  const restore = () => {
    if (hadText) {
      body.text = originalText;
    } else {
      delete body.text;
    }
  };
  try {
    await moderateText(req, res, (error) => {
      restore();
      next(error);
    });
  } finally {
    restore();
  }
}
const subagentActivityStreamHandler = createSubagentActivityStreamHandler(
  {
    getConvoOwnership: db.getConvoOwnership,
    getSubagentThreadForParent: db.getSubagentThreadForParent,
    getMessages: db.getMessages,
  },
  {
    subscribe: subagentThreadTaskStore.subscribeActivity.bind(subagentThreadTaskStore),
  },
);
const subagentTaskContentHandler = createSubagentTaskContentHandler(
  {
    getConvoOwnership: db.getConvoOwnership,
    getSubagentThreadForParent: db.getSubagentThreadForParent,
    getMessages: db.getMessages,
    getSubagentContentHead: db.getSubagentContentHead,
    streamSubagentContentBatches: db.streamSubagentContentBatches,
  },
  () => subagentThreadTaskStore.contentPageBytes,
  () => subagentThreadTaskStore.contentRecoveryGraceMs,
);
const subagentControlReceiptHandler = createSubagentControlReceiptHandler({
  getConvoOwnership: db.getConvoOwnership,
  getSubagentThreadForParent: db.getSubagentThreadForParent,
  getSubagentTaskControlReceipt: db.getSubagentTaskControlReceipt,
});
const subagentControlHandler = createSubagentControlHandler({
  getConvoOwnership: db.getConvoOwnership,
  getSubagentThreadForParent: db.getSubagentThreadForParent,
  getMessages: db.getMessages,
  getSubagentTaskControlReceipt: db.getSubagentTaskControlReceipt,
  store: subagentThreadTaskStore,
});
const markConvoSeenHandler = createMarkConvoSeenHandler({ markConvoSeen: db.markConvoSeen });
const markConvoUnreadHandler = createMarkConvoUnreadHandler({
  markConvoUnread: db.markConvoUnread,
});
const fileExclusionHandler = createFileExclusionHandler({
  setConvoFileExclusion: db.setConvoFileExclusion,
});
const fileExclusionReadHandler = createFileExclusionReadHandler({
  getConvoExcludedFiles: db.getConvoExcludedFiles,
});
const codeApprovalModeHandler = createCodeApprovalModeHandler({
  changeConvoCodeApprovalMode: db.changeConvoCodeApprovalMode,
});
const backgroundTaskPolicy = createBackgroundTaskPolicyMiddleware({ getAppConfig });
const backgroundTaskIndexHandler = createBackgroundTaskIndexHandler({
  registry: backgroundTaskRegistry,
  pending: pendingBackgroundToolCompletions,
});
const backgroundTaskCancelHandler = createBackgroundTaskCancelHandler({
  registry: backgroundTaskRegistry,
});
/** One lookup, so the header's single route and the sidebar's batch route share its cache. */
const pullRequestLookup = createPullRequestLookup({
  source: createPullRequestSource({ fetchFn: createProxyAwareFetch() }),
  store: createPullRequestLookupStore({ client: keyvRedisClient, config: cacheConfig }),
});
const pullRequestGrant = createPullRequestUserTokenFromEnv({
  store: db,
  fetchFn: createProxyAwareFetch(),
  env: process.env,
});
/** The user's default GitHub integration account first, then the pull request sign-in grant. */
const pullRequestUserToken = createIntegrationPullRequestToken({
  service: integrations.service,
  env: process.env,
  fallback: pullRequestGrant,
});
const conversationPullRequestHandler = createConversationPullRequestHandler({
  getConvoLaneGit: db.getConvoLaneGit,
  getAppConfig,
  lookup: pullRequestLookup,
  env: process.env,
  userToken: pullRequestUserToken,
});
const conversationPullRequestsHandler = createConversationPullRequestsHandler({
  getConvosLaneGit: db.getConvosLaneGit,
  getAppConfig,
  lookup: pullRequestLookup,
  env: process.env,
  userToken: pullRequestUserToken,
});
router.use(requireJwtAuth);

/**
 * The caller's document for a conversation. A member's seat is created on first open and
 * dropped once they are no longer a member; it shows the owner's title unless renamed.
 */
async function getConvoForViewer(userId, conversationId) {
  const stored = await db.getConvoForDisplay(userId, conversationId);
  if (!Collab.enabled() || (stored != null && !Collab.isSeat(stored))) {
    return stored;
  }
  const access = await Collab.resolveAccess(conversationId, userId);
  if (access.role !== 'member') {
    if (stored != null) {
      await Collab.dropSeat(conversationId, userId);
    }
    return null;
  }
  const seat = stored ?? (await Collab.ensureSeat(access, userId));
  if (seat == null || seat.titleSetByUser) {
    return seat;
  }
  return { ...seat, title: access.ownerConvo.title ?? seat.title };
}

const listConversationsHandler = createListConversationsHandler({
  getConvosByCursor: db.getConvosByCursor,
  refreshConvoImportanceScores: db.refreshConvoImportanceScores,
  archiveQuietConvos: db.archiveQuietConvos,
  resolveConversationListFilters,
  getAppConfig,
});

router.get('/', listConversationsHandler);

const TRASH_BATCH = 500;

/** A body list of conversation ids, or null when it is not one. */
function trashIds(body) {
  const ids = body?.conversationIds;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > TRASH_BATCH ||
    !ids.every((id) => typeof id === 'string' && id !== '')
  ) {
    return null;
  }
  return [...new Set(ids)];
}

router.get('/trash', async (req, res) => {
  try {
    const rows = await db.getTrashedConvos(req.user.id, TRASH_BATCH);
    res.status(200).json({
      retentionDays: Trash.retentionDays(),
      conversations: rows.map((row) => ({ ...row, purgeAt: Trash.purgeAt(row.trashedAt) })),
    });
  } catch (error) {
    logger.error('Error listing the trash', error);
    res.status(500).json({ error: 'Error listing the trash' });
  }
});

router.post('/trash/restore', async (req, res) => {
  const ids = trashIds(req.body);
  if (ids == null) {
    return res.status(400).json({ error: 'conversationIds must be a non-empty list of ids' });
  }
  try {
    res.status(200).json(await db.restoreConvos(req.user.id, ids));
  } catch (error) {
    logger.error('Error restoring conversations', error);
    res.status(500).json({ error: 'Error restoring conversations' });
  }
});

/** Destroys the caller's trashed chats among `ids`; chats outside the trash are left alone. */
async function destroyTrashed(req, ids) {
  const tenantId = requestTenantId(req);
  const checkpointer = req.config?.endpoints?.[EModelEndpoint.agents]?.checkpointer;
  const trashed = await db.getTrashedConvoIds(req.user.id, ids);
  const deleted = [];
  for (const conversationId of trashed) {
    await destroyConversation({ userId: req.user.id, tenantId, checkpointer, conversationId });
    deleted.push(conversationId);
  }
  return deleted;
}

router.delete('/trash', configMiddleware, async (req, res) => {
  const ids = trashIds(req.body);
  if (ids == null) {
    return res.status(400).json({ error: 'conversationIds must be a non-empty list of ids' });
  }
  try {
    const conversationIds = await destroyTrashed(req, ids);
    res.status(200).json({ deletedCount: conversationIds.length, conversationIds });
  } catch (error) {
    logger.error('Error deleting trashed conversations', error);
    res.status(500).json({ error: 'Error deleting trashed conversations' });
  }
});

router.delete('/trash/all', configMiddleware, async (req, res) => {
  try {
    const conversationIds = await destroyTrashed(req, undefined);
    res.status(200).json({ deletedCount: conversationIds.length, conversationIds });
  } catch (error) {
    logger.error('Error emptying the trash', error);
    res.status(500).json({ error: 'Error emptying the trash' });
  }
});

router.get(
  '/:parentConversationId/subagents/:threadId/tasks/:taskId/content',
  subagentTaskContentHandler,
);
router.get(
  '/:parentConversationId/subagents/:threadId/tasks/:taskId/activity',
  subagentActivityStreamHandler,
);
router.get(
  '/:parentConversationId/subagents/:threadId/tasks/:taskId/controls/:invocationId',
  subagentControlReceiptHandler,
);
router.post(
  '/:parentConversationId/subagents/:threadId/control',
  configMiddleware,
  ...subagentControlLimiters,
  validateSubagentControlRequest,
  filterSubagentControlMessage,
  moderateSubagentControlMessage,
  subagentControlHandler,
);
router.get('/:parentConversationId/subagents', parentSubagentIndexHandler);
router.post('/pull-requests', conversationPullRequestsHandler);
router.get('/:conversationId/pull-request', conversationPullRequestHandler);
router.get('/:conversationId/files/exclusion', fileExclusionReadHandler);
router.post('/:conversationId/files/exclusion', fileExclusionHandler);
router.post('/:conversationId/code-approval-mode', codeApprovalModeHandler);
router.get('/:conversationId/background-tasks', backgroundTaskPolicy, backgroundTaskIndexHandler);
router.post(
  '/:conversationId/background-tasks/cancel',
  backgroundTaskPolicy,
  backgroundTaskCancelHandler,
);
router.get('/:parentConversationId/subagents/:threadId/messages', childThreadMessagesHandler);
router.get(
  '/:parentConversationId/subagents/:threadId/messages/:messageId/parts/:partIndex',
  childThreadToolCallPartHandler,
);
router.get('/:parentConversationId/subagents/:threadId', subagentThreadViewHandler);

const COLLAB_PING_MS = 25_000;
const COLLAB_RECHECK_MS = 60_000;

/**
 * Live events of a shared conversation: turns starting and ending, typing, persona activity,
 * membership changes. Server-sent; the stream ends when the caller stops being a participant.
 */
router.get('/:conversationId/events', async (req, res) => {
  const { conversationId } = req.params;
  const userId = req.user.id;
  /* A participant, or the owner of their own (unshared) conversation: a letibot chat is the
   * owner's alone until it is shared, and its cards are published live without any invite. */
  const canListen = async () =>
    (await Collab.isParticipant(conversationId, userId)) ||
    (await Collab.resolveAccess(conversationId, userId)).role != null;
  if (!(await canListen())) {
    return res.status(404).end();
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let closed = false;
  const write = (event) => {
    if (!closed) {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
  };
  const close = () => {
    if (closed) {
      return;
    }
    write({ type: 'revoked', conversationId });
    closed = true;
    res.end();
  };
  const unsubscribe = Collab.subscribe(conversationId, (event) => {
    if (event.type === 'member_removed' && String(event.userId) === userId) {
      return close();
    }
    if (event.type === 'deleted') {
      write(event);
      return close();
    }
    /* A selection and its image versions are one person's: only their own tabs hear of them. */
    const ownOnly = event.type === 'selection' || event.type === 'image_version';
    if (ownOnly && String(event.userId) !== String(userId)) {
      return;
    }
    write(event);
  });
  const ping = setInterval(() => !closed && res.write(': ping\n\n'), COLLAB_PING_MS);
  const recheck = setInterval(async () => {
    if (!(await canListen().catch(() => true))) {
      close();
    }
  }, COLLAB_RECHECK_MS);
  req.on('close', () => {
    closed = true;
    clearInterval(ping);
    clearInterval(recheck);
    unsubscribe();
  });
  write({ type: 'ready', conversationId });
});

/** A participant is typing; personas hold back and the others see an indicator. */
router.post('/:conversationId/typing', async (req, res) => {
  const { conversationId } = req.params;
  if (!(await Collab.isParticipant(conversationId, req.user.id))) {
    return res.status(404).end();
  }
  Collab.humanTyping(conversationId, {
    kind: 'user',
    id: req.user.id,
    name: req.user.name || req.user.username,
  });
  res.status(204).end();
});

/**
 * Shared conversation settings: the model selection and who the AI answers. Any participant may
 * change them; the owner's document is the source of truth and every seat follows it.
 */
router.post('/:conversationId/settings', async (req, res) => {
  const { conversationId } = req.params;
  try {
    /* The endpoints' model specs, for the label a switched-to spec is named by. */
    const endpointsConfig = await getEndpointsConfig(req).catch((error) => {
      logger.warn('Endpoints config unreadable for a shared settings change', error?.message);
      return undefined;
    });
    const result = await Collab.updateSettings({
      conversationId,
      user: req.user,
      patch: req.body ?? {},
      context: 'POST /api/convos/:conversationId/settings',
      endpointsConfig,
    });
    if (!result.ok) {
      return res.status(result.status).json({ type: result.code, error: result.message });
    }
    res.json({ settings: result.settings, message: result.message ?? null });
  } catch (error) {
    logger.error('Error updating shared conversation settings', error);
    res.status(500).json({ error: 'Error updating shared conversation settings' });
  }
});

/**
 * The chat moves onto the deployment's fallback model. One explicit act after a provider went
 * out: it changes the selection and records the switch, and resends nothing — the next message
 * the person types is what the fallback answers.
 */
router.post('/:conversationId/fallback-switch', configMiddleware, async (req, res) => {
  const { conversationId } = req.params;
  const fallback = resolveFallbackModel(req.config);
  if (!fallback) {
    return res.status(409).json({
      type: 'fallback_not_configured',
      error: 'No fallback model is configured for this deployment.',
    });
  }
  try {
    const endpointsConfig = await getEndpointsConfig(req).catch(() => undefined);
    const result = await Collab.switchToFallback({
      conversationId,
      user: req.user,
      fallback,
      endpointsConfig,
    });
    if (!result.ok) {
      return res.status(result.status).json({ type: result.code, error: result.message });
    }
    res.json({
      selection: result.selection,
      message: result.message ?? null,
      unchanged: result.unchanged === true,
    });
  } catch (error) {
    logger.error('Error switching conversation to the fallback model', error);
    res.status(500).json({ error: 'Error switching conversation to the fallback model' });
  }
});

router.get(
  '/:conversationId',
  createGetConversationHandler({
    getConvo: getConvoForViewer,
    jobs: GenerationJobManager,
    logger,
    resolveTarget: createSavedSpecTargetResolver({
      getAppConfig,
      getEndpointsConfig,
      getEndpointModelsConfig,
    }),
  }),
);

router.get('/:conversationId/title/stream', titleStreamHandler);

router.get(
  '/gen_title/:conversationId',
  createGeneratedTitleHandler({
    getConvoTitleState: db.getConvoTitleState,
    getCache: () => getLogStores(CacheKeys.GEN_TITLE),
    logger,
  }),
);

const POST_DELETE_CANCEL_ATTEMPTS = 3;
const POST_DELETE_CANCEL_BACKOFF_MS = 250;
const GENERATION_LOOKUP_ATTEMPTS = 3;

async function readGenerationForDeletion(conversationId) {
  let lastError;
  for (let attempt = 1; attempt <= GENERATION_LOOKUP_ATTEMPTS; attempt += 1) {
    try {
      return await GenerationJobManager.getCleanupJob(conversationId);
    } catch (error) {
      lastError = error;
      if (attempt < GENERATION_LOOKUP_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
      }
    }
  }
  throw lastError;
}

/** Replays a cancellation plan after deletion, retrying a transiently unreachable
 * owner rather than losing the only pass that can stop a late-admitted child. */
async function retryPostDeleteCancellation(cancellationPlan, deletedConversationIds) {
  for (let attempt = 1; attempt <= POST_DELETE_CANCEL_ATTEMPTS; attempt += 1) {
    try {
      await subagentThreadTaskStore.cancelPlan(cancellationPlan, deletedConversationIds);
      return;
    } catch (error) {
      if (attempt === POST_DELETE_CANCEL_ATTEMPTS) {
        logger.warn('Post-delete subagent cancellation failed', error);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, POST_DELETE_CANCEL_BACKOFF_MS * attempt));
    }
  }
}

/** Confirms every exact generation is stopped before its conversation wave is removed. */
async function confirmAgentGenerationsDrained(
  userId,
  conversationIds,
  leaseTaskIds = [],
  tenantId,
  ownerWide = false,
) {
  const drainErrors = [];
  let conversationRunIds;
  try {
    conversationRunIds = ownerWide
      ? await GenerationJobManager.getCleanupBlockingJobIdsForUser(userId, tenantId)
      : await GenerationJobManager.getCleanupBlockingJobIdsForConversations(
          userId,
          conversationIds,
          tenantId,
        );
  } catch (error) {
    logger.warn('Conversation generation index lookup failed', error);
    throw new Error('Conversation generations could not be confirmed drained.');
  }
  const generationIds = [...new Set([...conversationIds, ...leaseTaskIds, ...conversationRunIds])];
  await Promise.all(
    generationIds.map(async (conversationId) => {
      let job;
      try {
        job = await readGenerationForDeletion(conversationId);
      } catch (error) {
        logger.warn('Deleted child generation lookup failed', error);
        drainErrors.push(error);
        return;
      }
      if (job == null || job.metadata?.userId !== userId) {
        return;
      }
      const jobTenantId = job.metadata?.tenantId;
      if (jobTenantId != null && jobTenantId !== tenantId) {
        return;
      }
      const needsDrain =
        job.status === 'running' ||
        job.status === 'requires_action' ||
        job.metadata?.providerDrained === false ||
        job.metadata?.terminalPersistencePending === true ||
        job.metadata?.terminalHostActionPending === true;
      if (!needsDrain) return;
      try {
        const abortResult = await GenerationJobManager.abortJob(conversationId, {
          expectedCreatedAt: job.createdAt,
          awaitProviderDrain: true,
        });
        if (!isStopConfirmed(abortResult)) {
          throw new Error(
            `Could not confirm generation stop for ${conversationId}: ${abortResult?.failureReason ?? 'unknown'}`,
          );
        }
        await waitForGenerationPersistence(conversationId, job.createdAt, (id) =>
          GenerationJobManager.getCleanupJob(id),
        );
      } catch (error) {
        logger.warn('Deleted child generation drain failed', error);
        drainErrors.push(error);
      }
    }),
  );
  if (drainErrors.length > 0) {
    throw new Error('One or more deleted child generations could not be confirmed drained.');
  }
}

/** Repeats generation discovery after the conversation wave is gone, then always
 * removes remnants for that immutable deletion set. A remote run may settle and
 * leave the cleanup index between persisting and this lookup; absence from the
 * index is therefore not evidence that the second persistence sweep is unnecessary. */
async function drainDeletedAgentGenerations(
  userId,
  conversationIds,
  leaseTaskIds,
  tenantId,
  deletion,
  files,
) {
  await confirmAgentGenerationsDrained(userId, conversationIds, leaseTaskIds, tenantId);
  await files.deleteConvos(
    userId,
    { conversationId: { $in: conversationIds } },
    {
      allowEmpty: true,
      beforeDelete: async (ids) => {
        await deletion?.remember(ids);
        await confirmAgentGenerationsDrained(userId, ids, [], tenantId);
        await deletion?.remember(ids);
      },
    },
  );
  await db.deleteMessages({ user: userId, conversationId: { $in: conversationIds } });
}

/** Orders every owner-scoped agent execution against a delete-all persistence
 * snapshot. The recovery callback repeats the non-subagent drain if the durable
 * fence ever lapses and must be reacquired after deletion has started. */
async function withAgentOwnerDeletionFence(userId, tenantId, deletion, recoverPersistence) {
  const drainRemoteRuns = () => confirmAgentGenerationsDrained(userId, [], [], tenantId, true);
  let recoveryConversationIds = [];
  const result = await subagentThreadTaskStore.withOwnerDeletionFence(
    userId,
    tenantId,
    async () => {
      await drainRemoteRuns();
      return deletion();
    },
    async () => {
      await drainRemoteRuns();
      /** Runs only after the fence was restored. No new provider may enter while
       * persistence created during the gap is removed idempotently. */
      const recovery = await recoverPersistence();
      recoveryConversationIds = recovery.conversationIds ?? [];
    },
  );
  return { result, recoveryConversationIds };
}

async function deleteOwnerConversationPersistence(userId, filter, tenantId, checkpointer, files) {
  const deletion = await openCheckpointDeletion(userId, tenantId, undefined, checkpointer);
  const result = await files.deleteConvos(userId, filter, {
    allowEmpty: true,
    beforeDelete: async (conversationIds) => {
      await deletion.remember(conversationIds);
      await confirmAgentGenerationsDrained(userId, conversationIds, [], tenantId);
      await deletion.remember(conversationIds);
    },
  });
  const targets = [...new Set([...deletion.conversationIds(), ...(result.conversationIds ?? [])])];
  if (targets.length > 0) {
    await drainDeletedAgentGenerations(userId, targets, [], tenantId, deletion, files);
  }
  await deletion.cleanup();
  await db.deleteMessages({ user: userId });
  await deletion.acknowledge();
  return { ...result, conversationIds: targets };
}

/** Plain deletion for callers without a request: chat files are not moved to the files Trash. */
const plainChatFiles = {
  deleteConvos: (...args) => db.deleteConvos(...args),
  settle: async (result) => result,
};

/**
 * Destroys one owner conversation with everything upstream delete removes: running children,
 * checkpoints, messages, tool calls, shared links, a pending title, a shared chat's membership,
 * and the files and selection that belong to it alone. Trash purge and "delete forever" use it
 * too.
 */
async function destroyConversation({
  userId,
  tenantId,
  checkpointer,
  conversationId,
  files = plainChatFiles,
  trashFiles = false,
}) {
  const sharedByOwner =
    Collab.enabled() && (await db.getConvo(userId, conversationId))?.collabOwner === userId;
  const filter = { conversationId };
  /* Files the person asked to keep restorable go to the file trash instead of expiring. */
  if (!trashFiles) {
    await Trash.releaseRemnants(userId, [conversationId]);
  }
  const checkpointDeletion = await openCheckpointDeletion(
    userId,
    tenantId,
    conversationId,
    checkpointer,
  );
  await checkpointDeletion.remember([conversationId]);
  const cancellationPlan = await subagentThreadTaskStore.planCancellationForConversations(
    userId,
    checkpointDeletion.conversationIds(),
    tenantId,
  );
  await subagentThreadTaskStore.cancelPlan(cancellationPlan);
  const dbResponse = await files.deleteConvos(userId, filter, {
    allowEmpty: true,
    beforeDelete: async (conversationIds) => {
      await checkpointDeletion.remember(conversationIds);
      await confirmAgentGenerationsDrained(userId, conversationIds, [], tenantId);
      await checkpointDeletion.remember(conversationIds);
    },
  });
  /** A late title can never recreate the row; this stops the attempt and its listeners. */
  await titleTasks
    .cancel({ userId, tenantId, conversationId })
    .catch((error) => logger.warn('[DELETE /convos] Failed to cancel pending title', error));
  let deletedConversationIds = [
    ...new Set([
      ...(dbResponse.conversationIds ?? [conversationId]),
      ...checkpointDeletion.conversationIds(),
    ]),
  ];
  /** Root deletion closes new child admission. Replay the plan to catch a task
   * admitted after the first pass but before that fence, extended with the cascade
   * this deletion reported. */
  if (deletedConversationIds.length > 0) {
    /** Confirm late children stopped before payload cleanup. A failed retry leaves
     * durable deletion intent available even though conversation deletion committed. */
    await retryPostDeleteCancellation(cancellationPlan, deletedConversationIds);
    await drainDeletedAgentGenerations(
      userId,
      deletedConversationIds,
      cancellationPlan.leases
        .filter(
          (lease) =>
            deletedConversationIds.includes(lease.parentConversationId) ||
            deletedConversationIds.includes(lease.conversationId),
        )
        .map((lease) => lease.taskId),
      tenantId,
      checkpointDeletion,
      files,
    );
  }
  deletedConversationIds = [
    ...new Set([...deletedConversationIds, ...checkpointDeletion.conversationIds()]),
  ];
  await checkpointDeletion.cleanup();
  await Promise.all(deletedConversationIds.map((id) => db.deleteToolCalls(userId, id)));
  await Promise.all(
    deletedConversationIds.map((id) => deleteConvoSharedLinksWithCleanup(userId, id)),
  );
  await checkpointDeletion.acknowledge();
  if (sharedByOwner && deletedConversationIds.includes(conversationId)) {
    await Collab.dissolve(conversationId, userId);
  }
  return files.settle(dbResponse);
}

const requestTenantId = (req) =>
  typeof req.user.tenantId === 'string' && req.user.tenantId !== '' ? req.user.tenantId : undefined;

router.delete('/', configMiddleware, async (req, res) => {
  let filter = {};
  const { conversationId, source } = req.body?.arg ?? {};

  if (conversationId != null && typeof conversationId !== 'string') {
    return res.status(400).json({ error: 'Invalid conversationId' });
  }

  // Retired provider thread IDs and endpoint names are not local delete targets.
  if (!conversationId && !source) {
    return res.status(400).json({
      error: 'no parameters provided',
    });
  }

  if (conversationId && (await Trash.isUndeletable(req.user.id, conversationId))) {
    return res.status(409).json({ error: 'The Assistant chat can be cleared, not deleted' });
  }

  if (conversationId) {
    filter = { conversationId };
  } else if (source === 'button') {
    return res.status(200).send('No conversationId provided');
  }

  try {
    const tenantId = requestTenantId(req);
    const checkpointer = req.config?.endpoints?.[EModelEndpoint.agents]?.checkpointer;
    const files = openChatFiles(req, db);
    if (filter.conversationId && Collab.enabled()) {
      const stored = await db.getConvo(req.user.id, filter.conversationId);
      if (Collab.isSeat(stored)) {
        /* Deleting a seat is leaving: the shared history belongs to the owner. */
        await Collab.leave(filter.conversationId, req.user.id);
        return res.status(201).json({
          acknowledged: true,
          deletedCount: 1,
          conversationIds: [filter.conversationId],
        });
      }
    }
    if (filter.conversationId && Trash.enabled()) {
      const trashed = await db.trashConvos(req.user.id, {
        conversationIds: [filter.conversationId],
      });
      return res.status(201).json({
        acknowledged: true,
        deletedCount: trashed.trashedCount,
        conversationIds: trashed.conversationIds,
        trashed: true,
      });
    }
    if (!filter.conversationId) {
      /** An empty filter deletes every conversation this owner has, so it runs behind
       * the same admission fence as `DELETE /all` rather than a bare drain. */
      const fencedDeletion = await withAgentOwnerDeletionFence(
        req.user.id,
        tenantId,
        () =>
          deleteOwnerConversationPersistence(req.user.id, filter, tenantId, checkpointer, files),
        () =>
          deleteOwnerConversationPersistence(req.user.id, filter, tenantId, checkpointer, files),
      );
      return res.status(201).json(await files.settle(fencedDeletion.result));
    }
    const dbResponse = await destroyConversation({
      userId: req.user.id,
      tenantId,
      checkpointer,
      conversationId: filter.conversationId,
      files,
      trashFiles: req.body?.arg?.trashFiles === true,
    });
    res.status(201).json(dbResponse);
  } catch (error) {
    logger.error('Error clearing conversations', error);
    res.status(500).send('Error clearing conversations');
  }
});

router.delete('/all', configMiddleware, async (req, res) => {
  try {
    const tenantId = requestTenantId(req);
    const checkpointer = req.config?.endpoints?.[EModelEndpoint.agents]?.checkpointer;
    const files = openChatFiles(req, db);
    if (Collab.enabled()) {
      await Collab.leaveAll(req.user.id);
    }
    if (Trash.enabled()) {
      const trashed = await db.trashConvos(
        req.user.id,
        { all: true },
        { exclude: await Trash.undeletableIds(req.user.id) },
      );
      return res.status(201).json({
        acknowledged: true,
        deletedCount: trashed.trashedCount,
        conversationIds: trashed.conversationIds,
        trashed: true,
      });
    }
    /** Fences new child admission for this owner, drains the live ones, and deletes
     * inside that fence: a child admitted on another replica mid-deletion would
     * otherwise keep running against conversations that no longer exist. */
    const fencedDeletion = await withAgentOwnerDeletionFence(
      req.user.id,
      tenantId,
      () => deleteOwnerConversationPersistence(req.user.id, {}, tenantId, checkpointer, files),
      () => deleteOwnerConversationPersistence(req.user.id, {}, tenantId, checkpointer, files),
    );
    const dbResponse = fencedDeletion.result;
    await db.deleteToolCalls(req.user.id);
    await deleteAllSharedLinksWithCleanup(req.user.id);
    res.status(201).json(await files.settle(dbResponse));
  } catch (error) {
    logger.error('Error clearing conversations', error);
    res.status(500).send('Error clearing conversations');
  }
});

/**
 * Archives or unarchives a conversation.
 * The config loads before the access check because that check reads the retention mode
 * from it, and `saveConvo` applies the same mode to the chat it archives.
 * @route POST /archive
 * @param {string} req.body.arg.conversationId - The conversation ID to archive/unarchive.
 * @param {boolean} req.body.arg.isArchived - Whether to archive (true) or unarchive (false).
 * @returns {object} 200 - The updated conversation object.
 */
router.post('/archive', configMiddleware, validateConvoAccess, archiveHandler);

/**
 * Archives every conversation currently visible to the user.
 * The config loads first because the sweep applies the request's retention mode to each
 * chat it archives, as `/archive` does for one.
 * @route POST /archive/all
 * @returns {object} 200 - The number of conversations archived.
 */
router.post('/archive/all', configMiddleware, archiveAllHandler);

router.post('/pin', validateConvoAccess, async (req, res) => {
  const { conversationId, pinned } = req.body?.arg ?? {};

  if (!conversationId) {
    return res.status(400).json({ error: 'conversationId is required' });
  }

  if (pinned === undefined) {
    return res.status(400).json({ error: 'pinned is required' });
  }

  if (typeof pinned !== 'boolean') {
    return res.status(400).json({ error: 'pinned must be a boolean' });
  }

  try {
    const dbResponse = await db.setConvoPinned(req.user.id, conversationId, pinned);

    if (!dbResponse) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    res.status(200).json(dbResponse);
  } catch (error) {
    logger.error('Error pinning conversation', error);
    res.status(500).send('Error pinning conversation');
  }
});

router.post('/seen', validateConvoAccess, markConvoSeenHandler);

router.post('/unread', validateConvoAccess, markConvoUnreadHandler);

router.post(
  '/update',
  validateConvoAccess,
  configMiddleware,
  createRenameConversationHandler({
    saveConvo: db.saveConvo,
    getConvo: db.getConvo,
    getActiveRunIds:
      GenerationJobManager.getCleanupBlockingJobIdsForConversations.bind(GenerationJobManager),
    logger,
  }),
);

const { importIpLimiter, importUserLimiter } = createImportLimiters();
router.get('/import/jobs', imports.status);
router.post(
  '/import/jobs',
  importIpLimiter,
  importUserLimiter,
  configMiddleware,
  imports.upload,
  restoreTenantContextFromReq,
  imports.inspect,
);
router.post('/import/jobs/:id', imports.update);

/** Fork and duplicate share one rate-limit budget (same "clone" operation class) */
const { forkIpLimiter, forkUserLimiter } = createForkLimiters();
const importMaxFileSize = resolveImportMaxFileSize();
const upload = multer({
  storage,
  fileFilter: importFileFilter,
  limits: { fileSize: importMaxFileSize },
});
const uploadSingle = upload.single('file');

function handleUpload(req, res, next) {
  uploadSingle(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ message: 'File exceeds the maximum allowed size' });
    }
    if (err) {
      return next(err);
    }
    next();
  });
}

/**
 * Imports a conversation from a JSON file and saves it to the database.
 * @route POST /import
 * @param {Express.Multer.File} req.file - The JSON file to import.
 * @returns {object} 201 - success response - application/json
 */
router.post(
  '/import',
  importIpLimiter,
  importUserLimiter,
  configMiddleware,
  handleUpload,
  restoreTenantContextFromReq,
  async (req, res) => {
    try {
      /* TODO: optimize to return imported conversations and add manually */
      const summary = await importConversations({
        filepath: req.file.path,
        requestUserId: req.user.id,
        userRole: req.user.role,
        interfaceConfig: req.config?.interfaceConfig,
        filters: req.config?.filters,
        limits: req.config?.config?.conversationImports,
        ...(req.config?.messageFilter?.pii == null
          ? {}
          : { legacyPii: req.config.messageFilter.pii }),
      });
      res.status(201).json({ message: 'Conversation(s) imported successfully', ...summary });
    } catch (error) {
      if (isContentFilterError(error)) {
        return res.status(error.statusCode).json(error.body);
      }
      if (isConversationImportError(error)) {
        return res.status(error.statusCode).json(error.body);
      }
      logger.error('Error processing file', error);
      res.status(500).send('Error processing file');
    }
  },
);

/**
 * POST /fork
 * This route handles forking a conversation based on the TForkConvoRequest and responds with TForkConvoResponse.
 * @route POST /fork
 * @param {express.Request<{}, TForkConvoResponse, TForkConvoRequest>} req - Express request object.
 * @param {express.Response<TForkConvoResponse>} res - Express response object.
 * @returns {Promise<void>} - The response after forking the conversation.
 */
router.post('/fork', forkIpLimiter, forkUserLimiter, configMiddleware, async (req, res) => {
  try {
    /** @type {TForkConvoRequest} */
    const { conversationId, messageId, option, splitAtTarget, latestMessageId, excludeFiles } =
      req.body;
    if (await Collab.rejectIfShared(req, res, conversationId)) {
      return;
    }
    const result = await forkConversation({
      requestUserId: req.user.id,
      originalConvoId: conversationId,
      targetMessageId: messageId,
      latestMessageId,
      records: true,
      splitAtTarget,
      option,
      excludeFiles: excludeFiles === true,
      interfaceConfig: req.config?.interfaceConfig,
      filters: req.config?.filters,
      ...(req.config?.messageFilter?.pii == null
        ? {}
        : { legacyPii: req.config.messageFilter.pii }),
    });

    res.json(withToolCallPreviews(req, result));
  } catch (error) {
    if (isContentFilterError(error)) {
      return res.status(error.statusCode).json(error.body);
    }
    if (isConversationImportError(error)) {
      return res.status(error.statusCode).json(error.body);
    }
    logger.error('Error forking conversation:', error);
    res.status(500).send('Error forking conversation');
  }
});

router.post(
  '/duplicate',
  forkIpLimiter,
  forkUserLimiter,
  configMiddleware,
  filterConversationTitle,
  async (req, res) => {
    const { conversationId, title } = req.body;

    try {
      if (await Collab.rejectIfShared(req, res, conversationId)) {
        return;
      }
      const result = await duplicateConversation({
        userId: req.user.id,
        conversationId,
        title,
        interfaceConfig: req.config?.interfaceConfig,
        filters: req.config?.filters,
        ...(req.config?.messageFilter?.pii == null
          ? {}
          : { legacyPii: req.config.messageFilter.pii }),
      });
      res.status(201).json(withToolCallPreviews(req, result));
    } catch (error) {
      if (isContentFilterError(error)) {
        return res.status(error.statusCode).json(error.body);
      }
      if (isConversationImportError(error)) {
        return res.status(error.statusCode).json(error.body);
      }
      logger.error('Error duplicating conversation:', error);
      res.status(500).send('Error duplicating conversation');
    }
  },
);

module.exports = router;
module.exports.destroyConversation = destroyConversation;
