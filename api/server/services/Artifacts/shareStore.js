/**
 * LibreChat's own record of which artifacts were shared to artifactd, so the
 * message-save hook can tell a shared artifact from an unshared one and skip a
 * republish when the content hash has not moved.
 *
 * One document per artifactd id in `artifactd_shares`. Kept in LibreChat's
 * Mongo (not artifactd) because the hook already has this connection and the
 * standalone Mongo has no change streams to lean on.
 */
const mongoose = require('mongoose');

const COLLECTION = 'artifactd_shares';

const shareSchema = new mongoose.Schema(
  {
    artifactdId: { type: String, required: true },
    conversationId: { type: String, required: true },
    identifier: { type: String, default: '' },
    user: { type: String, default: '' },
    title: { type: String, default: '' },
    type: { type: String, default: '' },
    lastContentHash: { type: String, default: null },
    lastVersion: { type: Number, default: null },
  },
  { collection: COLLECTION, timestamps: true },
);

shareSchema.index({ artifactdId: 1 }, { unique: true });
shareSchema.index({ conversationId: 1 });

function getShareModel() {
  return mongoose.models.ArtifactdShare ?? mongoose.model('ArtifactdShare', shareSchema);
}

/** Upsert after a successful share, or after a republish, keyed by artifactd id. */
async function recordShare({
  artifactdId,
  conversationId,
  identifier,
  user,
  title,
  type,
  lastContentHash,
  lastVersion,
  updatedHashOnly = false,
}) {
  const update = {
    $set: {
      conversationId,
      identifier: identifier ?? '',
      user: user ?? '',
      title: title ?? '',
      type: type ?? '',
      lastContentHash: lastContentHash ?? null,
    },
  };
  if (!updatedHashOnly) {
    update.$set.lastVersion = lastVersion ?? null;
  } else if (lastVersion != null) {
    update.$set.lastVersion = lastVersion;
  }
  return getShareModel().findOneAndUpdate({ artifactdId }, update, {
    upsert: true,
    new: true,
  });
}

async function getSharesForConversation(conversationId) {
  return getShareModel().find({ conversationId }).lean();
}

/**
 * Moves the stored hash from `previousHash` to `nextHash` only if it is still
 * `previousHash`, so two saves of the same edit publish once.
 */
async function claimShareContent({ artifactdId, previousHash, nextHash }) {
  const claimed = await getShareModel().findOneAndUpdate(
    { artifactdId, lastContentHash: previousHash ?? null },
    { $set: { lastContentHash: nextHash } },
    { new: true },
  );
  return claimed != null;
}

/** Puts the hash back when the publish failed, so the next save retries it. */
async function revertShareHash({ artifactdId, nextHash, previousHash }) {
  await getShareModel().updateOne(
    { artifactdId, lastContentHash: nextHash },
    { $set: { lastContentHash: previousHash ?? null } },
  );
}

async function updateShareVersion({ artifactdId, version }) {
  if (version == null) {
    return;
  }
  await getShareModel().updateOne({ artifactdId }, { $set: { lastVersion: version } });
}

module.exports = {
  COLLECTION,
  getShareModel,
  recordShare,
  getSharesForConversation,
  claimShareContent,
  revertShareHash,
  updateShareVersion,
};
