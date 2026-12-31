/**
 * letibot cards, sessions and rooms: notifications, the card dock, stopping a turn, the media a
 * tool row shows, the owner's room list and the box's room stream, and device-code pairing.
 *
 * `/notify` is `letibot-mcp head-api` posting here when an exposed session raises a permission or
 * question card and no LibreChat completion request is attached, and once more when that card is
 * answered somewhere else. Auth is a shared secret (`Authorization: Bearer $LETIBOT_NOTIFY_TOKEN`),
 * never a session. The body's label is the head-api token label and names the LibreChat account
 * through `LETIBOT_NOTIFY_USERS=label:userId,...`; the account's conversation with that session is
 * found by its endpoint and model (or session id) and created when it has none.
 *
 * A `selection` push says another head of the session (the TUI) changed its selection; the chat's
 * open tabs refetch it (`/api/selection`, which forwards a letibot chat's selection to head-api).
 *
 * A card is never a chat message, whichever seat raised it: the push only makes sure the
 * conversation exists and announces the card on the event bus, so the dock, the sidebar badge, the
 * island, the tab title and web push refetch. A card raised inside a completion keeps its one line
 * in that message; one raised with no completion attached lives in the dock alone.
 *
 * `/pair/*` links a LibreChat account to a custom endpoint whose config sets `letibotPairing: true`
 * without pasting a key: the browser asks for a device code, a letibot head approves it with
 * `/login chat <code>`, and the token head-api hands back is stored as that user's key. The
 * `device_secret` head-api issues never leaves this process; the browser only ever holds a pairId.
 */
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const {
  getCustomEndpointConfig,
  summarizeOpenCards,
  listNativeOpenCards,
  mergeNativeOpenCards,
  GenerationJobManager,
  fetchLetibotCards,
  fetchLetibotSessions,
  wakeLetibotSession,
  startLetibotSession,
  startLetibotPackage,
  fetchLetibotProjects,
  fetchLetibotProject,
  checkLetibotFolder,
  saveLetibotProject,
  answerLetibotCard,
  interruptLetibotSession,
  recoverLetibotReply,
  recoveredMessage,
  readLetibotWakeTurns,
  submitLetibotCardSecret,
  fetchLetibotModels,
  fetchLetibotModes,
  switchLetibotModel,
  setLetibotMode,
  fetchLetibotStatus,
  setLetibotVisibility,
  fetchLetibotVerbs,
  fetchLetibotMedia,
  runLetibotVerb,
  fetchLetibotToolCall,
  createPhraseService,
  createFilePhraseStore,
  createMemoryPhraseStore,
  phraseConfigFromEnv,
  fetchLetibotChildren,
  fetchLetibotChildTranscript,
  mapLetibotContent,
  normaliseLetibotMessage,
  fetchLetibotTodos,
  addLetibotTodo,
  moveLetibotTodo,
  fetchLetibotRooms,
  fetchLetibotRoomWho,
  readLetibotRoomMessages,
  postLetibotRoomMessage,
  uploadLetibotRoomBlob,
  fetchLetibotRoomBlob,
  openLetibotRoomEvents,
  fetchLetibotSeats,
  fetchLetibotSeatTodos,
  readLetibotSeatMessages,
  postLetibotSeatMessage,
  fileLetibotSeatTodo,
  fetchLetibotRoomPins,
  pinLetibotRoomLine,
  reactLetibotRoomLine,
  searchLetibotRoom,
  fetchLetibotBanners,
  answerLetibotSeatTodo,
  moveLetibotSeatTodo,
  openLetibotSeatEvents,
  splitSseFrames,
  fetchLetibotAttention,
  fetchLetibotReadMarks,
  postLetibotReadMarks,
  isLetibotEndpoint,
  letibotEvents,
  emitLetibotCardOpened,
  emitLetibotCardResolved,
  LETIBOT_CARD_OPENED,
  LETIBOT_CARD_RESOLVED,
} = require('@librechat/api');
const {
  extractEnvVariable,
  cardFromLetibotHeadCard,
  isCardContentPart,
  lostLetibotReply,
} = require('librechat-data-provider');
const { logger } = require('@librechat/data-schemas');
const requireJwtAuth = require('~/server/middleware/requireJwtAuth');
const configMiddleware = require('~/server/middleware/config/app');
const {
  updateUserKey,
  getUserKeyValues,
  getUserById,
  saveConvo,
  saveMessage,
  getMessages,
  updateMessage,
} = require('~/models');
const Collab = require('~/server/services/Collab');
const CadMcp = require('~/server/services/CadMcp');
const signals = require('~/server/services/Letibot/signals');
const { getAppConfig } = require('~/server/services/Config');

const router = express.Router();

/**
 * A 401 from head-api is the stored head key failing, not this browser's session: relayed as 401 it
 * would send the client through a LibreChat token refresh on every panel read. After auth it is a
 * 502; the banners route says what is wrong. Media is fetched outside the refresh path and keeps it.
 */
router.use((req, res, next) => {
  const setStatus = res.status.bind(res);
  res.status = (code) =>
    setStatus(code === 401 && req.user != null && !req.path.startsWith('/media/') ? 502 : code);
  next();
});

const DEFAULT_ENDPOINT = 'letibot';

function equalSecret(given, want) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(want ?? ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bearerOf(header) {
  const match = /^Bearer\s+(.+)$/i.exec(String(header ?? '').trim());
  return match ? match[1].trim() : '';
}

/**
 * `LETIBOT_NOTIFY_USERS=label:userId,label:userId`. Read per request so tests and reloads see it.
 * Split on the last colon: a head-api token label may hold colons, a Mongo user id never does.
 */
function parseUsers(raw) {
  const users = new Map();
  for (const pair of String(raw ?? '').split(',')) {
    if (pair.trim() === '') {
      continue;
    }
    const at = pair.lastIndexOf(':');
    const label = at > 0 ? pair.slice(0, at).trim() : '';
    const userId = at > 0 ? pair.slice(at + 1).trim() : '';
    if (!label || !userId) {
      logger.warn('[letibot] LETIBOT_NOTIFY_USERS: ignoring an entry that is not label:userId');
      continue;
    }
    users.set(label, userId);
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

/** The event bus is in-process: a listener that throws must never fail the notification. */
function emitCardOpened(event) {
  try {
    emitLetibotCardOpened(event);
  } catch (error) {
    logger.warn('[letibot] card-opened listener failed', error?.message);
  }
}

/**
 * Cards this process already announced, so a repeated push of one card is one event and one
 * notification, as it was one message. Oldest dropped first; after a restart a repeat just goes
 * through, and every listener refetches rather than counts.
 */
const ANNOUNCED_MAX = 10_000;
const announcedCards = new Set();

function firstAnnouncement(userId, conversationId, reqId) {
  const key = `${userId}\u0000${conversationId}\u0000${reqId}`;
  if (announcedCards.has(key)) {
    return false;
  }
  announcedCards.add(key);
  if (announcedCards.size > ANNOUNCED_MAX) {
    announcedCards.delete(announcedCards.values().next().value);
  }
  return true;
}

function emitCardResolved(event) {
  try {
    emitLetibotCardResolved(event);
  } catch (error) {
    logger.warn('[letibot] card-resolved listener failed', error?.message);
  }
}

/** The configured custom endpoints that are letibot sessions. */
function letibotEndpoints(appConfig) {
  const definitions = appConfig?.endpoints?.custom;
  if (!Array.isArray(definitions)) {
    return [];
  }
  return definitions
    .filter(isLetibotEndpoint)
    .map((endpoint) => endpoint.name)
    .filter(present);
}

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

/**
 * A board question is relayed onto some exposed session, so the conversation's title names the
 * wrong asker: the push names the seat from head-api's `owner: "board"` keys instead.
 */
function boardAskerOf(body) {
  if (body.owner !== 'board') {
    return {};
  }
  const text = (value) => (present(value) ? value.trim() : '');
  return {
    board: { seat: text(body.seat), seatId: text(body.seat_id), row: text(body.board_row) },
  };
}

async function handleCard(res, config, body) {
  const {
    label,
    session_id: sessionId,
    model_id: modelId,
    decision_id,
    req_id: reqId,
    markdown,
  } = body;
  /* head-api names the card with `req_id`; older senders name it `decision_id`. */
  const decisionId = present(decision_id) ? decision_id : reqId;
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
  // Never a message: the browser refetches its open cards on this event, and push listens too.
  // An older sender names the card with `decision_id`; the event carries that id instead.
  const cardId = present(reqId) ? reqId.trim() : decisionId;
  if (!firstAnnouncement(userId, convo.conversationId, cardId)) {
    return res.json({ ok: true, duplicate: true, conversationId: convo.conversationId });
  }
  emitCardOpened({
    userId,
    conversationId: convo.conversationId,
    title: convo.title ?? '',
    reqId: cardId,
    ...boardAskerOf(body),
  });
  return res.json({ ok: true, conversationId: convo.conversationId });
}

async function handleResolved(res, config, body) {
  const { label, session_id: sessionId, model_id: modelId, decision_id, req_id: reqId } = body;
  const decisionId = present(decision_id) ? decision_id : reqId;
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
    return res.json({ ok: true });
  }
  /* Nothing is edited: the browser drops the card from the dock on this event. An older sender
   * names the card with `decision_id`; the event carries that id instead. */
  emitCardResolved({
    userId,
    conversationId: convo.conversationId,
    reqId: present(reqId) ? reqId.trim() : decisionId,
  });
  return res.json({ ok: true, conversationId: convo.conversationId });
}

/**
 * Another head of the session (the TUI, say) changed its selection: the person's open tabs of
 * that chat refetch it. Never creates a conversation, and says nothing when there is none.
 */
async function handleSelection(res, config, body) {
  const { label, session_id: sessionId, model_id: modelId } = body;
  if (!present(label) || !present(sessionId) || !present(modelId)) {
    return res.status(400).json({ error: 'label, session_id and model_id are required' });
  }
  const userId = config.users.get(label);
  if (!userId) {
    return res.status(404).json({ error: 'no LibreChat user is mapped to this label' });
  }
  const names = modelAliases({ modelId, sessionId, aliases: body.aliases });
  const convo = await findConversation({ userId, endpoint: config.endpoint, sessionId, names });
  if (!convo) {
    return res.json({ ok: true });
  }
  const rev = Number.isFinite(body.rev) ? body.rev : undefined;
  Collab.publish(convo.conversationId, { type: 'selection', userId: String(userId), rev });
  return res.json({ ok: true, conversationId: convo.conversationId });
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
    if (body.type === 'selection') {
      return await handleSelection(res, config, body);
    }
    return res.status(400).json({ error: "type must be 'card', 'resolved' or 'selection'" });
  } catch (error) {
    logger.error('[letibot] notify failed', error);
    return res.status(500).json({ error: 'notification failed' });
  }
});

