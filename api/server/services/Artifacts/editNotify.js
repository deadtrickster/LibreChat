/**
 * Artifact edit callbacks from artifactd. artifactd posts every edit here with
 * ARTIFACTD_NOTIFY_TOKEN; LibreChat finds the originating chat and sends the
 * edit line as the operator's own prompt through the same chat route a typed
 * message uses. A letibot origin is pinged only when the session is
 * remote-controlled and bound to a chat; otherwise the edit is recorded by
 * artifactd and nobody is woken.
 */
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const { logger } = require('@librechat/data-schemas');
const {
  fetchLetibotSessions,
  generateShortLivedToken,
  isLetibotEndpoint,
} = require('@librechat/api');
const { getMessages, getUserKeyValues } = require('~/models');

const NO_PARENT = '00000000-0000-0000-0000-000000000000';
const DEFAULT_ENDPOINT = 'letibot';

function present(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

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

/** The operator account that owns the letibot endpoint's stored head-api key. */
function operatorUserId() {
  const users = parseUsers(process.env.LETIBOT_NOTIFY_USERS);
  if (users.has('operator')) {
    return users.get('operator');
  }
  if (users.size === 1) {
    return [...users.values()][0];
  }
  return '';
}

function notifyEndpoint() {
  return process.env.LETIBOT_NOTIFY_ENDPOINT || DEFAULT_ENDPOINT;
}

function parseSeat(seat) {
  const text = String(seat ?? '').trim();
  const at = text.lastIndexOf('/');
  if (at >= 0 && at + 1 < text.length) {
    return { box: text.slice(0, at), session: text.slice(at + 1) };
  }
  return { box: '', session: text };
}

function letibotEndpoints(appConfig, fallback) {
  const names = new Set();
  const definitions = appConfig?.endpoints?.custom;
  if (Array.isArray(definitions)) {
    for (const definition of definitions) {
      if (isLetibotEndpoint(definition) && present(definition?.name)) {
        names.add(definition.name.trim());
      }
    }
  }
  if (present(fallback)) {
    names.add(fallback.trim());
  }
  return [...names];
}

function modelAliases({ modelId, sessionId, seat }) {
  const out = new Set();
  for (const name of [modelId, sessionId, seat]) {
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

async function findBoundConversation({ userId, endpoints, sessionId, modelId, seat }) {
  const Conversation = mongoose.models.Conversation;
  if (!Conversation) {
    return null;
  }
  const names = modelAliases({ modelId, sessionId, seat });
  for (const endpoint of endpoints) {
    const convo = await Conversation.findOne({
      user: userId,
      endpoint,
      $or: [{ model: { $in: names } }, { model: sessionId }, { letibotSessionId: sessionId }],
    })
      .sort({ updatedAt: -1 })
      .lean();
    if (convo) {
      return convo;
    }
  }
  return null;
}

function findSession(sessions, sessionId, seat) {
  return (
    sessions.find(
      (row) => row.id === sessionId || row.model_id === sessionId || row.model_id === seat,
    ) || null
  );
}

function editPromptText(body) {
  const title = present(body?.title) ? body.title.trim() : body?.file || 'artifact';
  const lines = [
    `edited artifact ${body?.artifact_id ?? ''}: ${title} v${body?.base_version ?? '?'} -> v${body?.version ?? '?'}`,
  ];
  if (present(body?.file)) {
    lines.push(`file: ${body.file}`);
  }
  if (present(body?.url)) {
    lines.push(`url: ${body.url}`);
  }
  lines.push('', String(body?.diff ?? ''));
  if (body?.diff_truncated) {
    lines.push('(diff truncated)');
  }
  return lines.join('\n');
}

/** The endpoint type the edit notice goes out under: the chat's own unless it is `custom` or
 *  absent, and then the agents endpoint is `agents` and every other one is `custom`. */
function endpointTypeOf(declared, endpoint) {
  if (present(declared) && declared !== 'custom') {
    return declared;
  }
  if (endpoint === 'agents') {
    return 'agents';
  }
  return 'custom';
}

async function sendChatPrompt({ userId, convo, text, deps = {} }) {
  const fetchImpl = deps.fetchImpl || fetch;
  const readMessages = deps.getMessages || getMessages;
  const sign = deps.generateShortLivedToken || generateShortLivedToken;
  const endpoint = present(convo?.endpoint) ? convo.endpoint : 'agents';
  const endpointType = endpointTypeOf(convo?.endpointType, endpoint);
  const last = await readMessages(
    { conversationId: convo.conversationId, user: userId },
    'messageId',
    { sort: { createdAt: -1 }, limit: 1 },
  );
  const parentMessageId = last?.[0]?.messageId || NO_PARENT;
  const messageId = deps.uuid ? deps.uuid() : uuidv4();
  const clientRequestId = deps.uuid ? deps.uuid() : uuidv4();
  const payload = {
    text,
    sender: 'User',
    isCreatedByUser: true,
    error: false,
    parentMessageId,
    conversationId: convo.conversationId,
    messageId,
    clientRequestId,
    timezone: 'UTC',
    generationProtocolVersion: 2,
    endpoint,
    endpointType,
    model: convo.model,
    key: String(Date.now()),
  };
  const token = sign(userId);
  const base = String(
    deps.internalBase ||
      process.env.LIBRECHAT_INTERNAL_URL ||
      `http://127.0.0.1:${process.env.PORT || 3080}`,
  ).replace(/\/+$/, '');
  const url = `${base}/api/agents/chat/${encodeURIComponent(endpoint)}`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-librechat-generation-protocol': '2',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(deps.timeoutMs || 15_000),
  });
  const raw = await response.text().catch(() => '');
  if (!response.ok) {
    throw new Error(`chat start failed (${response.status}): ${raw.slice(0, 200)}`);
  }
  return { conversationId: convo.conversationId, messageId };
}

async function checkLetibotOrigin({ origin, appConfig, deps = {} }) {
  const seat = String(origin?.seat ?? '').trim();
  const { session: sessionId } = parseSeat(seat);
  const userId = deps.operatorUserId ?? operatorUserId();
  const endpoint = deps.endpoint || notifyEndpoint();
  if (!userId) {
    return {
      bound: false,
      remote_control: false,
      session: sessionId,
      error: 'no operator user configured',
    };
  }
  const result = await fetchLetibotSessions(
    { getUserKeyValues: deps.getUserKeyValues || getUserKeyValues },
    { appConfig, userId, endpoint },
  );
  if (!result.ok) {
    return {
      bound: false,
      remote_control: false,
      session: sessionId,
      error: result.error?.message || 'could not list letibot sessions',
    };
  }
  const row = findSession(result.sessions, sessionId, seat);
  const endpoints = letibotEndpoints(appConfig, endpoint);
  const convo = await findBoundConversation({
    userId,
    endpoints,
    sessionId,
    modelId: row?.model_id,
    seat,
  });
  return {
    bound: !!convo,
    remote_control: row?.remote_control === true,
    session: sessionId,
  };
}

async function notifyLetibot(body, origin, appConfig, deps) {
  const seat = String(origin?.seat ?? '').trim();
  const { session: sessionId } = parseSeat(seat);
  const userId = deps.operatorUserId ?? operatorUserId();
  const endpoint = deps.endpoint || notifyEndpoint();
  if (!userId) {
    return { notified: false, error: 'no operator user configured' };
  }
  const result = await fetchLetibotSessions(
    { getUserKeyValues: deps.getUserKeyValues || getUserKeyValues },
    { appConfig, userId, endpoint },
  );
  if (!result.ok) {
    return { notified: false, error: result.error?.message || 'could not list letibot sessions' };
  }
  const row = findSession(result.sessions, sessionId, seat);
  if (!row || row.remote_control !== true) {
    return { notified: false, skipped: 'session is not remote-controlled' };
  }
  const endpoints = letibotEndpoints(appConfig, endpoint);
  const convo = await findBoundConversation({
    userId,
    endpoints,
    sessionId,
    modelId: row.model_id,
    seat,
  });
  if (!convo) {
    return { notified: false, skipped: 'no chat bound to session' };
  }
  try {
    const sent = await sendChatPrompt({
      userId,
      convo: { ...convo, model: convo.model || row.model_id },
      text: editPromptText(body),
      deps,
    });
    return { notified: true, conversation_id: sent.conversationId };
  } catch (error) {
    return { notified: false, error: error?.message || String(error) };
  }
}

async function notifyLibrechat(body, origin, deps) {
  const conversationId = String(origin?.conversation_id ?? '').trim();
  const userId = String(origin?.user ?? '').trim();
  if (!conversationId || !userId) {
    return { notified: false, skipped: 'librechat origin is missing conversation or user' };
  }
  const Conversation = mongoose.models.Conversation;
  const convo = Conversation
    ? await Conversation.findOne({ conversationId, user: userId }).lean()
    : null;
  if (!convo) {
    return { notified: false, skipped: 'no such conversation' };
  }
  try {
    const sent = await sendChatPrompt({
      userId,
      convo,
      text: editPromptText(body),
      deps,
    });
    return { notified: true, conversation_id: sent.conversationId };
  } catch (error) {
    return { notified: false, error: error?.message || String(error) };
  }
}

async function handleArtifactEdited(body, opts = {}) {
  const origin = body?.origin;
  if (!origin || typeof origin !== 'object') {
    return { notified: false, skipped: 'no origin' };
  }
  const deps = opts.deps || {};
  try {
    if (origin.kind === 'letibot') {
      return await notifyLetibot(body, origin, opts.appConfig, deps);
    }
    if (origin.kind === 'librechat') {
      return await notifyLibrechat(body, origin, deps);
    }
    return { notified: false, skipped: 'unknown origin kind' };
  } catch (error) {
    logger.error('[artifactsShare] edit callback failed', error);
    return { notified: false, error: error?.message || String(error) };
  }
}

async function handleArtifactEditCheck(body, opts = {}) {
  const origin =
    body?.origin || (present(body?.seat) ? { kind: 'letibot', seat: body.seat } : null);
  if (!origin || origin.kind !== 'letibot') {
    return { bound: true, remote_control: true, session: '' };
  }
  try {
    return await checkLetibotOrigin({ origin, appConfig: opts.appConfig, deps: opts.deps || {} });
  } catch (error) {
    logger.warn('[artifactsShare] edit check failed', error);
    return {
      bound: false,
      remote_control: false,
      session: parseSeat(origin.seat).session,
      error: error?.message || String(error),
    };
  }
}

function equalSecret(given, want) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(want ?? ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  handleArtifactEdited,
  handleArtifactEditCheck,
  equalSecret,
  parseUsers,
  parseSeat,
  editPromptText,
  sendChatPrompt,
  modelAliases,
};
