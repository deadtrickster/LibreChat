const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const Collab = require('~/server/services/Collab');

/**
 * A turn in a shared conversation: one generation at a time, humans pre-empt personas, and a
 * participant may continue or edit only the replies of their own turns.
 */
async function guardCollabTurn(req, res, next) {
  const collab = req.collab;
  if (!collab) {
    return next();
  }
  const { conversationId } = collab;
  try {
    const { isContinued, editedContent, responseMessageId } = req.body ?? {};
    if ((isContinued || editedContent != null) && responseMessageId) {
      const foreign = await mongoose.models.Message.exists({
        conversationId,
        messageId: responseMessageId,
        user: { $ne: req.user.id },
      });
      if (foreign) {
        return res.status(403).json({
          type: 'collab_foreign_turn',
          message: 'Only the participant who started this turn can continue or edit it.',
        });
      }
    }

    const admission = await Collab.admitHumanTurn({ conversationId, user: req.user });
    if (!admission.ok) {
      return res.status(admission.status).json(admission.body);
    }

    res.on('finish', () => {
      if (res.statusCode < 300) {
        Collab.publish(conversationId, {
          type: 'generation',
          userId: req.user.id,
          name: req.user.name || req.user.username,
        });
      }
    });
    next();
  } catch (error) {
    logger.error('[guardCollabTurn] admission failed', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = guardCollabTurn;
