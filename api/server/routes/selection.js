/**
 * Selection REST API, mounted at /api/selection/:conversationId. A person reads and writes only
 * their own selection, and only in a conversation they can open. Each write is announced on the
 * conversation's live stream as `selection` with the writer's id and the rev, never the entries:
 * the stream hands it to that person's other tabs only.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const Selection = require('~/server/services/Selection');
const Collab = require('~/server/services/Collab');
const { readContentMessage } = require('~/server/services/Selection/content');
const {
  restoreVersion,
  saveContentVersion,
  SelectionEditError,
} = require('~/server/services/Selection/edit');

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

const announce = (req, selection) =>
  Collab.publish(req.params.conversationId, {
    type: 'selection',
    userId: userIdOf(req),
    rev: selection.rev,
  });

const handle = (work) => async (req, res) => {
  try {
    const selection = await work(req);
    res.json(selection);
  } catch (error) {
    if (error instanceof Selection.SelectionError || error instanceof SelectionEditError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error('[selection] request failed', error);
    res.status(500).json({ error: 'selection request failed' });
  }
};

router.get(
  '/:conversationId',
  handle((req) => Selection.getSelection(userIdOf(req), req.params.conversationId)),
);

router.put(
  '/:conversationId',
  handle(async (req) => {
    const selection = await Selection.putSelection(
      userIdOf(req),
      req.params.conversationId,
      req.body,
    );
    announce(req, selection);
    return selection;
  }),
);

/** The chat's selection settings: `{ askEdits }` makes the model's picture edits proposals. */
router.put(
  '/:conversationId/settings',
  handle((req) => Selection.putSettings(userIdOf(req), req.params.conversationId, req.body)),
);

router.delete(
  '/:conversationId',
  handle(async (req) => {
    const selection = await Selection.clearSelection(userIdOf(req), req.params.conversationId);
    announce(req, selection);
    return selection;
  }),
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
  handle((req) =>
    restoreVersion(userIdOf(req), req.params.conversationId, {
      target: req.body?.target,
      version: req.body?.version,
    }),
  ),
);

/** The person's own edit of a fence: `{ target, base_version, text }` becomes the next version. */
router.post(
  '/:conversationId/save',
  handle((req) =>
    saveContentVersion(userIdOf(req), req.params.conversationId, {
      target: req.body?.target,
      base_version: req.body?.base_version,
      text: req.body?.text,
    }),
  ),
);

module.exports = router;