/** The user's own stored key is the only key a letibot request carries. */
const letibotDeps = () => ({ getUserKeyValues });

/** The same, and the user's conversation by id: a stop may name the chat and not the session. */
const sessionDeps = () => ({
  getUserKeyValues,
  findConversation: async (userId, conversationId) => {
    const row = await mongoose.models.Conversation.findOne({ user: userId, conversationId })
      .select({ endpoint: 1, model: 1 })
      .lean();
    return row ? { endpoint: row.endpoint ?? '', model: row.model ?? '' } : null;
  },
});

function headFailure(res, result) {
  const body = { error: result.error };
  /* head-api's own code and counts ride along when it named them: `window_too_small` is a fold, not
   * a retry, and the chip cannot tell that from the sentence alone. */
  if (typeof result.code === 'string' && result.code !== '') {
    body.code = result.code;
  }
  if (Number.isFinite(result.resident)) {
    body.resident = result.resident;
  }
  if (Number.isFinite(result.window)) {
    body.window = result.window;
  }
  return res.status(result.status).json(body);
}

const ANSWERED_HERE = 'answered in this chat';

/** The answer as the card's message line shows it: the chosen option's label, or the free reply. */
function answerGiven(card, choice, text) {
  if (present(text)) {
    return text.trim();
  }
  const picked = card?.choices.find((entry) => entry.index === choice);
  return picked ? picked.label.trim() : '';
}

const sameCard = (a, b) =>
  a.kind === b.kind && a.title.trim() === b.title.trim() && a.body.trim() === b.body.trim();

/** A stored message as a read hands it out: its fences, and a fence-less card, as parts. */
function asParts(message) {
  const plain = typeof message?.toObject === 'function' ? message.toObject() : message;
  return normaliseLetibotMessage(plain, { backend: 'letibot' });
}

/**
 * One shared card part with its decision settled, when it is this card and still open. With no
 * card from head-api to compare, the message was found by its id and every open card settles.
 */
function settledCardPart(part, { reqId, payload, answer, any }) {
  if (!isCardContentPart(part) || part.card.decision?.status !== 'open') {
    return part;
  }
  const named = reqId !== '' && part.card.decision.id === reqId;
  const same = payload != null && sameCard(part.card, payload);
  if (!named && !same && !any) {
    return part;
  }
  return {
    ...part,
    card: {
      ...part.card,
      decision: { ...part.card.decision, status: 'answered', answer, note: ANSWERED_HERE },
    },
  };
}

/** The message's parts with the card settled, and whether anything changed. */
function settledCopy(plain, card) {
  let changed = false;
  const content = Array.isArray(plain.content)
    ? plain.content.map((part) => {
        const settled = settledCardPart(part, card);
        changed = changed || settled !== part;
        return settled;
      })
    : plain.content;
  return { changed, content };
}

/** Whether a message holds a shared card part for this card that is still open. */
function holdsOpenCardPart(message, payload) {
  const parts = Array.isArray(message.content) ? message.content : [];
  return parts.some(
    (part) =>
      isCardContentPart(part) &&
      part.card.decision?.status === 'open' &&
      ((payload != null && sameCard(part.card, payload)) ||
        (payload != null && part.card.decision.id === payload.decision.id)),
  );
}

/**
 * An answer given in this chat settles the message that holds the card, so its line reads
 * answered with what was chosen. A message the notify route used to save names its card by
 * `metadata.letibotReqId`; a card that arrived inside a completion carries no id, so it is found
 * by its content: the newest message of the conversation with an open card reading as the card
 * head-api listed. An old message is read as parts first and saved as parts. Bookkeeping only:
 * nothing here fails the answer.
 */
async function settleAnsweredCard({ userId, conversationId, reqId, card, choice, text }) {
  const answer = answerGiven(card, choice, text);
  const payload = card ? cardFromLetibotHeadCard(card) : null;
  try {
    const Message = mongoose.models.Message;
    let holders = await Message.find({
      user: userId,
      isCreatedByUser: false,
      $or: [{ 'metadata.letibotReqId': reqId }, { 'metadata.letibotDecisionId': reqId }],
    }).limit(10);
    if (holders.length === 0 && card && present(conversationId)) {
      const recent = await Message.find({
        user: userId,
        conversationId,
        isCreatedByUser: false,
        'metadata.letibotResolved': { $ne: true },
      })
        .sort({ createdAt: -1 })
        .limit(40);
      holders = recent
        .filter((message) => holdsOpenCardPart(asParts(message), payload))
        .slice(0, 1);
    }
    for (const message of holders) {
      const plain = asParts(message);
      const { changed, content } = settledCopy(plain, { reqId, payload, answer, any: !card });
      // A repeat changes nothing; the message is already marked settled.
      if (changed || !plain.metadata?.letibotResolved) {
        const metadata = {
          ...(plain.metadata ?? {}),
          letibotResolved: true,
          letibotResolvedNote: ANSWERED_HERE,
        };
        await saveMessage(
          { userId },
          { ...plain, content, metadata, unfinished: false },
          { context: 'letibot.cards.answer' },
        );
      }
    }
  } catch (error) {
    logger.warn('[letibot] settling an answered card failed', error?.message);
  }
}

/**
 * The session's open cards, oldest first. The client shows one at a time and answers by `req_id`;
 * a chat message is always a prompt.
 */
