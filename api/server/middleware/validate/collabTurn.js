const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');
const { addressedBot } = require('librechat-data-provider');
const Collab = require('~/server/services/Collab');

/**
 * A turn in a shared conversation: one generation at a time, humans pre-empt personas, and a
 * participant may continue or edit only the replies of their own turns. When the chat answers
 * only when mentioned, a turn that does not address the chat's model is refused here: the
 * sender's page routes plain messages to the room post, and this keeps any other caller honest.
 */
async function guardCollabTurn(req, res, next) {
  const collab = req.collab;
  if (!collab) {
    return next();
  }
  const { conversationId } = collab;
  try {
    const { isContinued, editedContent, responseMessageId, isRegenerate } = req.body ?? {};
    if (collab.replies === 'mentions' && !isContinued && !isRegenerate) {
      const text = typeof editedContent?.text === 'string' ? editedContent.text : req.body?.text;
      const selection = collab.selection ?? {};
      const hit = addressedBot(typeof text === 'string' ? text : '', {
        modelLabel: selection.modelLabel ?? selection.model,
      });
      if (!hit) {
        await Collab.refuseTurn({
          conversationId,
          user: req.user,
          type: 'collab_not_addressed',
          status: 409,
        });
        return res.status(409).json({
          type: 'collab_not_addressed',
          error: 'collab_not_addressed',
          message: 'This chat answers only when the bot is mentioned.',
        });
      }
    }
    if ((isContinued || editedContent != null) && responseMessageId) {
      const foreign = await mongoose.models.Message.exists({
        conversationId,
        messageId: responseMessageId,
        user: { $ne: req.user.id },
      });
      if (foreign) {
        await Collab.refuseTurn({
          conversationId,
          user: req.user,
          type: 'collab_foreign_turn',
          status: 403,
        });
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
