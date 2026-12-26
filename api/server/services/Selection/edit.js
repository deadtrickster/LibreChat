/**
 * `selection_edit` and Restore. An edit applies to the version the model read; it lands as the
 * next version of the same piece of content, re-anchors the person's selection onto it, and
 * reports what changed outside the selection (`also changed`, which the card offers to undo).
 */
const {
  IMAGE_SELECTION_TYPE,
  contentKey,
  mermaidChanged,
  outsideSelection,
  selectionEditSchema,
  undeclaredOps,
} = require('librechat-data-provider');
const Collab = require('~/server/services/Collab');
const db = require('~/models');
const CadMcp = require('../CadMcp');
const Image = require('./image');
const { loadDoc } = require('./content');
const { readSelection, writeSelection } = require('./store');
const { cadEntities } = require('librechat-data-provider');

/** Where this turn's selection lives; a caller that names none edits this server's own store. */
const storeOf = (turn) =>
  turn.store ?? { kind: 'local', userId: turn.userId, conversationId: turn.conversationId };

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
async function reanchorSelection(turn, key, loaded, version, text, result) {
  const now = await readSelection(storeOf(turn));
  let changed = false;
  const next = [];
  for (const entry of now.entries) {
    if (contentKey(entry.ref) !== key) {
      next.push(entry);
      continue;
    }
    const doc = { ...loaded.doc, version, text, result };
    const moved = loaded.type.reanchorEntry
      ? await loaded.type.reanchorEntry(entry, doc, entry.label)
      : await loaded.type.reanchor(entry.ref, doc, entry.label);
    changed = true;
    if (moved === 'stale') {
      next.push({ ...entry, stale: true });
    } else if (moved && moved.ref && moved.ref.type === entry.ref.type) {
      next.push({ ...entry, ...moved });
    } else {
      next.push({ ...entry, ref: moved });
    }
  }
  if (!changed) {
    return now;
  }
  const saved = await writeSelection(storeOf(turn), next);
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

const IMAGE_OPS = ['replace'];

/**
 * A region replace on a picture: the image editor repaints the region's mask and the result is
 * the picture's next version. The region stays selected on it, marked edited.
 */
async function applyImageEdit(turn, key, entries, baseVersion, edits, propose) {
  const refused = undeclaredOps(IMAGE_SELECTION_TYPE, IMAGE_OPS, edits);
  if (refused) {
    throw new SelectionEditError(refused);
  }
  if (edits.length !== 1) {
    throw new SelectionEditError('a picture takes one replace per call');
  }
  const [edit] = edits;
  const entry = edit.path ? entries.find((one) => one.ref.path === edit.path) : entries[0];
  if (!entry) {
    throw new SelectionEditError(
      `${edit.path} is not selected; selected: ${entries.map((one) => one.ref.path).join(', ')}`,
    );
  }
  if (!edit.text) {
    throw new SelectionEditError('replace on a picture needs text: what to put in the region');
  }
  let result;
  try {
    result = await Image.applyReplace({
      userId: turn.userId,
      conversationId: turn.conversationId,
      ref: entry.ref,
      base_version: baseVersion,
      instruction: edit.text,
      editor: Image.createImageEditor({ user: turn.user ?? { id: turn.userId } }),
      propose,
    });
  } catch (error) {
    if (error instanceof Image.ImageSelectionError || error instanceof Image.ImageEditorError) {
      throw new SelectionEditError(error.message, error.status);
    }
    throw error;
  }
  if (result.proposal) {
    Collab.publish(turn.conversationId, {
      type: 'image_version',
      userId: turn.userId,
      key: result.key,
      version: baseVersion,
    });
    return {
      ok: true,
      target: key,
      type: IMAGE_SELECTION_TYPE,
      picture: result.key,
      from: baseVersion,
      proposal: result.proposal.id,
      state: 'proposed',
      note: `offered to the person as proposal ${result.proposal.id}, shown under this reply; the picture stays at v${baseVersion} until they accept it`,
    };
  }
  const version = result.version.version;
  Collab.publish(turn.conversationId, {
    type: 'image_version',
    userId: turn.userId,
    key: result.key,
    version,
  });
  const now = await readSelection(storeOf(turn));
  const next = now.entries.map((one) =>
    !one.stale && contentKey(one.ref) === key
      ? {
          ...one,
          ref: { ...one.ref, version },
          ...(one.ref.path === entry.ref.path ? { edited: true } : {}),
        }
      : one,
  );
  const saved = await writeSelection(storeOf(turn), next);
  Collab.publish(turn.conversationId, { type: 'selection', userId: turn.userId, rev: saved.rev });
  turn.entries = saved.entries.filter((one) => !one.stale);
  return {
    ok: true,
    target: key,
    type: IMAGE_SELECTION_TYPE,
    picture: result.key,
    from: baseVersion,
    version,
    note: `v${version} is shown to the person under this reply, beside v${baseVersion}`,
    changed: result.changed,
    also_changed: [],
    selection: turn.entries.filter((one) => contentKey(one.ref) === key).map((one) => one.ref.path),
  };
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
  const { target, base_version: baseVersion, edits, propose } = parsed.data;
  const key = resolveTarget(turn, target);
  const entries = turn.entries.filter((entry) => contentKey(entry.ref) === key);
  const ref = entries[0].ref;
  if (ref.type === IMAGE_SELECTION_TYPE) {
    return applyImageEdit(
      turn,
      key,
      entries,
      baseVersion,
      edits,
      propose === true || !!turn.askEdits,
    );
  }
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
    result = await type.apply(doc, edits, selected);
  } catch (error) {
    throw new SelectionEditError(`the edit did not apply: ${error.message}`);
  }
  const also =
    result.also ??
    outsideSelection(result.changed, selected).map((path) => ({ path, label: path }));
  let version;
  if (doc.type === 'cad') {
    /* The version lives in cad-mcp: nothing is stored on a message. */
    version = result.version;
  } else {
    const record = {
      text: result.text,
      by: 'model',
      at: new Date().toISOString(),
      from: doc.version,
      changed: result.changed,
      ...(also.length > 0 ? { also } : {}),
    };
    version = await storeVersion(turn.userId, loaded, record);
  }
  const selection = await reanchorSelection(turn, key, loaded, version, result.text, result);
  /* Later edits in the same turn build on this one. */
  turn.entries = selection.entries.filter((entry) => !entry.stale);
  return {
    ok: true,
    target: key,
    type: ref.type,
    ...('message' in ref.container ? { message: ref.container.message } : {}),
    from: doc.version,
    version,
    changed: result.changed,
    also_changed: also.map((one) => one.label),
    ...(result.opNotMet ? { op_not_met: result.opNotMet } : {}),
    selection: turn.entries
      .filter((entry) => contentKey(entry.ref) === key)
      .map((entry) => entry.ref.path),
  };
}

