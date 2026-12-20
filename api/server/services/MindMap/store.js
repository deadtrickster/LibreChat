/** Mongo side: which conversations of a user had messages in a period, and their messages. */
const mongoose = require('mongoose');

function createMongoStore() {
  return {
    /** Conversations with a message created in [start, end); temporary chats excluded. */
    async listConversations(userId, start, end) {
      const { Message, Conversation } = mongoose.models;
      const active = await Message.aggregate([
        { $match: { user: userId, createdAt: { $gte: start, $lt: end } } },
        { $group: { _id: '$conversationId', turns: { $sum: 1 } } },
      ]);
      if (active.length === 0) {
        return [];
      }
      const turnsIn = new Map(active.map((a) => [a._id, a.turns]));
      const convos = await Conversation.find({
        user: userId,
        conversationId: { $in: [...turnsIn.keys()] },
        expiredAt: null,
      })
        .select('conversationId title updatedAt importance')
        .lean();
      return convos.map((c) => ({
        conversationId: c.conversationId,
        title: c.title,
        updatedAt: c.updatedAt,
        importance: c.importance,
        periodTurns: turnsIn.get(c.conversationId) ?? 0,
      }));
    },
    async getMessages(userId, conversationId) {
      const { Message } = mongoose.models;
      return Message.find({ user: userId, conversationId })
        .select('sender isCreatedByUser text content createdAt')
        .sort({ createdAt: 1 })
        .lean();
    },
  };
}

module.exports = { createMongoStore };
