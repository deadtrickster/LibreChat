/**
 * Selection REST API, mounted at /api/selection/:conversationId. A person reads and writes only
 * their own selection, and only in a conversation they can open. Each write is announced on the
 * conversation's live stream as `selection` with the writer's id and the rev, never the entries:
 * the stream hands it to that person's other tabs only.
 *
 * A letibot chat's selection is the session's, kept by head-api beside the TUI's, so the routes
 * forward there with the person's own key. When head-api cannot keep it (an older head-api or
 * daemon, or none reachable) the selection is kept here and answered with `textOnly`: it still
 * goes with the message as words, but the session cannot read it on its own.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const {
  fetchLetibotSelection,
  putLetibotSelection,
  clearLetibotSelection,
} = require('@librechat/api');
const { requireJwtAuth } = require('~/server/middleware');
const configMiddleware = require('~/server/middleware/config/app');
const Selection = require('~/server/services/Selection');
const Collab = require('~/server/services/Collab');
const { letibotRequest } = require('~/server/services/Selection/letibot');
const { storeOf } = require('~/server/services/Selection/store');
const { readContentMessage } = require('~/server/services/Selection/content');
const {
  restoreVersion,
  saveContentVersion,
  SelectionEditError,
} = require('~/server/services/Selection/edit');
const { getUserKeyValues } = require('~/models');

const router = express.Router({ mergeParams: true });
router.use(requireJwtAuth);

const userIdOf = (req) => String(req.user.id ?? req.user._id);

async function canOpen(conversationId, userId) {
  return (await Collab.resolveAccess(conversationId, userId)).role != null;
}

router.use('/:conversationId', async (req, res, next) => {
  try {
    if (!(await canOpen(req.params.conversationId, userIdOf(req)))) {
      return res.status(404).json({ error: 'conversation not found' });
    }
    next();
  } catch (error) {
    logger.error('[selection] access check failed', error);
    res.status(500).json({ error: 'selection request failed' });
  }
});

router.use('/:conversationId', configMiddleware);

const announce = (req, selection) =>
  Collab.publish(req.params.conversationId, {
    type: 'selection',
    userId: userIdOf(req),
    rev: selection.rev,
  });

/**
 * One request: head-api's answer for a letibot chat, this store's otherwise. A head-api that
 * keeps no selection is a downgrade, not a failure. A route with no remote handler (the
 * content and restore reads) answers from this server for every chat; the session's own
 * selection is still the store a restore re-anchors.
 */
const handle = (local, remote) => async (req, res) => {
  try {
    const target = await letibotRequest(req);
    if (target && remote) {
      const result = await remote(target, req);
      if (result.ok) {
        return res.json(result.selection);
      }
      if (!result.unsupported) {
        return res
          .status(result.status)
          .json({ error: result.error, ...(result.fence ? { fence: result.fence } : {}) });
      }
      logger.debug(`[selection] head-api keeps no selection (${result.status} ${result.error})`);
      return res.json({ ...(await local(req, target)), textOnly: true });
    }
    res.json(await local(req, target));
  } catch (error) {
    if (error instanceof Selection.SelectionError || error instanceof SelectionEditError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error('[selection] request failed', error);
    res.status(500).json({ error: 'selection request failed' });
  }
};

const deps = () => ({ getUserKeyValues });

router.get(
  '/:conversationId',
  handle(
    (req) => Selection.getSelection(userIdOf(req), req.params.conversationId),
    (target) => fetchLetibotSelection(deps(), target),
  ),
);

router.put(
  '/:conversationId',
  handle(
    async (req) => {
      const selection = await Selection.putSelection(
        userIdOf(req),
        req.params.conversationId,
        req.body,
      );
      announce(req, selection);
      return selection;
    },
    async (target, req) => {
      /* The same checks the local store makes, before anything reaches the session. */
      const checked = Selection.checkWrite(req.body);
      const result = await putLetibotSelection(deps(), target, checked);
      if (result.ok) {
        announce(req, result.selection);
      }
      return result;
    },
  ),
);

/** The chat's selection settings: `{ askEdits }` makes the model's picture edits proposals. */
router.put(
  '/:conversationId/settings',
  handle((req) => Selection.putSettings(userIdOf(req), req.params.conversationId, req.body)),
);

router.delete(
  '/:conversationId',
  handle(
    async (req) => {
      const selection = await Selection.clearSelection(userIdOf(req), req.params.conversationId);
      announce(req, selection);
      return selection;
    },
    async (target, req) => {
      const result = await clearLetibotSelection(deps(), target);
      if (result.ok) {
        announce(req, result.selection);
      }
      return result;
    },
  ),
);

/** The versions one message keeps of its diagrams and proposals, reloaded after an edit. */
router.get(
  '/:conversationId/content/:messageId',
  handle(async (req) => {
    const message = await readContentMessage(
      userIdOf(req),
      req.params.conversationId,
      req.params.messageId,
    );
    if (!message) {
      throw new SelectionEditError('message not found', 404);
    }
    const metadata = message.metadata ?? {};
    return {
      messageId: message.messageId,
      metadata: {
        mermaidVersions: metadata.mermaidVersions,
        svgVersions: metadata.svgVersions,
        proposals: metadata.proposals,
      },
    };
  }),
);

/** Restore or Undo: an older version of a diagram becomes the newest. */
router.post(
  '/:conversationId/restore',
  handle((req, target) =>
    restoreVersion(
      userIdOf(req),
      req.params.conversationId,
      { target: req.body?.target, version: req.body?.version },
      storeOf(userIdOf(req), req.params.conversationId, target),
    ),
  ),
);

/** The person's own edit of a fence: `{ target, base_version, text }` becomes the next version. */
router.post(
  '/:conversationId/save',
  handle((req, target) =>
    saveContentVersion(
      userIdOf(req),
      req.params.conversationId,
      {
        target: req.body?.target,
        base_version: req.body?.base_version,
        text: req.body?.text,
      },
      storeOf(userIdOf(req), req.params.conversationId, target),
    ),
  ),
);

module.exports = router;