router.get('/cards', requireJwtAuth, configMiddleware, async (req, res) => {
  const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
  const model = typeof req.query.model === 'string' ? req.query.model : '';
  const result = await fetchLetibotCards(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint,
    model,
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.json({ cards: result.cards });
});

/** Answer exactly the card named by `req_id`: a choice index or free text, never both. */
router.post('/cards/answer', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
  const result = await answerLetibotCard(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint,
    model: typeof body.model === 'string' ? body.model : '',
    reqId: typeof body.req_id === 'string' ? body.req_id : '',
    choice: body.choice,
    text: body.text,
    pattern: body.pattern,
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  // Settled before the answer is acknowledged: the client re-reads the conversation at once.
  await settleAnsweredCard({
    userId: req.user.id,
    conversationId: typeof body.conversation_id === 'string' ? body.conversation_id.trim() : '',
    reqId: typeof body.req_id === 'string' ? body.req_id.trim() : '',
    card: result.card,
    choice: body.choice,
    text: typeof body.text === 'string' ? body.text : undefined,
  });
  return res.json({ answered: true, ...(result.follow ? { follow: true } : {}) });
});

/**
 * The value of one secret or text card, or the refusal of it. A pass-through and nothing else: the
 * value is not logged, not written to any message, and not part of the answer, and no card's line
 * is settled here — a secret never becomes something a conversation reads back.
 */
router.post('/cards/secret', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
  const result = await submitLetibotCardSecret(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint,
    model: typeof body.model === 'string' ? body.model : '',
    reqId: typeof body.req_id === 'string' ? body.req_id : '',
    value: typeof body.value === 'string' ? body.value : undefined,
    refuse: body.refuse === true,
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.json(result.accepted ? { accepted: true } : { refused: true });
});

/**
 * Open cards across every conversation this user owns, for the sidebar badge and island: a
 * letibot session's open cards from head-api, and a native chat's paused ask or approval.
 */
router.get('/cards/open', requireJwtAuth, configMiddleware, async (req, res) => {
  const names = letibotEndpoints(req.config);
  const summary =
    names.length === 0
      ? { total: 0, conversations: [] }
      : await summarizeOpenCards(letibotDeps(), {
          appConfig: req.config,
          userId: req.user.id,
          conversations: (
            await mongoose.models.Conversation.find({
              user: req.user.id,
              endpoint: { $in: names },
            })
              .select({ conversationId: 1, title: 1, endpoint: 1, model: 1 })
              .sort({ updatedAt: -1 })
              .limit(200)
              .lean()
          ).map((row) => ({
            conversationId: row.conversationId,
            title: row.title ?? '',
            endpoint: row.endpoint ?? '',
            model: row.model ?? '',
          })),
        });
  let native = [];
  try {
    native = await listNativeOpenCards(GenerationJobManager, {
      userId: req.user.id,
      tenantId: req.user.tenantId,
    });
  } catch (error) {
    logger.warn('[letibot] listing native open cards failed', error?.message);
  }
  if (native.length === 0) {
    return res.json(summary);
  }
  const rows = await mongoose.models.Conversation.find({
    user: req.user.id,
    conversationId: { $in: native.map((row) => row.conversationId) },
  })
    .select({ conversationId: 1, title: 1, model: 1 })
    .lean();
  const byId = new Map(rows.map((row) => [row.conversationId, row]));
  return res.json(
    mergeNativeOpenCards(
      summary,
      native.map((row) => ({
        ...row,
        title: byId.get(row.conversationId)?.title ?? '',
        model: byId.get(row.conversationId)?.model ?? '',
      })),
    ),
  );
});

/** The session a request names, with the requesting user: its endpoint and model, trimmed. */
function sessionRequest(req) {
  const source = req.method === 'GET' ? req.query : (req.body ?? {});
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  return {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: text(source.endpoint),
    model: text(source.model),
  };
}

/** A session call's failure, or its result narrowed to what the route answers. */
function sessionAnswer(res, result, pick) {
  return result.ok ? res.json(pick(result)) : headFailure(res, result);
}

/*
 * The session behind a letibot conversation: the LLMs it can run, a switch, its mode and its
 * status. In LibreChat the conversation's `model` is the session; the LLM it runs is another thing,
 * and is what the header's chip shows. Every call goes out with the user's own stored key.
 */
router.get('/models', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotModels(letibotDeps(), sessionRequest(req));
  return sessionAnswer(res, result, (ok) => ({ current: ok.current, models: ok.models }));
});

/** The permission points the session can stand at, each with what it lets through unasked. */
router.get('/modes', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotModes(letibotDeps(), sessionRequest(req));
  return sessionAnswer(res, result, (ok) => ({ current: ok.current, modes: ok.modes }));
});

router.post('/model', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await switchLetibotModel(letibotDeps(), {
    ...sessionRequest(req),
    llm: typeof body.llm === 'string' ? body.llm : '',
    when: typeof body.when === 'string' ? body.when : undefined,
  });
  return sessionAnswer(res, result, (ok) => ({ current: ok.current, applies: ok.applies }));
});

/** 200 sets the mode; 202 means head-api raised a consent card, named by `pending_card`. */
router.post('/mode', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await setLetibotMode(letibotDeps(), {
    ...sessionRequest(req),
    mode: typeof body.mode === 'string' ? body.mode : '',
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res
    .status(result.status)
    .json(result.status === 202 ? { pending_card: result.pendingCard } : { mode: result.mode });
});

router.get('/status', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotStatus(letibotDeps(), sessionRequest(req));
  return sessionAnswer(res, result, (ok) => ok.status);
});

/**
 * A signal that fires when the browser goes away before the bytes are done, so head-api's read
 * ends with the request it served.
 */
function abortedWhen(res) {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) {
      controller.abort();
    }
  });
  return controller.signal;
}

/**
 * The bytes of one media item: the picture, model, video or file a tool row shows. The browser
 * never holds head-api's key, so it asks here, and head-api's answer streams through under the
 * item's own content type and uncached. A refusal stays head-api's own: its status, its code and
 * its sentence.
 */
router.get('/media/:id', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotMedia(letibotDeps(), {
    ...sessionRequest(req),
    mediaId: typeof req.params.id === 'string' ? req.params.id : '',
    signal: abortedWhen(res),
  });
  if (!result.ok) {
    if (res.destroyed || res.writableEnded) {
      return undefined;
    }
    // A refusal is as uncached as the bytes: the item may arrive or leave at any time.
    res.setHeader('Cache-Control', 'no-store');
    return res
      .status(result.status)
      .json({ error: { code: result.code, message: result.message } });
  }
  if (res.destroyed || res.writableEnded) {
    return undefined;
  }
  res.status(200);
  res.setHeader('Content-Type', result.contentType);
  if (result.contentLength !== null) {
    res.setHeader('Content-Length', String(result.contentLength));
  }
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  // A browser that leaves mid-stream closes this end too; that is not a failure to log.
  await pipeline(Readable.fromWeb(result.body), res).catch(() => undefined);
  return undefined;
});

/**
 * Whether a person has this chat in sight, reported by the page that shows it. head-api keeps a
 * session interactive while a head reports it visible and for a grace after the last positive sign,
 * so the report that matters is the one that says the person left. `visible` is required: a body
 * without it is a broken caller, not a report of a hidden page.
 */
router.post('/visibility', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  if (typeof body.visible !== 'boolean') {
    return res.status(400).json({ error: { code: 'no_visible', message: 'visible is required' } });
  }
  const result = await setLetibotVisibility(letibotDeps(), {
    ...sessionRequest(req),
    visible: body.visible,
  });
  return sessionAnswer(res, result, (ok) => ({ visible: ok.visible }));
});

/**
 * A CAD card's data: the version's topology.json and view.bin, proxied from cad-mcp under its
 * bearer token so the browser never holds it. The iframe itself makes no request at all.
 */
function cadFailure(res, error) {
  const status = error instanceof CadMcp.CadMcpError ? error.status : 502;
  if (res.destroyed || res.writableEnded) {
    return undefined;
  }
  res.setHeader('Cache-Control', 'no-store');
  return res.status(status).json({ error: { code: 'cad_mcp', message: error.message } });
}

router.get('/cad/:modelId/v/:version/topology.json', requireJwtAuth, async (req, res) => {
  try {
    const bytes = await CadMcp.fetchTopologyBytes(req.params.modelId, req.params.version);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(bytes);
  } catch (error) {
    return cadFailure(res, error);
  }
});

router.get('/cad/:modelId/v/:version/view.bin', requireJwtAuth, async (req, res) => {
  try {
    const bytes = await CadMcp.fetchViewBytes(req.params.modelId, req.params.version);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(bytes);
  } catch (error) {
    return cadFailure(res, error);
  }
});

/** Every version of one CAD model, for the card's version strip and its latest-version watch. */
router.get('/cad/:modelId/history', requireJwtAuth, async (req, res) => {
  try {
    const history = await CadMcp.cadHistory(req.params.modelId);
    return res.status(200).json(history);
  } catch (error) {
    return cadFailure(res, error);
  }
});

/** Restore: an older version copied forward by cad_revert, as the card's Restore button asks. */
router.post('/cad/:modelId/revert', requireJwtAuth, async (req, res) => {
  try {
    const version = CadMcp.versionNumber(req.body?.version);
    const reverted = await CadMcp.cadRevert(req.params.modelId, version);
    if (reverted?.ok === false) {
      return res.status(400).json({ error: { code: 'cad_revert', message: reverted.message } });
    }
    return res.status(200).json(reverted);
  } catch (error) {
    return cadFailure(res, error);
  }
});

/**
 * Stop the session's running turn. Closing the completion stream does not stop it; head-api does,
 * and the open stream then ends itself with `_Stopped._`. The body names the session by its model,
 * or by the user's conversation with it.
 */
