/**
 * Mind map REST API: the day or week graph of the caller's own conversations.
 * Every route needs a session; all but /enabled answer 404 while ARANGO_URL is unset.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const MindMap = require('~/server/services/MindMap');

const router = express.Router();
router.use(requireJwtAuth);

router.get('/enabled', (_req, res) => res.json({ enabled: MindMap.isEnabled() }));

router.use((_req, res, next) => {
  if (!MindMap.isEnabled()) {
    return res.status(404).json({ error: 'mind map is not enabled' });
  }
  next();
});

router.get('/:kind/:date', async (req, res) => {
  const user = {
    id: String(req.user.id ?? req.user._id),
    role: req.user.role,
    tenantId: req.user.tenantId,
  };
  try {
    const graph = await MindMap.getService().getGraph(user, req.params.kind, req.params.date, {
      wait: req.query.wait === '1',
    });
    res.json(graph);
  } catch (error) {
    if (error instanceof MindMap.MindMapError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error('[mindmap] request failed', error);
    res.status(500).json({ error: 'mind map request failed' });
  }
});

module.exports = router;
