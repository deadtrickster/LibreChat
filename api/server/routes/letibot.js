/**
 * letibot card notifications. `letibot-mcp head-api` posts here when an exposed session raises a
 * permission or question card and no LibreChat completion request is attached, and once more when
 * that card is answered somewhere else.
 *
 * Auth is a shared secret (`Authorization: Bearer $LETIBOT_NOTIFY_TOKEN`), never a session. The
 * body's label is the head-api token label and names the LibreChat account through
 * `LETIBOT_NOTIFY_USERS=label:userId,...`; the account's conversation with that session is found
 * by its endpoint and model (or session id) and created when it has none.
 */
const crypto = require('node:crypto');
const express = require('express');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const { Constants, settleLetibotCardText } = require('librechat-data-provider');
const { logger } = require('@librechat/data-schemas');
const { getMessages, saveConvo, saveMessage, stampConvoLastResponse } = require('~/models');

const router = express.Router();

const DEFAULT_ENDPOINT = 'letibot';
const NO_PARENT = Constants.NO_PARENT;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function equalSecret(given, want) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(want ?? ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bearerOf(header) {
  const match = /^Bearer\s+(.+)$/i.exec(String(header ?? '').trim());
  return match ? match[1].trim() : '';
}

/** `LETIBOT_NOTIFY_USERS=label:userId,label:userId`. Read per request so tests and reloads see it. */
function parseUsers(raw) {
  const users = new Map();
  for (const pair of String(raw ?? '').split(',')) {
    const at = pair.indexOf(':');
    if (at <= 0) {
      continue;
    }
    const label = pair.slice(0, at).trim();
    const userId = pair.slice(at + 1).trim();
    if (label && userId) {
      users.set(label, userId);
    }
  }
  return users;
}

function notifyConfig() {
  return {
    token: process.env.LETIBOT_NOTIFY_TOKEN || '',
    endpoint: process.env.LETIBOT_NOTIFY_ENDPOINT || DEFAULT_ENDPOINT,
    users: parseUsers(process.env.LETIBOT_NOTIFY_USERS),
  };
}

const present = (value) => typeof value === 'string' && value.trim().length > 0;

/**
 * Every model string a conversation with this session may be stored under. A session's
 * `/v1/models` id becomes its title after the first turn, so the short id the picker listed when
 * the chat was opened and every id head-api was addressed by are matched too.
 */
function modelAliases({ modelId, sessionId, aliases }) {
  const out = new Set();
  for (const name of [modelId, sessionId, ...(Array.isArray(aliases) ? aliases : [])]) {
    if (present(name)) {
      out.add(name.trim());
    }
  }
  if (present(modelId) && present(sessionId) && sessionId.length > 10) {
    const at = modelId.lastIndexOf('@');
    if (at > 0) {
      out.add(`…${sessionId.slice(-8)}${modelId.slice(at)}`);
    }
  }
  return [...out];
}

async function findConversation({ userId, endpoint, sessionId, names }) {
  const Conversation = mongoose.models.Conversation;
  return Conversation.findOne({
    user: userId,
    endpoint,
    $or: [{ model: { $in: names } }, { model: sessionId }, { letibotSessionId: sessionId }],
  })
    .sort({ updatedAt: -1 })
    .lean();
}

async function ensureConversation({ userId, endpoint, sessionId, modelId, title, aliases }) {
  const names = modelAliases({ modelId, sessionId, aliases });
  const found = await findConversation({ userId, endpoint, sessionId, names });
  if (found) {
    if (found.letibotSessionId !== sessionId) {
      await mongoose.models.Conversation.updateOne(
        { conversationId: found.conversationId, user: userId },
        { $set: { letibotSessionId: sessionId } },
        { timestamps: false },
      ).catch((error) => logger.warn('[letibot] session id stamp failed', error?.message));
    }
    return found;
  }
  const conversationId = uuidv4();
  const name = present(title) ? title.trim() : String(modelId).split('@')[0] || DEFAULT_ENDPOINT;
  await saveConvo(
    { userId },
    { conversationId, title: name, endpoint, model: modelId, letibotSessionId: sessionId },
    { context: 'letibot.notify.createConversation' },
  );
  return {
    conversationId,
    user: userId,
    title: name,
    endpoint,
    model: modelId,
    letibotSessionId: sessionId,
  };
}

async function handleCard(res, config, body) {
  const {
    label,
    session_id: sessionId,
    model_id: modelId,
    decision_id: decisionId,
    markdown,
  } = body;
  if (
    !present(label) ||
    !present(sessionId) ||
    !present(modelId) ||
    !present(decisionId) ||
    !present(markdown)
  ) {
    return res
      .status(400)
      .json({ error: 'label, session_id, model_id, decision_id and markdown are required' });
  }
  const userId = config.users.get(label);
  if (!userId) {
    return res.status(404).json({ error: 'no LibreChat user is mapped to this label' });
  }
  const convo = await ensureConversation({
    userId,
    endpoint: config.endpoint,
    sessionId,
    modelId,
    title: body.title,
    aliases: body.aliases,
  });

  const Message = mongoose.models.Message;
  const existing = await Message.findOne({
    conversationId: convo.conversationId,
    user: userId,
    'metadata.letibotDecisionId': decisionId,
  }).lean();
  if (existing) {
    return res.json({
      ok: true,
      duplicate: true,
      conversationId: convo.conversationId,
      messageId: existing.messageId,
    });
  }

  const history = await getMessages({ conversationId: convo.conversationId });
  const last = [...history].sort((a, b) => new Date(a.createdAt ?? 0) - new Date(b.createdAt ?? 0))[
    history.length - 1
  ];
  const messageId = UUID_RE.test(String(body.message_id ?? '')) ? body.message_id : uuidv4();
  const message = {
    messageId,
    conversationId: convo.conversationId,
    parentMessageId: last?.messageId ?? NO_PARENT,
    isCreatedByUser: false,
    sender: 'Assistant',
    text: markdown,
    user: userId,
    unfinished: false,
    error: false,
    endpoint: config.endpoint,
    model: modelId,
    metadata: {
      letibotDecisionId: decisionId,
      letibotSessionId: sessionId,
      letibotModelId: modelId,
    },
  };
  const saved =
    (await saveMessage({ userId }, message, { context: 'letibot.notify.card' })) ?? message;
  const plain = typeof saved.toObject === 'function' ? saved.toObject() : saved;
  // The same read-state stamp a real reply gets: the sidebar shows the chat as unread until the
  // person opens it.
  await stampConvoLastResponse(userId, convo.conversationId, plain.messageId);
  return res.json({
    ok: true,
    conversationId: convo.conversationId,
    messageId: plain.messageId,
  });
}

/** The card settled: its JSON fence gets `settled`/`note`, and a plain client gets the note line. */
function resolvedText(text, note) {
  const body = String(text ?? '');
  const line = `_(${note})_`;
  const settled = settleLetibotCardText(body, note);
  if (body.includes('```letibot-card') && settled.includes('<!-- letibot:fallback:end -->')) {
    return settled.includes(line)
      ? settled
      : settled.replace('<!-- letibot:fallback:end -->', `${line}\n<!-- letibot:fallback:end -->`);
  }
  return settled.includes(line) ? settled : `${settled.trimEnd()}\n\n${line}\n`;
}

async function handleResolved(res, config, body) {
  const { label, session_id: sessionId, model_id: modelId, decision_id: decisionId } = body;
  if (!present(label) || !present(sessionId) || !present(modelId) || !present(decisionId)) {
    return res
      .status(400)
      .json({ error: 'label, session_id, model_id and decision_id are required' });
  }
  const userId = config.users.get(label);
  if (!userId) {
    return res.status(404).json({ error: 'no LibreChat user is mapped to this label' });
  }
  const names = modelAliases({ modelId, sessionId, aliases: body.aliases });
  const convo = await findConversation({
    userId,
    endpoint: config.endpoint,
    sessionId,
    names,
  });
  if (!convo) {
    return res.json({ ok: true, updated: false });
  }
  const Message = mongoose.models.Message;
  const card = await Message.findOne({
    conversationId: convo.conversationId,
    user: userId,
    'metadata.letibotDecisionId': decisionId,
    isCreatedByUser: false,
  });
  if (!card) {
    return res.json({ ok: true, updated: false });
  }
  const plain = typeof card.toObject === 'function' ? card.toObject() : card;
  const note = present(body.note) ? body.note.trim() : 'answered in a terminal head';
  const text = resolvedText(plain.text, note);
  const content = Array.isArray(plain.content)
    ? plain.content.map((part) => {
        if (
          part &&
          typeof part === 'object' &&
          typeof part.text === 'string' &&
          part.text.includes('```letibot-card')
        ) {
          return { ...part, text: resolvedText(part.text, note) };
        }
        return part;
      })
    : plain.content;
  const metadata = {
    ...(plain.metadata ?? {}),
    letibotResolved: true,
    letibotResolvedNote: note,
  };
  // A repeat or a second notice changes nothing; the message is already marked settled.
  if (text !== plain.text || !plain.metadata?.letibotResolved) {
    await saveMessage(
      { userId },
      { ...plain, text, content, metadata, unfinished: false },
      { context: 'letibot.notify.resolved' },
    );
  }
  return res.json({
    ok: true,
    updated: true,
    conversationId: convo.conversationId,
    messageId: plain.messageId,
  });
}

router.post('/notify', async (req, res) => {
  const config = notifyConfig();
  if (!config.token) {
    return res.status(503).json({ error: 'letibot notifications are not configured' });
  }
  const bearer = bearerOf(req.headers.authorization);
  if (!equalSecret(bearer, config.token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const body = req.body ?? {};
  try {
    if (body.type === 'card') {
      return await handleCard(res, config, body);
    }
    if (body.type === 'resolved') {
      return await handleResolved(res, config, body);
    }
    return res.status(400).json({ error: "type must be 'card' or 'resolved'" });
  } catch (error) {
    logger.error('[letibot] notify failed', error);
    return res.status(500).json({ error: 'notification failed' });
  }
});

module.exports = router;