router.post('/interrupt', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const string = (value) => (typeof value === 'string' ? value.trim() : '');
  const result = await interruptLetibotSession(sessionDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: string(body.endpoint),
    model: string(body.model),
    conversationId: string(body.conversationId || body.conversation_id),
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.json({ interrupting: result.interrupting, turn_id: result.turnId });
});

/**
 * The reply a stored turn lost to a stream deadline, read back from the session's own history and
 * written over the stored ending. Answers `{state:'found', message}`, or `running` while the
 * session is still on that turn, or `missing` when its history has no reply for it: never a guess.
 */
router.post('/recover', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const string = (value) => (typeof value === 'string' ? value.trim() : '');
  const conversationId = string(body.conversationId);
  const messageId = string(body.messageId);
  if (!present(conversationId) || !present(messageId)) {
    return res.status(400).json({ error: 'conversationId and messageId are required' });
  }
  const userId = req.user.id;
  try {
    const convo = await mongoose.models.Conversation.findOne({ user: userId, conversationId })
      .select({ endpoint: 1, model: 1 })
      .lean();
    if (!convo || !present(convo.endpoint) || !present(convo.model)) {
      return res.status(404).json({ error: 'no such conversation' });
    }
    const [message] = await getMessages({ conversationId, messageId, user: userId });
    if (!message) {
      return res.status(404).json({ error: 'no such message' });
    }
    if (lostLetibotReply(asParts(message)) == null) {
      return res
        .status(409)
        .json({ error: 'not_lost', message: 'this reply is not missing its end' });
    }
    const [prompt] = present(message.parentMessageId)
      ? await getMessages({ conversationId, messageId: message.parentMessageId, user: userId })
      : [];
    if (!prompt || !prompt.isCreatedByUser) {
      return res.json({ state: 'missing' });
    }
    const createdAt = Date.parse(prompt.createdAt);
    const result = await recoverLetibotReply(letibotDeps(), {
      appConfig: req.config,
      userId,
      endpoint: convo.endpoint,
      model: convo.model,
      prompt: {
        text: typeof prompt.text === 'string' ? prompt.text : '',
        ...(Number.isFinite(createdAt) ? { createdAt } : {}),
      },
    });
    if (!result.ok) {
      return headFailure(res, result);
    }
    if (result.state !== 'found') {
      return res.json({ state: result.state });
    }
    /* Mapped as a read maps it: the answer is drawn at once, never as raw fences until a reload. */
    const reply = recoveredMessage(result.text, {
      messageId,
      userId,
      endpoint: convo.endpoint,
      model: convo.model,
    });
    const updated = await updateMessage(userId, {
      messageId,
      text: reply.text,
      content: reply.content,
      error: false,
      unfinished: false,
    });
    return res.json({
      state: 'found',
      message: {
        ...updated,
        text: reply.text,
        content: reply.content,
        error: false,
        unfinished: false,
      },
    });
  } catch (error) {
    logger.error('[letibot] recovering a reply failed', error);
    return res.status(500).json({ error: 'could not recover the reply' });
  }
});

