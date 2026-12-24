/**
 * GET /api/artifacts/gallery?limit=&before= -> { items, nextCursor }
 * The signed-in user's artifacts across their chats, for the sidebar's Artifacts panel.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { listArtifacts } = require('~/server/services/Artifacts/gallery');

const router = express.Router();

router.get('/', requireJwtAuth, async (req, res) => {
  try {
    const page = await listArtifacts(req.user.id, {
      limit: req.query.limit,
      before: req.query.before,
    });
    res.json(page);
  } catch (error) {
    logger.error('[artifacts/gallery] list failed', error);
    res.status(500).json({ error: 'artifacts_list_failed' });
  }
});

module.exports = router;