/**
 * The person's Restore (or Undo of an edit): version `version` copied forward as the newest,
 * so nothing is lost. Returns the new version number.
 */
/** A mermaid or svg fence's target and the content it names, loaded. */
async function loadFence(userId, conversationId, target, verb) {
  const match = /^(mermaid|svg):m:([^:]+):(\d+):(\d+)$/.exec(String(target ?? ''));
  if (!match) {
    throw new SelectionEditError(`${verb} takes a mermaid or svg target`);
  }
  const ref = {
    type: match[1],
    container: { message: match[2], part: Number(match[3]), block: Number(match[4]) },
    version: 1,
    path: 'node/x',
  };
  const loaded = await loadDoc(userId, conversationId, ref);
  if (!loaded) {
    throw new SelectionEditError('the diagram is gone', 404);
  }
  return { ref, loaded };
}

/** A person's write outside a turn: the chat's own store unless the route named the session's. */
const personTurn = (userId, conversationId, store) => ({
  userId,
  conversationId,
  store: store ?? { kind: 'local', userId, conversationId },
});

async function restoreVersion(userId, conversationId, { target, version }, store) {
  const cad = /^cad:c:(.+)$/.exec(String(target ?? ''));
  if (cad) {
    return restoreCad(personTurn(userId, conversationId, store), cad[1], version);
  }
  const { ref, loaded } = await loadFence(userId, conversationId, target, 'restore');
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
    changed: ref.type === 'mermaid' ? mermaidChanged(doc.text, text) : ['*'],
    restoredFrom: version,
  };
  const next = await storeVersion(userId, loaded, record);
  await reanchorSelection(
    personTurn(userId, conversationId, store),
    contentKey(ref),
    loaded,
    next,
    text,
  );
  return { target, version: next, restoredFrom: version };
}

/**
 * The person's own edit of a fence (the svg editor's Save) as the next version, only on top of
 * the version they edited: a model edit that landed meanwhile is never overwritten.
 */
async function saveContentVersion(userId, conversationId, { target, base_version, text }, store) {
  const { ref, loaded } = await loadFence(userId, conversationId, target, 'save');
  const { doc } = loaded;
  if (base_version !== doc.version) {
    throw new SelectionEditError(`${target} is at v${doc.version}, not v${base_version}`, 409);
  }
  if (typeof text !== 'string' || text.trim() === '' || text.length > 200_000) {
    throw new SelectionEditError('text is required');
  }
  if (ref.type === 'svg') {
    /* The same check a model edit gets: the saved source must still be an SVG. */
    try {
      loaded.type.apply(doc, [{ op: 'replace', text }], []);
    } catch (error) {
      throw new SelectionEditError(`the edit did not apply: ${error.message}`);
    }
  }
  const record = {
    text,
    by: 'person',
    at: new Date().toISOString(),
    from: doc.version,
    changed: ['*'],
  };
  const next = await storeVersion(userId, loaded, record);
  await reanchorSelection(
    personTurn(userId, conversationId, store),
    contentKey(ref),
    loaded,
    next,
    text,
  );
  return { target, version: next };
}

/** CAD's Restore: cad_revert copies an older version forward as a new one, paths kept when they exist. */
async function restoreCad(turn, modelId, version) {
  const history = await CadMcp.cadHistory(modelId);
  const current = CadMcp.versionNumber(history?.latest ?? null);
  if (!Number.isInteger(version) || version < 1 || version >= current) {
    throw new SelectionEditError(`no older version ${version} to restore`);
  }
  const reverted = await CadMcp.cadRevert(modelId, version);
  const next = CadMcp.versionNumber(reverted?.version ?? current + 1);
  const topology = JSON.parse(
    Buffer.from(await CadMcp.fetchTopologyBytes(modelId, next)).toString('utf8'),
  );
  const present = new Set(cadEntities(topology).map((entity) => entity.path));
  const key = `cad:c:${modelId}`;
  const now = await readSelection(storeOf(turn));
  const entries = now.entries.map((entry) => {
    if (contentKey(entry.ref) !== key) {
      return entry;
    }
    if (!present.has(entry.ref.path)) {
      return { ...entry, stale: true, fate: { fate: 'stale', note: `gone in v${next}` } };
    }
    return { ...entry, ref: { ...entry.ref, version: next }, stale: false, fate: undefined };
  });
  const saved = await writeSelection(storeOf(turn), entries);
  Collab.publish(turn.conversationId, { type: 'selection', userId: turn.userId, rev: saved.rev });
  return { target: `cad:c:${modelId}`, version: next, restoredFrom: version };
}

module.exports = { applySelectionEdit, restoreVersion, saveContentVersion, SelectionEditError };
