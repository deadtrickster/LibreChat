/**
 * Where one chat's selection lives. A native agent's is this server's `selections` collection;
 * a letibot chat's is the session's, kept by head-api beside the TUI's. Both hold the same list
 * of entries in the chat's own containers; the letibot side maps them by fence digest. A head-api
 * that keeps no selection leaves the entries here, so both still read and write something.
 */
const { fetchLetibotSelection, putLetibotSelection } = require('@librechat/api');
const { getUserKeyValues } = require('~/models');
const Selection = require('./index');

const deps = () => ({ getUserKeyValues });

/** One chat's store: the session's when it keeps selections, this server's otherwise. */
const storeOf = (userId, conversationId, request) =>
  request ? { kind: 'letibot', request } : { kind: 'local', userId, conversationId };

/** The entries the chat holds now, from wherever it keeps them. */
async function readSelection(store) {
  if (store.kind === 'letibot') {
    const result = await fetchLetibotSelection(deps(), store.request);
    if (result.ok) {
      return result.selection;
    }
    if (!result.unsupported) {
      throw new Selection.SelectionError(result.error, result.status);
    }
  }
  return Selection.getSelection(store.userId, store.conversationId);
}

/** Replaces the chat's entries, keeping another head's hidden ones on a letibot session. */
async function writeSelection(store, entries) {
  const checked = Selection.checkWrite({ entries });
  if (store.kind === 'letibot') {
    const result = await putLetibotSelection(deps(), store.request, checked);
    if (result.ok) {
      return result.selection;
    }
    if (!result.unsupported) {
      throw new Selection.SelectionError(result.error, result.status);
    }
  }
  return Selection.putSelection(store.userId, store.conversationId, { entries: checked });
}

module.exports = { storeOf, readSelection, writeSelection };