/** A wake turn's message id: one per chat and turn, so a repeated read stores nothing twice. */
function wakeMessageId(conversationId, turnId) {
  const hex = crypto.createHash('sha256').update(`${conversationId}\n${turnId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The session's wake turns since the chat's record ends, each saved as its own reply after the
 * newest message: the session answered a delivery with no stream open, so nothing else brings
 * them. The record ends at the last wake stored (`metadata.letibotSeq`), else at the newest prompt.
 */
router.post('/wakes', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
  if (!present(conversationId)) {
    return res.status(400).json({ error: 'conversationId is required' });
  }
  const userId = req.user.id;
  try {
    const convo = await mongoose.models.Conversation.findOne({ user: userId, conversationId })
      .select({ endpoint: 1, model: 1 })
      .lean();
    if (!convo || !present(convo.endpoint) || !present(convo.model)) {
      return res.status(404).json({ error: 'no such conversation' });
    }
    const recent = await mongoose.models.Message.find({ user: userId, conversationId })
      .sort({ createdAt: -1 })
      .limit(50)
      .select({ messageId: 1, isCreatedByUser: 1, text: 1, createdAt: 1, metadata: 1, sender: 1 })
      .lean();
    const newest = recent[0];
    if (!newest) {
      return res.json({ messages: [] });
    }
    const anchor = {};
    const storedSeq = newest.metadata?.letibotSeq;
    if (newest.metadata?.letibotWake === true && Number.isFinite(storedSeq)) {
      anchor.afterSeq = storedSeq;
    } else {
      const prompt = recent.find((message) => message.isCreatedByUser);
      const createdAt = prompt ? Date.parse(prompt.createdAt) : NaN;
      if (prompt && typeof prompt.text === 'string') {
        anchor.prompt = {
          text: prompt.text,
          ...(Number.isFinite(createdAt) ? { createdAt } : {}),
        };
      }
      const since = Date.parse(newest.createdAt);
      if (Number.isFinite(since)) {
        anchor.since = since;
      }
    }
    const result = await readLetibotWakeTurns(letibotDeps(), {
      appConfig: req.config,
      userId,
      endpoint: convo.endpoint,
      model: convo.model,
      ...anchor,
    });
    if (!result.ok) {
      return headFailure(res, result);
    }
    const sender = recent.find((message) => !message.isCreatedByUser)?.sender ?? convo.model;
    const saved = [];
    let parentMessageId = newest.messageId;
    for (const turn of result.turns) {
      const messageId = wakeMessageId(conversationId, turn.turnId);
      const reply = recoveredMessage(turn.text, {
        messageId,
        userId,
        endpoint: convo.endpoint,
        model: convo.model,
      });
      const message = await saveMessage(
        { userId },
        {
          messageId,
          conversationId,
          parentMessageId,
          isCreatedByUser: false,
          sender,
          endpoint: convo.endpoint,
          model: convo.model,
          text: reply.text,
          content: reply.content,
          unfinished: false,
          error: false,
          metadata: { letibotWake: true, letibotTurnId: turn.turnId, letibotSeq: turn.lastSeq },
        },
        { context: 'letibot.wakes', insertOnly: true },
      );
      if (message) {
        saved.push(message);
        parentMessageId = message.messageId;
      }
    }
    return res.json({ messages: saved });
  } catch (error) {
    logger.error('[letibot] reading wake turns failed', error);
    return res.status(500).json({ error: 'could not read the wake turns' });
  }
});

/**
 * The letibot sessions head-api holds for this owner's key, newest activity first, grouped by host
 * in the panel. `?archived=1` asks for the archived ones too.
 */
router.get('/sessions', requireJwtAuth, configMiddleware, async (req, res) => {
  const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
  const archived = req.query.archived === '1' || req.query.archived === 'true';
  const result = await fetchLetibotSessions(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint,
    archived,
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.json({ sessions: result.sessions });
});

/**
 * Open a new session in a folder on a host, or in a registered project. head-api answers 201 with
 * the live row; its refusals (`unknown_project`, `no_folder_on_host`, `unknown_folder`,
 * `unknown_host`, `start_failed`, `not_owner`) pass through by code.
 */
router.post('/sessions', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await startLetibotSession(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: typeof body.endpoint === 'string' ? body.endpoint.trim() : '',
    folder: body.folder,
    project: body.project,
    host: body.host,
    model: body.model,
    mode: body.mode,
    prompt: body.prompt,
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.status(201).json({ session: result.session });
});

/**
 * Start a package: a session in a worktree and branch of its own, cut from the folder's repository.
 * Answers the session's row and the package's branch; `package_unsupported` is an older head.
 */
router.post('/packages', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await startLetibotPackage(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: typeof body.endpoint === 'string' ? body.endpoint.trim() : '',
    package: body.package,
    folder: body.folder,
    brief: body.brief,
    model: body.model,
    mode: body.mode,
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.status(201).json({ session: result.session, package: result.package });
});

/**
 * Wake one stored session: head-api answers the row it made live. Its 403/404/409 pass through by
 * code (`not_owner`, `not_in_store`, `held_elsewhere`) so the panel can say which one it met.
 */
router.post('/sessions/:id/wake', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
  const result = await wakeLetibotSession(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint,
    sessionId: typeof req.params.id === 'string' ? req.params.id : '',
    model: typeof body.model === 'string' ? body.model : '',
  });
  if (!result.ok) {
    return headFailure(res, result);
  }
  return res.json({ session: result.session });
});

/**
 * The user's own chat with one session, newest first, or null when there is none yet. A read only:
 * the panel opens this chat, and starts a new one when there is none.
 */
router.get('/sessions/:id/conversation', requireJwtAuth, async (req, res) => {
  const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
  const model = typeof req.query.model === 'string' ? req.query.model.trim() : '';
  const sessionId = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!present(endpoint) || !present(sessionId)) {
    return res.status(400).json({ error: 'endpoint and session id are required' });
  }
  const names = modelAliases({ modelId: model, sessionId });
  const found = await findConversation({ userId: req.user.id, endpoint, sessionId, names });
  if (!found) {
    return res.json({ conversation: null });
  }
  const { _id: _rowId, __v: _version, user: _owner, messages: _ids, ...conversation } = found;
  return res.json({ conversation });
});

const EVENTS_PING_MS = 25_000;

/** A refusal the route answers as `{ error: { code, message } }`: head-api's own, or ours under the
 *  same shape. */
function codedFailure(res, result) {
  return res.status(result.status).json({ error: { code: result.code, message: result.message } });
}

/**
 * The verbs this session's chat may run. Typed text is always a prompt, so this list and
 * `POST /verb` below are the only way a chat acts on the session itself.
 */
router.get('/verbs', requireJwtAuth, configMiddleware, async (req, res) => {
  const endpoint = typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '';
  const model = typeof req.query.model === 'string' ? req.query.model : '';
  const result = await fetchLetibotVerbs(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint,
    model,
  });
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.json({ verbs: result.verbs });
});

/** Run exactly the one line the user picked, and relay the daemon's own reply. */
router.post('/verb', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await runLetibotVerb(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: typeof body.endpoint === 'string' ? body.endpoint.trim() : '',
    model: typeof body.model === 'string' ? body.model : '',
    line: typeof body.line === 'string' ? body.line : '',
  });
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.json(result.run);
});

/*
 * The box's rooms, for an owner's chat only: what the operator's seat reads, and a line said as the
 * operator. These answer for the BOX and not for one session, and the room's own rules are the
 * route's rules — a line over the room's cap, an unknown room, a kind the room does not name and a
 * coordinator nobody can reach all keep the room's own code and sentence, because that sentence is
 * what the operator reads in the TUI. A key without the owner marker meets `403 not_owner`, which
 * is what the client hides the whole area on.
 *
 * `{room}` is `host`, `dm` or `project/<key>`: a project room's id holds a `/` of its own, so the
 * client percent-encodes it and Express hands it back decoded.
 */

/** The head a room request is made against, and the requesting user: their own stored key is the only one. */
function roomRequest(req) {
  const source = req.method === 'GET' ? req.query : (req.body ?? {});
  return {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: typeof source.endpoint === 'string' ? source.endpoint.trim() : '',
  };
}

/** The whole number a body field names, or undefined when it names none. */
function wholeField(value) {
  return Number.isInteger(value) && value >= 0 ? value : undefined;
}

/**
 * Forward head-api's own SSE stream to the browser: whole frames only, a keepalive comment when the
 * upstream has been quiet, and the upstream read aborted the moment the browser leaves. The key
 * never comes back: the response handed in was authenticated with the requesting user's own key.
 */
async function forwardHeadEvents(req, res, opened, abort, label) {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let closed = false;
  let lastWrite = 0;
  const write = (frame) => {
    if (closed) {
      return;
    }
    res.write(`${frame}\n\n`);
    lastWrite = Date.now();
  };
  write(': ready');
  const ping = setInterval(() => {
    if (Date.now() - lastWrite >= EVENTS_PING_MS) {
      write(': ping');
    }
  }, EVENTS_PING_MS);
  // The browser leaving is the only thing that ends the upstream read.
  req.on('close', () => {
    closed = true;
    clearInterval(ping);
    abort.abort();
  });

  const reader = opened.body?.getReader?.();
  if (reader) {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) {
          break;
        }
        buffer += decoder.decode(next.value, { stream: true });
        const split = splitSseFrames(buffer);
        buffer = split.rest;
        for (const frame of split.frames) {
          write(frame);
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        logger.debug(`[letibot] ${label}`, error instanceof Error ? error.message : String(error));
      }
    }
  }
  closed = true;
  clearInterval(ping);
  return res.end();
}

/**
 * What the top banners say: the head key's state, whether head-api answers, and the pinned room
 * announcements. Polled by every tab while visible, so it is one cheap call to the head.
 */
router.get('/banners', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotBanners(letibotDeps(), roomRequest(req));
  return result.ok ? res.json(result.banners) : codedFailure(res, result);
});

router.get('/rooms', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotRooms(letibotDeps(), {
    ...roomRequest(req),
    read: req.query.read,
  });
  return result.ok ? res.json({ rooms: result.rooms }) : codedFailure(res, result);
});

/** The live seats the operator can dm. An older head-api answers 404 and the client hides the list.
 *  `all=1` asks for the seats the head folds out of its default list: its own machinery and the ones
 *  nobody has heard from for a day — the same flag `/seats` takes. */
router.get('/rooms/who', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotRoomWho(letibotDeps(), {
    ...roomRequest(req),
    all: req.query.all,
  });
  return result.ok ? res.json({ you: result.you, seats: result.seats }) : codedFailure(res, result);
});

/**
 * One room's lines, oldest first. Reading moves nothing: the operator's inbox cursor stands where
 * the TUI left it and the `unread` counts do not fall because a chat looked.
 */
router.get('/rooms/:room/messages', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await readLetibotRoomMessages(letibotDeps(), {
    ...roomRequest(req),
    room: req.params.room,
    since: req.query.since,
    last: req.query.last,
    thread: req.query.thread,
    before: req.query.before,
  });
  return result.ok
    ? res.json({ messages: result.messages, last_seq: result.lastSeq })
    : codedFailure(res, result);
});

/** Say one line in a room. The author is `operator` — head-api's seat is the operator's own. */
router.post('/rooms/:room/messages', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await postLetibotRoomMessage(letibotDeps(), {
    ...roomRequest(req),
    room: req.params.room,
    text: typeof body.text === 'string' ? body.text : '',
    to: typeof body.to === 'string' ? body.to.trim() : '',
    thread: wholeField(body.thread),
    kind: typeof body.kind === 'string' ? body.kind.trim() : '',
    attachments: body.attachments,
  });
  return result.ok ? res.status(201).json({ seq: result.seq }) : codedFailure(res, result);
});

/** One file in memory. The room's cap is 8 MiB; the parser takes a little more so head-api
 *  answers with the number rather than the parser with its own words. */
const roomBlobFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 9 * 1024 * 1024, files: 1 },
}).single('file');

/** The parser's refusal in the route's own shape. */
function roomBlobParse(req, res, next) {
  roomBlobFile(req, res, (error) => {
    if (error == null) {
      return next();
    }
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    return res.status(tooLarge ? 413 : 400).json({
      error: {
        code: tooLarge ? 'blob_too_large' : 'invalid_upload',
        message: tooLarge
          ? 'the room takes at most 8 MiB per file'
          : 'the upload is one `file` part',
      },
    });
  });
}

/**
 * One picture into the coordinator's blob store, sent as the form's `file`. The answer is the
 * attachment a line then names in `attachments`; head-api reads the type from the bytes.
 */
router.post('/rooms/blobs', requireJwtAuth, configMiddleware, roomBlobParse, async (req, res) => {
  const result = await uploadLetibotRoomBlob(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '',
    bytes: req.file?.buffer ?? Buffer.alloc(0),
    filename: req.file?.originalname ?? '',
  });
  return result.ok ? res.status(201).json(result.attachment) : codedFailure(res, result);
});

/**
 * One room picture's bytes. The id is the sha256 of the content, so the answer never changes and
 * the browser may keep it; a refusal is head-api's own and is not kept.
 */
/**
 * One room picture, read whole before it is sent: a blob is at most a few MB. Aborting head-api's
 * answer while its body is paused trips an undici assertion that crashes the server, so a reader
 * that leaves does not abort the read.
 */
router.get('/rooms/blobs/:id', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotRoomBlob(letibotDeps(), {
    ...roomRequest(req),
    id: typeof req.params.id === 'string' ? req.params.id : '',
  });
  if (!result.ok) {
    if (res.destroyed || res.writableEnded) {
      return undefined;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res
      .status(result.status)
      .json({ error: { code: result.code, message: result.message } });
  }
  let bytes;
  try {
    bytes = Buffer.from(await new Response(result.body).arrayBuffer());
  } catch (error) {
    logger.warn('[letibot] room blob read failed', error?.message ?? String(error));
    if (res.destroyed || res.writableEnded) {
      return undefined;
    }
    res.setHeader('Cache-Control', 'no-store');
    return res
      .status(502)
      .json({ error: { code: 'head_unreachable', message: 'the picture could not be read' } });
  }
  if (res.destroyed || res.writableEnded) {
    return undefined;
  }
  res.status(200);
  res.setHeader('Content-Type', result.contentType);
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.end(bytes);
  return undefined;
});

/** The room's pinned lines, newest pin first. */
router.get('/rooms/:room/pins', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotRoomPins(letibotDeps(), {
    ...roomRequest(req),
    room: req.params.room,
  });
  return result.ok ? res.json({ pins: result.pins }) : codedFailure(res, result);
});

/** Pin a line, or take the pin off with `on: false`. The pin is the room's, said as the operator. */
router.post('/rooms/:room/pins', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await pinLetibotRoomLine(letibotDeps(), {
    ...roomRequest(req),
    room: req.params.room,
    seq: body.seq,
    on: body.on,
  });
  return result.ok
    ? res.json({ room: result.room, seq: result.seq, pinned: result.pinned })
    : codedFailure(res, result);
});

/** The operator's reaction on a line, added or taken back. */
router.post('/rooms/:room/reactions', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await reactLetibotRoomLine(letibotDeps(), {
    ...roomRequest(req),
    room: req.params.room,
    seq: body.seq,
    emoji: body.emoji,
    on: body.on,
  });
  return result.ok
    ? res.json({ room: result.room, seq: result.seq, reactions: result.reactions })
    : codedFailure(res, result);
});

/** The room's lines that hold `q`, newest first. A read: it moves nothing. */
router.get('/rooms/:room/search', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await searchLetibotRoom(letibotDeps(), {
    ...roomRequest(req),
    room: req.params.room,
    q: req.query.q,
    last: req.query.last,
  });
  return result.ok
    ? res.json({ messages: result.messages, last_seq: result.lastSeq })
    : codedFailure(res, result);
});

/**
 * The room read marks head-api keeps for this user's key, so the phone and the desktop count unread
 * from the same place. `POST` is the ack a view sends for what is on screen; marks never move back.
 */
router.get('/rooms/read', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotReadMarks(letibotDeps(), roomRequest(req));
  return result.ok ? res.json({ marks: result.marks }) : codedFailure(res, result);
});

router.post('/rooms/read', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await postLetibotReadMarks(letibotDeps(), {
    ...roomRequest(req),
    marks: req.body?.marks,
  });
  return result.ok ? res.json({ marks: result.marks }) : codedFailure(res, result);
});

/**
 * Everything waiting on the operator across the head's box, with the newest digest pinned beside
 * it. Reading the list is also what puts this account's head under the signal watcher.
 */
router.get('/attention', requireJwtAuth, configMiddleware, async (req, res) => {
  const request = roomRequest(req);
  const result = await fetchLetibotAttention(letibotDeps(), request);
  if (!result.ok) {
    return codedFailure(res, result);
  }
  let digest = null;
  try {
    await signals.follow(request.userId, request.endpoint);
    digest = await signals.latestDigest(request.userId, request.endpoint);
  } catch (error) {
    logger.warn('[letibot] signal watch could not be recorded', error?.message);
  }
  return res.json({
    items: result.items,
    errors: result.errors,
    box: result.box,
    as_of_ms: result.asOfMs,
    digest,
  });
});

/** Which signal kinds push now, wait for the digest or stay quiet; quiet hours; the digest time. */
router.get('/signals/prefs', requireJwtAuth, configMiddleware, async (req, res) => {
  const { userId, endpoint } = roomRequest(req);
  if (!present(endpoint)) {
    return res
      .status(400)
      .json({ error: { code: 'bad_request', message: 'endpoint is required' } });
  }
  try {
    return res.json(await signals.getPrefs(userId, endpoint));
  } catch (error) {
    logger.warn('[letibot] signal prefs read failed', error?.message);
    return res.status(500).json({ error: { code: 'prefs_unreadable', message: 'Could not read' } });
  }
});

router.post('/signals/prefs', requireJwtAuth, configMiddleware, async (req, res) => {
  const { userId, endpoint } = roomRequest(req);
  if (!present(endpoint)) {
    return res
      .status(400)
      .json({ error: { code: 'bad_request', message: 'endpoint is required' } });
  }
  try {
    return res.json(await signals.setPrefs(userId, endpoint, req.body?.prefs ?? {}));
  } catch (error) {
    logger.warn('[letibot] signal prefs write failed', error?.message);
    return res.status(500).json({ error: { code: 'prefs_unwritable', message: 'Could not save' } });
  }
});

/** Build and deliver a digest now: what waits, what finished and what was decided since the last. */
router.post('/digest/now', requireJwtAuth, configMiddleware, async (req, res) => {
  const { userId, endpoint } = roomRequest(req);
  if (!present(endpoint)) {
    return res
      .status(400)
      .json({ error: { code: 'bad_request', message: 'endpoint is required' } });
  }
  try {
    await signals.follow(userId, endpoint);
    const row = await signals
      .watchModel()
      .findOne({ user: String(userId), endpoint })
      .lean();
    const digest = await signals.runWatch(row, {
      deps: letibotDeps(),
      push: (id, input) => require('~/server/services/Push').notifyUser(id, input),
      loadAppConfig: getAppConfig,
      getUser: getUserById,
      forceDigest: true,
    });
    return res.json({ digest });
  } catch (error) {
    logger.warn('[letibot] digest failed', error?.message);
    return res
      .status(502)
      .json({ error: { code: 'digest_failed', message: 'Could not build it' } });
  }
});

router.post('/digest/dismiss', requireJwtAuth, configMiddleware, async (req, res) => {
  const { userId, endpoint } = roomRequest(req);
  const id = typeof req.body?.id === 'string' ? req.body.id : '';
  try {
    const done = await signals.dismissDigest(userId, endpoint, id);
    return done
      ? res.json({ ok: true })
      : res.status(404).json({ error: { code: 'no_digest', message: 'no such digest' } });
  } catch (error) {
    logger.warn('[letibot] digest dismiss failed', error?.message);
    return res
      .status(500)
      .json({ error: { code: 'dismiss_failed', message: 'Could not dismiss' } });
  }
});

/**
 * The live rooms: one `message` event per line said in the operator's rooms, forwarded from head-api
 * with that user's own head-api key, which never reaches the browser. A frame is forwarded whole, so
 * the keepalive can never land inside an event, and a refusal is head-api's own, before any frame.
 */
router.get('/rooms/events', requireJwtAuth, configMiddleware, async (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    return res.status(401).end();
  }
  const abort = new AbortController();
  const opened = await openLetibotRoomEvents(letibotDeps(), {
    appConfig: req.config,
    userId,
    endpoint: typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '',
    signal: abort.signal,
  });
  if (!opened.ok) {
    return codedFailure(res, opened);
  }
  return forwardHeadEvents(req, res, opened.response, abort, 'room stream ended early');
});

/*
 * Projects, for an owner's chat only: every project head-api knows and one project with its
 * sessions, seats, rooms and board rows. `not_owner` and an older head's 404 pass through by code,
 * and the client hides the area for either.
 */
router.get('/projects', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotProjects(letibotDeps(), roomRequest(req));
  return result.ok ? res.json({ projects: result.projects }) : codedFailure(res, result);
});

router.get('/projects/:name', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotProject(letibotDeps(), {
    ...roomRequest(req),
    name: req.params.name,
  });
  return result.ok ? res.json({ project: result.project }) : codedFailure(res, result);
});

/*
 * Owner-only like the reads above: whether a folder exists on a box (and which project holds it),
 * and a new registry row. head-api's codes pass through under their own status.
 */
router.post('/folders/check', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await checkLetibotFolder(letibotDeps(), {
    ...roomRequest(req),
    host: body.host,
    folder: body.folder,
  });
  return result.ok ? res.json({ check: result.check }) : codedFailure(res, result);
});

router.put('/projects/:name', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await saveLetibotProject(letibotDeps(), {
    ...roomRequest(req),
    name: req.params.name,
    folders: body.folders,
    prefer: body.prefer,
    model: body.model,
    mode: body.mode,
    engine: body.engine,
  });
  return result.ok ? res.status(201).json({ project: result.project }) : codedFailure(res, result);
});

/*
 * The coordinator's seats, for an owner's chat only: the roster across boxes with each seat's open
 * board rows, one seat's board, and the operator's DM thread with it. These answer for the BOX and
 * not for one session; head-api's own refusals keep their code and sentence (`no_seat`, `no_board`,
 * `room_unreachable`, `not_owner`). `{id}` is a seat id with a `/` of its own, so the client
 * percent-encodes it and Express hands it back decoded.
 */
router.get('/seats', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotSeats(letibotDeps(), {
    ...roomRequest(req),
    all: req.query.all,
  });
  return result.ok ? res.json({ seats: result.seats }) : codedFailure(res, result);
});

router.get('/seats/events', requireJwtAuth, configMiddleware, async (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    return res.status(401).end();
  }
  const abort = new AbortController();
  const opened = await openLetibotSeatEvents(letibotDeps(), {
    appConfig: req.config,
    userId,
    endpoint: typeof req.query.endpoint === 'string' ? req.query.endpoint.trim() : '',
    signal: abort.signal,
  });
  if (!opened.ok) {
    return codedFailure(res, opened);
  }
  return forwardHeadEvents(req, res, opened.response, abort, 'seats stream ended early');
});

router.get('/seats/:id/todos', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotSeatTodos(letibotDeps(), {
    ...roomRequest(req),
    seatId: req.params.id,
    all: req.query.all,
  });
  return result.ok
    ? res.json({ seat: result.seat, rows: result.rows, updated_ms: result.updatedMs })
    : codedFailure(res, result);
});

/**
 * File one row on a seat's board as the operator. With `room` and `seq` head-api names the line in
 * the row and answers in that line's thread with a ref to the row, so the two link both ways.
 */
router.post('/seats/:id/todos', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await fileLetibotSeatTodo(letibotDeps(), {
    ...roomRequest(req),
    seatId: req.params.id,
    content: body.content,
    room: body.room,
    seq: body.seq,
  });
  return result.ok
    ? res.status(201).json({ seat: result.seat, content: result.content, line_seq: result.lineSeq })
    : codedFailure(res, result);
});

/*
 * The operator's acts on one board row: the answer to the question it waits on, and the state of a
 * row the operator wrote. Only these two routes write a row; a DM or a chat line never does.
 */
router.post('/seats/:id/todos/answer', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await answerLetibotSeatTodo(letibotDeps(), {
    ...roomRequest(req),
    seatId: req.params.id,
    content: body.content,
    question: body.question,
    choice: body.choice,
    note: body.note,
    text: body.text,
    abstain: body.abstain,
  });
  return result.ok
    ? res.json({
        seat: result.seat,
        content: result.content,
        question: result.question,
        answered: true,
        already: result.already,
        reply: result.reply,
      })
    : codedFailure(res, result);
});

router.patch('/seats/:id/todos', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await moveLetibotSeatTodo(letibotDeps(), {
    ...roomRequest(req),
    seatId: req.params.id,
    content: body.content,
    status: body.status,
  });
  return result.ok
    ? res.status(202).json({
        accepted: true,
        changed: result.changed,
        seat: result.seat,
        content: result.content,
        status: result.status,
      })
    : codedFailure(res, result);
});

router.get('/seats/:id/messages', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await readLetibotSeatMessages(letibotDeps(), {
    ...roomRequest(req),
    seatId: req.params.id,
    since: req.query.since,
    last: req.query.last,
  });
  return result.ok
    ? res.json({ messages: result.messages, last_seq: result.lastSeq })
    : codedFailure(res, result);
});

router.post('/seats/:id/messages', requireJwtAuth, configMiddleware, async (req, res) => {
  const body = req.body ?? {};
  const result = await postLetibotSeatMessage(letibotDeps(), {
    ...roomRequest(req),
    seatId: req.params.id,
    text: typeof body.text === 'string' ? body.text : '',
  });
  return result.ok ? res.status(201).json({ seq: result.seq }) : codedFailure(res, result);
});

/**
 * The whole of one tool call behind a letibot tool row: the fence carries a preview, this route
 * carries the rest with the user's own key server-side. A call id the session does not hold is
 * `no_call`, one no exposed session answers to `no_session`.
 */
router.get('/tool', requireJwtAuth, configMiddleware, async (req, res) => {
  const query = req.query ?? {};
  const result = await fetchLetibotToolCall(letibotDeps(), {
    appConfig: req.config,
    userId: req.user.id,
    endpoint: typeof query.endpoint === 'string' ? query.endpoint.trim() : '',
    model: typeof query.model === 'string' ? query.model : '',
    callId: typeof query.call_id === 'string' ? query.call_id.trim() : '',
  });
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.json(result.tool);
});

let phraseService = null;

/** One service per configuration: its store remembers each shape's phrase, in a file when one is
 *  named, so a reload never asks the model again. */
function letibotPhrases() {
  const config = phraseConfigFromEnv();
  const file = (process.env.LETIBOT_PHRASE_CACHE ?? '').trim();
  const signature = JSON.stringify([config, file]);
  if (phraseService == null || phraseService.signature !== signature) {
    phraseService = {
      signature,
      ask: createPhraseService({
        config,
        store: file ? createFilePhraseStore(file) : createMemoryPhraseStore(),
      }),
    };
  }
  return phraseService.ask;
}

const boundedText = (value, max) =>
  typeof value === 'string' && value.trim() !== '' && value.length <= max ? value.trim() : '';

/**
 * A sentence from the small model for a tool row no phrase template covers, in either chat kind.
 * The browser sends the tool, its argument keys and its target, never an argument's value.
 */
router.post('/phrase', requireJwtAuth, async (req, res) => {
  const body = req.body ?? {};
  const name = boundedText(body.name, 128);
  if (name === '') {
    return res.status(400).json({ error: { code: 'bad_request', message: 'name is required' } });
  }
  const argKeys = (Array.isArray(body.argKeys) ? body.argKeys : [])
    .slice(0, 32)
    .map((key) => boundedText(key, 64))
    .filter((key) => key !== '');
  const result = await letibotPhrases()(req.user.id, {
    name,
    args: Object.fromEntries(argKeys.map((key) => [key, true])),
    target: typeof body.target === 'string' ? body.target.slice(0, 256) : '',
  });
  if (!result.ok) {
    return res.json({ phrase: null, reason: result.reason });
  }
  return res.json({ phrase: result.phrase });
});

/**
 * The session's subagents, for the drawer beside a letibot chat. Owner-only at head-api, like
 * every route under `/sessions/`, and answered here by the same code so the drawer can say why.
 */
router.get('/children', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotChildren(letibotDeps(), sessionRequest(req));
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.json({ children: result.children });
});

/** A tool row's fence mapped to the content part the chat's own tool row draws. */
function transcriptRow(row) {
  if (!row || row.kind !== 'tool' || typeof row.block !== 'string' || row.block === '') {
    return row;
  }
  const mapped = mapLetibotContent(row.block, { backend: 'letibot', fences: 'tools' });
  const part = mapped.parts.find((item) => item && item.type === 'tool_call');
  return part == null ? row : { ...row, part };
}

/** One page of a child's transcript: the newest `limit` rows below `before`, in transcript order. */
router.get('/children/:child/transcript', requireJwtAuth, configMiddleware, async (req, res) => {
  const number = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const result = await fetchLetibotChildTranscript(letibotDeps(), {
    ...sessionRequest(req),
    child: typeof req.params.child === 'string' ? req.params.child : '',
    limit: number(req.query.limit),
    before: number(req.query.before),
  });
  if (!result.ok) {
    return codedFailure(res, result);
  }
  const rows = Array.isArray(result.page.rows)
    ? result.page.rows.map(transcriptRow)
    : result.page.rows;
  return res.json({ ...result.page, rows });
});

/** The session's board, read: every row with its status, its author and the edges it waits on. */
router.get('/todos', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await fetchLetibotTodos(letibotDeps(), sessionRequest(req));
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.json({ todos: result.todos });
});

const todoRequest = (req) => ({
  ...sessionRequest(req),
  content: typeof req.body?.content === 'string' ? req.body.content : '',
  status: typeof req.body?.status === 'string' ? req.body.status.trim() : undefined,
});

/** Add a row to the operator's half of the board. 202: the frame is queued, `GET /todos` reads it back. */
router.post('/todos', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await addLetibotTodo(letibotDeps(), todoRequest(req));
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.status(202).json(result.written);
});

/** Move the state of the one operator row with exactly these words; a model's row is 403 not_yours. */
router.patch('/todos', requireJwtAuth, configMiddleware, async (req, res) => {
  const result = await moveLetibotTodo(letibotDeps(), todoRequest(req));
  if (!result.ok) {
    return codedFailure(res, result);
  }
  return res.status(202).json(result.written);
});

/**
 * Live card events of one user: a notify push for any of their conversations wakes the browser to
 * refetch its open cards. Server-sent, authenticated by the usual JWT.
 */
router.get('/events', requireJwtAuth, (req, res) => {
  const userId = req.user?.id;
  if (!userId) {
    return res.status(401).end();
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let closed = false;
  const write = (event) => {
    if (!closed) {
      res.write(`event: cards\ndata: ${JSON.stringify(event)}\n\n`);
    }
  };
  const onOpened = (event) => {
    if (event.userId === userId) {
      write({
        type: 'card-opened',
        conversationId: event.conversationId,
        title: event.title,
        reqId: event.reqId,
      });
    }
  };
  const onResolved = (event) => {
    if (event.userId === userId) {
      write({ type: 'card-resolved', conversationId: event.conversationId, reqId: event.reqId });
    }
  };
  letibotEvents.on(LETIBOT_CARD_OPENED, onOpened);
  letibotEvents.on(LETIBOT_CARD_RESOLVED, onResolved);
  res.write(': ready\n\n');
  const ping = setInterval(() => !closed && res.write(': ping\n\n'), EVENTS_PING_MS);
  req.on('close', () => {
    closed = true;
    clearInterval(ping);
    letibotEvents.off(LETIBOT_CARD_OPENED, onOpened);
    letibotEvents.off(LETIBOT_CARD_RESOLVED, onResolved);
  });
});

/** Pairings waiting on a spoken `/login chat <code>` at a letibot head. */
const PAIR_DEFAULT_TTL_S = 300;
/** How long a finished pairing is kept before the map drops it, so a late poll reads `expired`. */
const PAIR_STALE_MS = 10 * 60 * 1000;
const HEAD_TIMEOUT_MS = 15_000;
const ACCOUNT_HINT_RE = /[^A-Za-z0-9._@-]/g;

/** pairId -> { userId, endpoint, baseURL, code, deviceSecret, expiresAt, interval } */
const pairings = new Map();

/** Expired entries are dropped on every pairing request; nothing else sweeps the map. */
function prunePairings(now = Date.now()) {
  for (const [pairId, entry] of pairings) {
    if (entry.expiresAt + PAIR_STALE_MS <= now) {
      pairings.delete(pairId);
    }
  }
}

/** head-api accepts short `[A-Za-z0-9._@-]` hints only; pick the account name the user knows. */
function accountHint(user) {
  const raw = [user?.username, user?.name, user?.email].find(present);
  return raw ? String(raw).replace(ACCOUNT_HINT_RE, '').slice(0, 64) : '';
}

/** The head-api base of a pairing endpoint, or why the endpoint cannot pair. */
function pairingTarget(appConfig, endpoint) {
  if (!present(endpoint)) {
    return { error: 'endpoint is required' };
  }
  let endpointConfig;
  try {
    endpointConfig = getCustomEndpointConfig({ endpoint, appConfig });
  } catch {
    endpointConfig = undefined;
  }
  if (!endpointConfig) {
    return { error: `no custom endpoint named ${endpoint} is configured` };
  }
  if (endpointConfig.letibotPairing !== true) {
    return { error: `endpoint ${endpoint} does not set letibotPairing: true` };
  }
  const baseURL = String(extractEnvVariable(endpointConfig.baseURL ?? '') ?? '').replace(
    /\/+$/,
    '',
  );
  if (!/^https?:\/\//i.test(baseURL)) {
    return { error: `endpoint ${endpoint} has no resolved http baseURL to pair with` };
  }
  return { baseURL };
}

/** One JSON POST to head-api; a transport failure reads as a 502 with a message of its own. */
async function headApi(url, body) {
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
    });
  } catch (error) {
    logger.warn('[letibot] head-api pair request failed', error?.message);
    return { status: 502, data: null };
  }
  const data = await response.json().catch(() => null);
  return { status: response.status, data };
}

/** head-api's `{"error":{"message":"..."}}`, or our own wording. */
function headError(data, fallback) {
  const message = data?.error?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : fallback;
}

/** The browser's status for a head-api refusal: 400 and 429 are the client's to act on. */
function relayStatus(status) {
  if (status === 400) {
    return 400;
  }
  if (status === 429) {
    return 429;
  }
  return 502;
}

/** A pairing this authenticated user started and has not spent; `expired` when the code is stale. */
function ownedPairing(req, pairId) {
  prunePairings();
  const entry = present(pairId) ? pairings.get(String(pairId)) : undefined;
  if (!entry || entry.userId !== req.user?.id) {
    return { error: 'unknown pairing' };
  }
  if (Date.now() > entry.expiresAt) {
    pairings.delete(String(pairId));
    return { state: 'expired' };
  }
  return { entry };
}

/** The key value a custom endpoint reads: `getUserKeyValues` JSON-parses every user key. */
function pairingKeyValue(token, baseURL) {
  return JSON.stringify({ apiKey: token, baseURL });
}

router.post('/pair/start', requireJwtAuth, configMiddleware, async (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
  const target = pairingTarget(req.config, endpoint);
  if (target.error) {
    return res.status(400).json({ error: target.error });
  }
  prunePairings();
  const hint = accountHint(req.user);
  const { status, data } = await headApi(`${target.baseURL}/pair/start`, {
    client: 'librechat',
    ...(hint && { account_hint: hint }),
  });
  if (status !== 200 || !present(data?.code) || !present(data?.device_secret)) {
    return res
      .status(relayStatus(status))
      .json({ error: headError(data, 'letibot head-api refused the pairing request') });
  }
  const expiresIn =
    Number.isFinite(data.expires_in) && data.expires_in > 0
      ? Math.floor(data.expires_in)
      : PAIR_DEFAULT_TTL_S;
  const interval =
    Number.isFinite(data.interval) && data.interval > 0 ? Math.floor(data.interval) : 2;
  const expiresAt = Date.now() + expiresIn * 1000;
  const pairId = crypto.randomBytes(16).toString('hex');
  pairings.set(pairId, {
    userId: req.user?.id,
    endpoint,
    baseURL: target.baseURL,
    code: data.code,
    deviceSecret: data.device_secret,
    expiresAt,
    interval,
  });
  return res.json({
    pairId,
    code: data.code,
    expires_in: expiresIn,
    expires_at: new Date(expiresAt).toISOString(),
    interval,
  });
});

router.post('/pair/poll', requireJwtAuth, configMiddleware, async (req, res) => {
  const owned = ownedPairing(req, req.body?.pairId);
  if (owned.error) {
    return res.status(404).json({ error: owned.error });
  }
  if (owned.state) {
    return res.json({ state: owned.state });
  }
  const { entry } = owned;
  const { status, data } = await headApi(`${entry.baseURL}/pair/poll`, {
    device_secret: entry.deviceSecret,
  });
  if (status !== 200) {
    pairings.delete(String(req.body.pairId));
    return res
      .status(relayStatus(status))
      .json({ error: headError(data, 'letibot head-api could not answer the pairing') });
  }
  const state = data?.state;
  if (state === 'pending') {
    const interval =
      Number.isFinite(data.interval) && data.interval > 0
        ? Math.floor(data.interval)
        : entry.interval;
    entry.interval = interval;
    return res.json({ state: 'pending', interval });
  }
  if (state === 'approved') {
    if (!present(data.token)) {
      pairings.delete(String(req.body.pairId));
      return res.status(502).json({ error: 'letibot head-api approved without a token' });
    }
    await updateUserKey({
      userId: req.user.id,
      name: entry.endpoint,
      value: pairingKeyValue(data.token, entry.baseURL),
      expiresAt: '',
      writeFormat: req.config?.credentials?.writeFormat,
    });
    pairings.delete(String(req.body.pairId));
    return res.json({
      state: 'approved',
      label: present(data.label) ? data.label : null,
    });
  }
  pairings.delete(String(req.body.pairId));
  if (state === 'denied') {
    return res.json({
      state: 'denied',
      ...(present(data.reason) && { reason: data.reason }),
    });
  }
  if (state === 'expired') {
    return res.json({ state: 'expired' });
  }
  return res.status(502).json({ error: `letibot head-api answered state ${String(state)}` });
});

router.post('/pair/cancel', requireJwtAuth, configMiddleware, async (req, res) => {
  const owned = ownedPairing(req, req.body?.pairId);
  if (owned.error) {
    return res.status(404).json({ error: owned.error });
  }
  if (owned.state) {
    return res.json({ state: owned.state });
  }
  const { entry } = owned;
  pairings.delete(String(req.body.pairId));
  const { status, data } = await headApi(`${entry.baseURL}/pair/cancel`, {
    device_secret: entry.deviceSecret,
  });
  if (status !== 200) {
    return res
      .status(relayStatus(status))
      .json({ error: headError(data, 'letibot head-api could not cancel the pairing') });
  }
  return res.json({ state: present(data?.state) ? data.state : 'denied' });
});

module.exports = router;
module.exports.parseUsers = parseUsers;
