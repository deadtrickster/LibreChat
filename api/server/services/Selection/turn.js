/**
 * The selection a turn starts with. Runs on the agents chat route: it takes the snapshot the
 * selection tools read, and when the person holds a selection they did not attach, it adds the
 * one-line hint to their message (so the hint is part of what they sent, and of the record).
 */
const { logger } = require('@librechat/data-schemas');
const { splitSelectionBlocks, appendSelectionHint } = require('librechat-data-provider');
const { getSelection } = require('./index');
const { describeSnapshot, snapshotHint } = require('./content');

/**
 * Which chats get the hint and the tools. Native agents run them in this server; a letibot
 * session carries the selection itself (later), so it gets neither from here.
 */
function selectionCarrier(req) {
  const endpoint = String(req.body?.endpoint ?? req.params?.endpoint ?? '');
  if (/letibot/i.test(endpoint) || req.body?.letibot != null) {
    return 'none';
  }
  return 'native';
}

const routed = (id) => typeof id === 'string' && id !== '' && id !== 'new';

/** Builds `req.selectionTurn`; never fails a turn. */
async function prepareSelectionTurn(req) {
  const conversationId = req.body?.conversationId;
  const userId = req.user?.id;
  if (!userId || !routed(conversationId) || selectionCarrier(req) !== 'native') {
    return null;
  }
  const selection = await getSelection(String(userId), conversationId);
  if (!selection.rev) {
    return null;
  }
  const live = selection.entries.filter((entry) => !entry.stale);
  const groups =
    live.length > 0 ? await describeSnapshot(String(userId), conversationId, live) : [];
  const turn = {
    userId: String(userId),
    /* The image editor is called as this person: an MCP call needs the user. */
    user: req.user,
    conversationId,
    rev: selection.rev,
    askEdits: selection.askEdits,
    entries: live,
    groups,
  };
  req.selectionTurn = turn;

  const { text } = req.body;
  const fresh =
    typeof text === 'string' &&
    !req.body.isRegenerate &&
    !req.body.isContinued &&
    req.body.editedContent == null;
  if (fresh && groups.length > 0 && splitSelectionBlocks(text).blocks.length === 0) {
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
