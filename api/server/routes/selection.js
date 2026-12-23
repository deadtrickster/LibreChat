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
    if (error instanceof Selection.SelectionError) {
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

router.delete(
  '/:conversationId',
  handle(async (req) => {
    const selection = await Selection.clearSelection(userIdOf(req), req.params.conversationId);
    announce(req, selection);
    return selection;
  }),
);

module.exports = router;
