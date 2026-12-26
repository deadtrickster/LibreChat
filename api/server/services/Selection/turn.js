/**
 * The selection a turn starts with. Runs on the agents chat route: it takes the snapshot the
 * selection tools read, and when the person holds a selection they did not attach, it adds the
 * one-line hint to their message (so the hint is part of what they sent, and of the record).
 *
 * A native agent's selection is this server's store. A letibot chat's is the session's, kept by
 * head-api beside the TUI's, so the turn reads it there with its containers mapped by fence
 * digest. A head-api that keeps none leaves it here, sent as words only: no hint to fetch it.
 */
const { logger } = require('@librechat/data-schemas');
const { isLetibotChat, fetchLetibotSelection } = require('@librechat/api');
const { splitSelectionBlocks, appendSelectionHint } = require('librechat-data-provider');
const { getSelection } = require('./index');
const { describeSnapshot, snapshotHint } = require('./content');
const { selectionMessages } = require('./letibot');
const { getUserKeyValues } = require('~/models');

/**
 * Which chats carry a selection and from where. A native agent runs the hint and the tools in
 * this server; a letibot session keeps its selection in head-api, beside the TUI's.
 */
function selectionCarrier(req) {
  const endpoint = String(req.body?.endpoint ?? req.params?.endpoint ?? '');
  if (
    /letibot/i.test(endpoint) ||
    req.body?.letibot != null ||
    isLetibotChat(req.config, endpoint)
  ) {
    return 'letibot';
  }
  return 'native';
}

/** The session's own selection as head-api holds it, or why it kept none. */
async function sessionSelection(req, userId, conversationId, endpoint, model) {
  const messages = await selectionMessages(userId, conversationId);
  const request = { appConfig: req.config, userId, endpoint, model, messages };
  const result = await fetchLetibotSelection({ getUserKeyValues }, request);
  if (result.ok) {
    return { request, selection: result.selection };
  }
  if (!result.unsupported) {
    logger.warn('[selection] the session selection could not be read', { status: result.status });
  }
  return { request: null, selection: null };
}

const routed = (id) => typeof id === 'string' && id !== '' && id !== 'new';

/** Builds `req.selectionTurn`; never fails a turn. */
async function prepareSelectionTurn(req) {
  const conversationId = req.body?.conversationId;
  const userId = req.user?.id;
  if (!userId || !routed(conversationId)) {
    return null;
  }
  const id = String(userId);
  const carrier = selectionCarrier(req);
  let selection = null;
  let session = null;
  if (carrier === 'letibot') {
    const endpoint = String(req.body?.endpoint ?? req.params?.endpoint ?? '');
    const model = String(
      req.body?.model ??
        req.body?.endpointOption?.model_parameters?.model ??
        req.resolvedConversation?.model ??
        '',
    );
    session = await sessionSelection(req, id, conversationId, endpoint, model);
    selection = session.selection;
  }
  /* A letibot chat whose head-api keeps none falls back to this server's store, sent as text. */
  const textOnly = carrier === 'letibot' && selection == null;
  if (selection == null) {
    selection = await getSelection(id, conversationId);
  }
  if (!selection.rev) {
    return null;
  }
  const live = selection.entries.filter((entry) => !entry.stale);
  const groups = live.length > 0 ? await describeSnapshot(id, conversationId, live) : [];
  const turn = {
    userId: id,
    /* The image editor is called as this person: an MCP call needs the user. */
    user: req.user,
    conversationId,
    rev: selection.rev,
    askEdits: selection.askEdits,
    entries: live,
    groups,
    store: session?.request
      ? { kind: 'letibot', request: session.request }
      : { kind: 'local', userId: id, conversationId },
    ...(textOnly ? { textOnly: true } : {}),
  };
  req.selectionTurn = turn;

  const { text } = req.body;
  const fresh =
    typeof text === 'string' &&
    !req.body.isRegenerate &&
    !req.body.isContinued &&
    req.body.editedContent == null;
  /* A session that cannot read the selection itself is handed no hint pointing at it. */
  if (fresh && !textOnly && groups.length > 0 && splitSelectionBlocks(text).blocks.length === 0) {
    req.body.text = appendSelectionHint(text, snapshotHint(groups));
    turn.hinted = true;
  }
  return turn;
}

async function selectionTurn(req, _res, next) {
  try {
    await prepareSelectionTurn(req);
  } catch (error) {
    logger.warn('[selection] could not prepare the turn', error);
  }
  next();
}

module.exports = { selectionTurn, prepareSelectionTurn, selectionCarrier };
