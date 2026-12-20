const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const PersonaMemory = require('~/server/services/PersonaMemory');

/** Mounted at /api/social/personas/:id/memory. Only the persona's owner reads or edits it. */
const router = express.Router({ mergeParams: true });

router.use(requireJwtAuth);

router.use(async (req, res, next) => {
  if (!PersonaMemory.isEnabled()) {
    return res.status(404).json({ error: 'not found' });
  }
  try {
    const owner = await PersonaMemory.personaOwner(req.params.id);
    if (!owner) {
      return res.status(404).json({ error: 'persona not found' });
    }
    if (owner !== String(req.user.id)) {
      return res.status(403).json({ error: 'not the persona owner' });
    }
    next();
  } catch (err) {
    handleError(res, err);
  }
});

function handleError(res, err) {
  if (err instanceof PersonaMemory.MemoryError) {
    return res.status(err.status).json({ error: err.message });
  }
  logger.error('[personaMemory]', err);
  res.status(500).json({ error: 'memory unavailable' });
}

router.get('/', async (req, res) => {
  try {
    const groups = await PersonaMemory.listMemory(req.params.id, {
      includeInvalid: req.query.all === 'true',
    });
    res.json({ groups });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/:factId', async (req, res) => {
  try {
    const ok = await PersonaMemory.forget(req.params.id, req.params.factId, { hard: true });
    if (!ok) {
      return res.status(404).json({ error: 'fact not found' });
    }
    res.json({ deleted: req.params.factId });
  } catch (err) {
    handleError(res, err);
  }
});

module.exports = router;
