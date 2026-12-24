/**
 * One letibot chat as head-api's selection request: the person's own conversation's endpoint and
 * model, and its messages oldest first, which is what the fence-digest mapping reads. The
 * selection route and a turn's snapshot both come through here, so they map the same messages.
 */
const mongoose = require('mongoose');
const { isLetibotChat } = require('@librechat/api');

/** The conversation's messages oldest first, with the fields the diagram fences are read from. */
async function selectionMessages(userId, conversationId) {
  return mongoose.models.Message.find({ conversationId, user: userId })
    .select({ messageId: 1, text: 1, content: 1, createdAt: 1 })
    .sort({ createdAt: 1 })
    .lean();
}

/** The person's own letibot chat as head-api's request, or null for any other conversation. */
async function letibotRequest(req) {
  const userId = String(req.user.id ?? req.user._id);
  const { conversationId } = req.params;
  const convo = await mongoose.models.Conversation.findOne({ conversationId, user: userId })
    .select({ endpoint: 1, model: 1 })
    .lean();
  if (!convo || !isLetibotChat(req.config, convo.endpoint)) {
    return null;
  }
  return {
    appConfig: req.config,
    userId,
    endpoint: convo.endpoint,
    model: convo.model ?? '',
    messages: await selectionMessages(userId, conversationId),
  };
}

module.exports = { letibotRequest, selectionMessages };
