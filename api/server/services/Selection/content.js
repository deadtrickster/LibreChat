/**
 * Loading and describing what a selection points at. A turn takes one snapshot of the person's
 * selection when it starts; the hint, `get_selection` and `selection_edit` all read that
 * snapshot, so a change made while the model answers applies to the next message.
 */
const {
  buildSelectionBlock,
  buildSelectionHint,
  containerKey,
  contentKey,
} = require('librechat-data-provider');
const Collab = require('~/server/services/Collab');
const db = require('~/models');
const { getServerType, localOf } = require('./types');

const FIELDS = 'messageId conversationId user text content isTemporary expiredAt metadata';

/** The message a piece of content sits in: the person's own, or a shared conversation's row. */
async function readContentMessage(userId, conversationId, messageId) {
  const own = await db.getMessages({ messageId, conversationId, user: userId }, FIELDS);
  if (own?.[0]) {
    return own[0];
  }
  if (!Collab.enabled()) {
    return null;
  }
  const access = await Collab.resolveAccess(conversationId, userId);
  if (access.role == null) {
    return null;
  }
  const authorIds = [...new Set([...Collab.getAuthorIds(access.ownerConvo), userId])];
  const shared = await db.getMessages(
    Collab.sharedHistoryFilter({ conversationId, messageId }, authorIds),
    FIELDS,
  );
  return shared?.[0] ?? null;
}

/** Loads the doc of one piece of content, or null when it is not there any more. */
async function loadDoc(userId, conversationId, ref) {
  const type = getServerType(ref.type);
  if (!type) {
    return null;
  }
  if ('cad' in ref.container) {
    /* A cad-mcp model lives in cad-mcp, not in a message. */
    const doc = await type.load(null, ref.container, localOf(ref), ref.version);
    return doc ? { doc, message: null, type } : null;
  }
  if (!('message' in ref.container)) {
    return null;
  }
  const message = await readContentMessage(userId, conversationId, ref.container.message);
  if (!message) {
    return null;
  }
  const doc = await type.load(message, ref.container, localOf(ref));
  return doc ? { doc, message, type } : null;
}

/**
 * Each piece of content's live entries, described against the version it is at now. Entries
 * marked stale, and those whose element is gone from the current version, are left out.
 */
async function describeSnapshot(userId, conversationId, entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (entry.stale) {
      continue;
    }
    const key = contentKey(entry.ref);
    let group = groups.get(key);
    if (group === undefined) {
      const loaded = await loadDoc(userId, conversationId, entry.ref);
      if (loaded) {
        const heading = loaded.type.heading(loaded.doc);
        group = { ...heading, version: loaded.doc.version, elements: [], target: key, loaded };
      } else if (getServerType(entry.ref.type)) {
        group = null;
      } else {
        /* A type the server cannot read: the person's own words for it, as selected. */
        group = {
          name: entry.ref.type,
          title: entry.ref.type,
          version: entry.ref.version,
          elements: [],
          target: containerKey(entry.ref.type, entry.ref.container),
          loaded: null,
        };
      }
      groups.set(key, group);
    }
    if (!group) {
      continue;
    }
    if (!group.loaded) {
      group.elements.push({
        ref: entry.ref,
        kind: entry.kind,
        ...(entry.noun ? { noun: entry.noun } : {}),
        label: entry.label,
      });
      continue;
    }
    const described = await group.loaded.type.describe(group.loaded.doc, entry);
    if (described) {
      group.elements.push({
        ref: { ...entry.ref, version: group.version },
        noun: entry.noun,
        ...described,
      });
    }
  }
  return [...groups.values()].filter((group) => group && group.elements.length > 0);
}

/** What the model is handed for a described snapshot. */
function snapshotBlock(groups) {
  return buildSelectionBlock(groups.map(({ loaded: _loaded, ...group }) => group));
}

function snapshotHint(groups) {
  return buildSelectionHint(
    groups.map((group) => ({
      title: group.title,
      kinds: group.elements.map((one) => one.kind),
      nouns: group.elements.map((one) => one.noun),
    })),
  );
}

module.exports = { readContentMessage, loadDoc, describeSnapshot, snapshotBlock, snapshotHint };
