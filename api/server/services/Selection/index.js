/**
 * The selection store: one list of element addresses per (user, conversation) in
 * `selections`, with a `rev` that grows on every write. It knows no content type. The chat
 * client writes it, and a model-side reader takes `getSelection` as the snapshot at send.
 */
const mongoose = require('mongoose');
const { selectionWriteSchema, SELECTION_LIMITS } = require('librechat-data-provider');

const COLLECTION = 'selections';

const selectionSchema = new mongoose.Schema(
  {
    user: { type: String, required: true },
    conversationId: { type: String, required: true },
    rev: { type: Number, default: 0 },
    entries: { type: [mongoose.Schema.Types.Mixed], default: [] },
    /** Model edits of pictures arrive as proposals instead of new versions. */
    askEdits: { type: Boolean, default: false },
  },
  { collection: COLLECTION, timestamps: true, minimize: false },
);
selectionSchema.index({ user: 1, conversationId: 1 }, { unique: true });

const model = () => mongoose.models.Selection ?? mongoose.model('Selection', selectionSchema);

class SelectionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const shape = (row) => ({
  v: 1,
  rev: row?.rev ?? 0,
  entries: row?.entries ?? [],
  ...(row?.askEdits === true ? { askEdits: true } : {}),
});

/** The person's selection in one conversation; an empty one at rev 0 when there is none. */
async function getSelection(userId, conversationId) {
  const row = await model()
    .findOne({ user: String(userId), conversationId: String(conversationId) })
    .lean();
  return shape(row);
}

/** The entries of a write, or a SelectionError for a malformed or oversized list. */
function checkWrite(body) {
  const parsed = selectionWriteSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new SelectionError(`bad selection: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  const { entries } = parsed.data;
  if (Buffer.byteLength(JSON.stringify(entries)) > SELECTION_LIMITS.bytes) {
    throw new SelectionError('selection is too large', 413);
  }
  return entries;
}

/** Replaces the selection with `entries` and bumps the rev. Refuses a malformed or oversized list. */
async function putSelection(userId, conversationId, body) {
  const entries = checkWrite(body);
  const row = await model()
    .findOneAndUpdate(
      { user: String(userId), conversationId: String(conversationId) },
      { $set: { entries }, $inc: { rev: 1 } },
      { upsert: true, new: true },
    )
    .lean();
  return shape(row);
}

/** Clears the selection. The row stays so the rev keeps growing. */
async function clearSelection(userId, conversationId) {
  return putSelection(userId, conversationId, { entries: [] });
}

/** The chat's selection settings: `askEdits` only. The rev does not move; entries are untouched. */
async function putSettings(userId, conversationId, body) {
  if (typeof body?.askEdits !== 'boolean') {
    throw new SelectionError('askEdits must be true or false');
  }
  const row = await model()
    .findOneAndUpdate(
      { user: String(userId), conversationId: String(conversationId) },
      { $set: { askEdits: body.askEdits } },
      { upsert: true, new: true },
    )
    .lean();
  return shape(row);
}

module.exports = {
  putSettings,
  getSelection,
  putSelection,
  checkWrite,
  clearSelection,
  SelectionError,
  COLLECTION,
};
