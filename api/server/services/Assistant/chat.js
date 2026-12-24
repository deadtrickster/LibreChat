/**
 * Writes into a person's pinned Assistant chat. Every tier lands here as ordinary messages,
 * marked with how they arrived (`metadata.via`), so the chat is one record of what was asked
 * and answered. Saved through the models layer, so open tabs see them on the live events.
 */
const { v4: uuidv4 } = require('uuid');
const { Constants } = require('librechat-data-provider');
const { modelConfig } = require('./profile');

const VIAS = new Set(['talk', 'quick', 'chat', 'tui', 'session', 'reminder']);

const db = () => require('~/models');

async function lastMessageId(conversationId, userId) {
  const rows = await db().getMessages(
    { conversationId, user: String(userId) },
    'messageId createdAt',
  );
  if (!rows?.length) {
    return Constants.NO_PARENT;
  }
  const last = [...rows].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)).pop();
  return last?.messageId ?? Constants.NO_PARENT;
}

/** The person's words, as typed or as transcribed. */
async function saveAsk(profile, { text, via, messageId, parentMessageId, context }) {
  const cfg = modelConfig() ?? {};
  const message = {
    messageId: messageId || uuidv4(),
    conversationId: profile.conversationId,
    parentMessageId: parentMessageId || (await lastMessageId(profile.conversationId, profile.user)),
    isCreatedByUser: true,
    sender: 'User',
    text,
    user: profile.user,
    endpoint: cfg.endpoint,
    model: cfg.model,
    metadata: { assistant: { via: VIAS.has(via) ? via : 'chat', ...(context && { context }) } },
  };
  return (
    (await db().saveMessage({ userId: profile.user }, message, { context: 'Assistant.saveAsk' })) ??
    message
  );
}

/** The assistant's answer, or a fired reminder. `extra` goes into `metadata.assistant`. */
async function saveAnswer(profile, { text, parentMessageId, extra = {} }) {
  const cfg = modelConfig() ?? {};
  const message = {
    messageId: uuidv4(),
    conversationId: profile.conversationId,
    parentMessageId: parentMessageId || (await lastMessageId(profile.conversationId, profile.user)),
    isCreatedByUser: false,
    sender: profile.name,
    text,
    user: profile.user,
    endpoint: cfg.endpoint,
    model: cfg.model,
    metadata: {
      ...(profile.personaId && { personaId: profile.personaId }),
      assistant: extra,
    },
  };
  return (
    (await db().saveMessage({ userId: profile.user }, message, {
      context: 'Assistant.saveAnswer',
    })) ?? message
  );
}

/** The chat as a guardian sees it: text and who said it, read-only. */
async function transcript(profile, { limit = 200 } = {}) {
  const rows = await db().getMessages(
    { conversationId: profile.conversationId, user: profile.user },
    'messageId text sender isCreatedByUser createdAt metadata',
  );
  return [...(rows ?? [])]
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .slice(-limit)
    .map((m) => ({
      messageId: m.messageId,
      text: m.text,
      sender: m.sender,
      isCreatedByUser: m.isCreatedByUser,
      createdAt: m.createdAt,
      via: m.metadata?.assistant?.via ?? null,
      reminder: m.metadata?.assistant?.reminder ?? null,
      context: m.metadata?.assistant?.context ?? null,
    }));
}

module.exports = { saveAsk, saveAnswer, transcript, lastMessageId };
