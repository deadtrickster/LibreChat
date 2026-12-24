/**
 * `selection_edit` and Restore. An edit applies to the version the model read; it lands as the
 * next version of the same piece of content, re-anchors the person's selection onto it, and
 * reports what changed outside the selection (`also changed`, which the card offers to undo).
 */
const {
  contentKey,
  mermaidChanged,
  outsideSelection,
  selectionEditSchema,
  undeclaredOps,
} = require('librechat-data-provider');
const Collab = require('~/server/services/Collab');
const db = require('~/models');
const { loadDoc } = require('./content');
const { readSelection, writeSelection } = require('./store');

class SelectionEditError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const MAX_VERSIONS = 50;

async function saveMetadata(userId, message, metadata, context) {
  await db.saveMessage(
    { userId, isTemporary: message.isTemporary, expiredAt: message.expiredAt },
    {
      messageId: message.messageId,
      conversationId: message.conversationId,
      metadata,
      /* The versions belong to the message: keeping its author keeps the message theirs. */
      user: message.user,
    },
    { context },
  );
}

/** Stores `text` as the next version of the loaded content. */
async function storeVersion(userId, loaded, record) {
  const { doc, message } = loaded;
  if (doc.type === 'proposal') {
    await saveMetadata(userId, message, doc.withText(record.text), 'selection_edit proposal');
    return doc.latest + 1;
  }
  if (doc.versions.length + 1 >= MAX_VERSIONS) {
    throw new SelectionEditError(`${doc.type} has ${MAX_VERSIONS} versions; no more are kept`, 409);
  }
  await saveMetadata(
    userId,
    message,
    doc.withVersions([...doc.versions, record]),
    `selection_edit ${doc.type}`,
  );
  return doc.version + 1;
}

/** Moves the person's entries for this content onto the new version; gone ones turn stale. */
async function reanchorSelection(turn, key, loaded, version, text) {
  const now = await readSelection(turn.store);
  let changed = false;
  const next = now.entries.map((entry) => {
    if (entry.stale || contentKey(entry.ref) !== key) {
      return entry;
    }
    const moved = loaded.type.reanchor(entry.ref, { ...loaded.doc, version, text }, entry.label);
    changed = true;
    return moved === 'stale' ? { ...entry, stale: true } : { ...entry, ref: moved };
  });
  if (!changed) {
    return now;
  }
  const saved = await writeSelection(turn.store, next);
  Collab.publish(turn.conversationId, {
    type: 'selection',
    userId: turn.userId,
    rev: saved.rev,
  });
  return saved;
}

/** The content an edit names: its `target`, else the one piece of content the snapshot holds. */
function resolveTarget(turn, target) {
  const keys = [...new Set(turn.entries.map((entry) => contentKey(entry.ref)))];
  if (target) {
    const key = keys.find((one) => one === target || one.startsWith(`${target}/`));
    if (!key) {
      throw new SelectionEditError(
        `nothing is selected in ${target}; selected: ${keys.join(', ') || 'nothing'}`,
      );
    }
    return key;
  }
  if (keys.length === 1) {
    return keys[0];
  }
  throw new SelectionEditError(
    keys.length === 0
      ? 'nothing is selected; ask the person which part they mean'
      : `the selection spans ${keys.length} pieces of content; pass target, one of: ${keys.join(', ')}`,
  );
}

/**
 * Applies the model's edits to the selected content. `turn` is the snapshot the turn started
 * with. Returns what the tool reports back.
 */
async function applySelectionEdit(turn, input) {
  const parsed = selectionEditSchema.safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new SelectionEditError(
      `bad edit: ${issue?.path?.join('.') ?? ''} ${issue?.message ?? ''}`,
    );
  }
  const { target, base_version: baseVersion, edits } = parsed.data;
  const key = resolveTarget(turn, target);
  const entries = turn.entries.filter((entry) => contentKey(entry.ref) === key);
  const ref = entries[0].ref;
  const loaded = await loadDoc(turn.userId, turn.conversationId, ref);
  if (!loaded) {
    throw new SelectionEditError(`${key} is gone, or ${ref.type} cannot be edited here`, 404);
  }
  const { doc, type } = loaded;
  const refused = undeclaredOps(ref.type, type.ops, edits);
  if (refused) {
    throw new SelectionEditError(refused);
  }
  if (baseVersion !== doc.version) {
    throw new SelectionEditError(
      `base_version ${baseVersion} is not current: ${key} is at v${doc.version}; call get_selection again`,
      409,
    );
  }
  const selected = entries.map((entry) => entry.ref.path);
  let result;
  try {
    result = type.apply(doc, edits, selected);
  } catch (error) {
    throw new SelectionEditError(`the edit did not apply: ${error.message}`);
  }
  const also =
    result.also ??
    outsideSelection(result.changed, selected).map((path) => ({ path, label: path }));
  const record = {
    text: result.text,
    by: 'model',
    at: new Date().toISOString(),
    from: doc.version,
    changed: result.changed,
    ...(also.length > 0 ? { also } : {}),
  };
  const version = await storeVersion(turn.userId, loaded, record);
  const selection = await reanchorSelection(turn, key, loaded, version, result.text);
  /* Later edits in the same turn build on this one. */
  turn.entries = selection.entries.filter((entry) => !entry.stale);
  return {
    ok: true,
    target: key,
    message: ref.container.message,
    from: doc.version,
    version,
    changed: result.changed,
    also_changed: also.map((one) => one.label),
    selection: turn.entries
      .filter((entry) => contentKey(entry.ref) === key)
      .map((entry) => entry.ref.path),
  };
}

/**
 * The person's Restore (or Undo of an edit): version `version` copied forward as the newest,
 * so nothing is lost. Returns the new version number.
 */
async function restoreVersion(userId, conversationId, { target, version }, store) {
  const match = /^mermaid:m:([^:]+):(\d+):(\d+)$/.exec(String(target ?? ''));
  if (!match) {
    throw new SelectionEditError('restore takes a mermaid target');
  }
  const ref = {
    type: 'mermaid',
    container: { message: match[1], part: Number(match[2]), block: Number(match[3]) },
    version: 1,
    path: 'node/x',
  };
  const loaded = await loadDoc(userId, conversationId, ref);
  if (!loaded) {
    throw new SelectionEditError('the diagram is gone', 404);
  }
  const { doc } = loaded;
  if (!Number.isInteger(version) || version < 1 || version >= doc.version) {
    throw new SelectionEditError(`no older version ${version} to restore`);
  }
  const text = version === 1 ? doc.v1 : doc.versions[version - 2].text;
  const record = {
    text,
    by: 'person',
    at: new Date().toISOString(),
    from: doc.version,
    changed: mermaidChanged(doc.text, text),
    restoredFrom: version,
  };
  const next = await storeVersion(userId, loaded, record);
  await reanchorSelection(
    { userId, conversationId, store: store ?? { kind: 'local', userId, conversationId } },
    contentKey(ref),
    loaded,
    next,
    text,
  );
  return { target, version: next, restoredFrom: version };
}

module.exports = { applySelectionEdit, restoreVersion, SelectionEditError };
