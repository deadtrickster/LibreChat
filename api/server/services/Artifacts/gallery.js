/**
 * The user's artifacts across chats: every `:::artifact` block in their saved replies, newest
 * first, with the chat each came from. Read-only; the blocks stay in their messages.
 */
const { Message, Conversation } = require('~/db/models');
const { extractArtifactBlocks } = require('./publish');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
/** Enough for a page's preview; a longer artifact opens whole from its chat. */
const MAX_PREVIEW_CHARS = 100_000;
const ARTIFACT_MARK = /:::artifact/;

function clampLimit(raw) {
  const value = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_LIMIT;
  }
  return Math.min(value, MAX_LIMIT);
}

function parseBefore(raw) {
  if (typeof raw !== 'string' || raw === '') {
    return null;
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * One page of artifacts. Paged by message: a message's blocks always land on the same page, and
 * `nextCursor` is the createdAt of the last message read.
 */
async function listArtifacts(userId, { limit, before } = {}) {
  const pageSize = clampLimit(limit);
  const cursor = parseBefore(before);
  const filter = {
    user: userId,
    isCreatedByUser: false,
    isTemporary: { $ne: true },
    $or: [
      { text: ARTIFACT_MARK },
      { 'content.text': ARTIFACT_MARK },
      { 'content.text.value': ARTIFACT_MARK },
    ],
  };
  if (cursor) {
    filter.createdAt = { $lt: cursor };
  }
  const messages = await Message.find(filter)
    .sort({ createdAt: -1 })
    .limit(pageSize)
    .select('messageId conversationId text content createdAt')
    .lean();

  const conversationIds = [...new Set(messages.map((message) => message.conversationId))];
  const conversations = conversationIds.length
    ? await Conversation.find({ user: userId, conversationId: { $in: conversationIds } })
        .select('conversationId title')
        .lean()
    : [];
  const titles = new Map(conversations.map((convo) => [convo.conversationId, convo.title ?? '']));

  const items = [];
  for (const message of messages) {
    /* A reply whose chat was deleted has no place to open it from. */
    if (!titles.has(message.conversationId)) {
      continue;
    }
    extractArtifactBlocks(message).forEach((block, index) => {
      const content = String(block.content ?? '');
      items.push({
        id: `${message.messageId}:${block.identifier || index}`,
        conversationId: message.conversationId,
        conversationTitle: titles.get(message.conversationId),
        messageId: message.messageId,
        identifier: block.identifier,
        type: block.type,
        title: block.title,
        createdAt: message.createdAt,
        content: content.slice(0, MAX_PREVIEW_CHARS),
        truncated: content.length > MAX_PREVIEW_CHARS,
      });
    });
  }

  const last = messages[messages.length - 1];
  return {
    items,
    nextCursor:
      messages.length === pageSize && last?.createdAt
        ? new Date(last.createdAt).toISOString()
        : null,
  };
}

module.exports = { listArtifacts, clampLimit, MAX_PREVIEW_CHARS };
