/**
 * Image selections on the server: region masks and image versions per (user, conversation), and
 * the region replace (the image type's `apply`). A replace sends the current version and the
 * region's mask to the image editor and stores the result as the next version, with every pixel
 * outside the region taken from the parent.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const sharp = require('sharp');
const {
  IMAGE_SELECTION_LIMITS,
  IMAGE_SELECTION_TYPE,
  regionSha,
} = require('librechat-data-provider');
const { compositeThroughMask } = require('./composite');
const { createImageEditor, ImageEditorError } = require('./editor');
const { segment, checkRequest, SegmentRequestError } = require('./segmenter');

const BLOBS = 'selectionblobs';
const VERSIONS = 'imageversions';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SIDE = 4096;

const blobModel = () =>
  mongoose.models.SelectionBlob ??
  mongoose.model(
    'SelectionBlob',
    new mongoose.Schema(
      {
        user: { type: String, required: true },
        conversationId: { type: String, required: true },
        sha: { type: String, required: true },
        kind: { type: String, enum: ['mask', 'image'], required: true },
        w: Number,
        h: Number,
        png: Buffer,
        meta: mongoose.Schema.Types.Mixed,
      },
      { collection: BLOBS, timestamps: true },
    ).index({ user: 1, conversationId: 1, sha: 1 }, { unique: true }),
  );

const versionModel = () =>
  mongoose.models.ImageVersions ??
  mongoose.model(
    'ImageVersions',
    new mongoose.Schema(
      {
        user: { type: String, required: true },
        conversationId: { type: String, required: true },
        key: { type: String, required: true },
        versions: { type: [mongoose.Schema.Types.Mixed], default: [] },
        /** The editor's own id for a stored version, so a picture is uploaded to it once. */
        editorIds: { type: mongoose.Schema.Types.Mixed, default: {} },
        /** The last replace the editor could not make, for the image's Retry. */
        failed: { type: mongoose.Schema.Types.Mixed, default: null },
        /** Model edits offered for the person to accept, reject or edit; never current until accepted. */
        proposals: { type: [mongoose.Schema.Types.Mixed], default: [] },
      },
      { collection: VERSIONS, timestamps: true, minimize: false },
    ).index({ user: 1, conversationId: 1, key: 1 }, { unique: true }),
  );

class ImageSelectionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** A stored PNG as a Buffer, from a lean read (a BSON Binary) or a document (a Buffer). */
function bytesOf(value) {
  if (Buffer.isBuffer(value)) {
    return value;
  }
  if (value?.buffer instanceof Uint8Array) {
    const end = typeof value.position === 'number' ? value.position : value.buffer.length;
    return Buffer.from(value.buffer.subarray(0, end));
  }
  return Buffer.from(value ?? []);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const scope = (userId, conversationId) => ({
  user: String(userId),
  conversationId: String(conversationId),
});

function checkPng(png) {
  if (!Buffer.isBuffer(png) || png.length === 0) {
    throw new ImageSelectionError('png is required');
  }
  if (png.length > IMAGE_SELECTION_LIMITS.pngBytes) {
    throw new ImageSelectionError('png is too large', 413);
  }
  if (png.length < PNG_MAGIC.length || !png.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new ImageSelectionError('png is not a PNG');
  }
  return png;
}

const KEY_RE = /^image:[\w.:-]{1,190}$/;

/** Stores a mask or a picture's first version (`png` is a Buffer). A picture with a key starts that key's versions. */
async function putBlob(userId, conversationId, body = {}) {
  const { kind, key, meta } = body;
  if (kind !== 'mask' && kind !== 'image') {
    throw new ImageSelectionError('kind must be mask or image');
  }
  if (key != null && !KEY_RE.test(key)) {
    throw new ImageSelectionError('bad key');
  }
  const png = checkPng(body.png);
  let info;
  try {
    info = await sharp(png).metadata();
  } catch {
    throw new ImageSelectionError('png could not be read');
  }
  const w = info.width;
  const h = info.height;
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) {
    throw new ImageSelectionError(`png must be at most ${MAX_SIDE} px a side`);
  }
  const sha = sha256(png);
  const where = { ...scope(userId, conversationId), sha };
  await blobModel().updateOne(
    where,
    {
      $setOnInsert: {
        ...where,
        kind,
        w,
        h,
        png,
        meta: kind === 'mask' && meta && typeof meta === 'object' ? meta : undefined,
      },
    },
    { upsert: true },
  );
  if (kind === 'image' && key) {
    /* The first stored picture is version 1; a later one under the same key changes nothing. */
    await versionModel().updateOne(
      { ...scope(userId, conversationId), key },
      {
        $setOnInsert: {
          versions: [{ version: 1, sha, w, h, createdAt: new Date().toISOString() }],
        },
      },
      { upsert: true },
    );
  }
  return { sha, w, h };
}

async function getBlob(userId, conversationId, sha) {
  if (!/^[0-9a-f]{64}$/.test(String(sha))) {
    return null;
  }
  return blobModel()
    .findOne({ ...scope(userId, conversationId), sha })
    .lean();
}

/** Every image of the conversation with versions, keyed by its container id. */
async function getVersions(userId, conversationId) {
  const rows = await versionModel().find(scope(userId, conversationId)).lean();
  const out = {};
  for (const row of rows) {
    if (row.versions?.length) {
      out[row.key] = { versions: row.versions };
      if (row.failed) {
        out[row.key].failed = row.failed;
      }
      if (row.proposals?.length) {
        out[row.key].proposals = row.proposals;
      }
    }
  }
  return out;
}

/**
 * The image type's `apply` for `replace`: repaints one region of the current version. Refuses a
 * stale `base_version`, a ref that is not a stored region, and an image with no stored version.
 * With `propose` the result is stored as a proposal on the current version instead.
 */
async function applyReplace({
  userId,
  conversationId,
  ref,
  base_version: baseVersion,
  instruction,
  editor,
  propose = false,
}) {
  if (ref?.type !== IMAGE_SELECTION_TYPE || typeof ref?.container?.artifact !== 'string') {
    throw new ImageSelectionError('ref is not an image element');
  }
  const key = ref.container.artifact;
  const maskSha = regionSha(String(ref.path ?? ''));
  if (!maskSha) {
    throw new ImageSelectionError('ref is not a region');
  }
  const text = typeof instruction === 'string' ? instruction.trim() : '';
  if (!text || text.length > IMAGE_SELECTION_LIMITS.instruction) {
    throw new ImageSelectionError('instruction is required');
  }
  const row = await versionModel()
    .findOne({ ...scope(userId, conversationId), key })
    .lean();
  const versions = row?.versions ?? [];
  const current = versions[versions.length - 1];
  if (!current) {
    throw new ImageSelectionError('the picture is not stored yet; select the region again', 409);
  }
  if (Number(baseVersion) !== current.version) {
    throw new ImageSelectionError(
      `the picture is at v${current.version}, not v${baseVersion}`,
      409,
    );
  }
  const parent = await getBlob(userId, conversationId, current.sha);
  const mask = await getBlob(userId, conversationId, maskSha);
  if (!parent || !mask || mask.kind !== 'mask') {
    throw new ImageSelectionError('the region mask is not stored; select the region again', 409);
  }
  const parentPng = bytesOf(parent.png);
  const maskPng = bytesOf(mask.png);
  let edited;
  try {
    edited = await editor.replace({
      image: parentPng,
      mask: maskPng,
      instruction: text,
      imageId: row.editorIds?.[current.sha],
    });
  } catch (error) {
    if (error instanceof ImageEditorError) {
      const failed = {
        path: ref.path,
        base_version: current.version,
        instruction: text,
        error: error.message,
        unreachable: !!error.unreachable,
        at: new Date().toISOString(),
      };
      await versionModel().updateOne(
        { ...scope(userId, conversationId), key },
        { $set: { failed } },
      );
    }
    throw error;
  }
  const result = await compositeThroughMask({
    parent: parentPng,
    edited: edited.png,
    mask: maskPng,
  });
  const sha = sha256(result.png);
  const where = { ...scope(userId, conversationId), sha };
  await blobModel().updateOne(
    where,
    {
      $setOnInsert: { ...where, kind: 'image', w: result.width, h: result.height, png: result.png },
    },
    { upsert: true },
  );
  const editorIds = { [`editorIds.${current.sha}`]: edited.parentId };
  if (edited.editorId) {
    editorIds[`editorIds.${sha}`] = edited.editorId;
  }
  if (propose) {
    const proposal = {
      id: `p${(row.proposals?.length ?? 0) + 1}`,
      base_version: current.version,
      sha,
      w: result.width,
      h: result.height,
      mask: maskSha,
      instruction: text,
      state: 'proposed',
      createdAt: new Date().toISOString(),
    };
    await versionModel().updateOne(
      { ...scope(userId, conversationId), key },
      { $push: { proposals: proposal }, $set: { ...editorIds, failed: null } },
    );
    return { key, versions, proposal, changed: [ref.path] };
  }
  const version = {
    version: current.version + 1,
    sha,
    w: result.width,
    h: result.height,
    parent: current.version,
    mask: maskSha,
    instruction: text,
    createdAt: new Date().toISOString(),
  };
  /* Only on the version this edit started from: a concurrent edit that landed first wins. */
  const saved = await versionModel()
    .findOneAndUpdate(
      { ...scope(userId, conversationId), key, versions: { $size: versions.length } },
      { $push: { versions: version }, $set: { ...editorIds, failed: null } },
      { new: true },
    )
    .lean();
  if (!saved) {
    throw new ImageSelectionError('the picture changed while it was being edited', 409);
  }
  return { key, versions: saved.versions, version, changed: [ref.path] };
}

const SUMMARY_MAX = 200;

async function findProposal(userId, conversationId, key, id) {
  if (!KEY_RE.test(String(key ?? ''))) {
    throw new ImageSelectionError('bad key');
  }
  const row = await versionModel()
    .findOne({ ...scope(userId, conversationId), key })
    .lean();
  const proposal = row?.proposals?.find((one) => one.id === id);
  if (!proposal) {
    throw new ImageSelectionError(`no proposal ${id}`, 404);
  }
  if (proposal.state !== 'proposed') {
    throw new ImageSelectionError(`proposal ${id} is already ${proposal.state}`, 409);
  }
  return { row, proposal };
}

/**
 * Accepting a proposal makes it the picture's next version, only on the version it was made on:
 * a picture that moved since asks for the edit again rather than dropping the newer version.
 */
async function acceptProposal({ userId, conversationId, key, id }) {
  const { row, proposal } = await findProposal(userId, conversationId, key, id);
  const versions = row.versions ?? [];
  const current = versions[versions.length - 1];
  if (!current || current.version !== proposal.base_version) {
    throw new ImageSelectionError(
      `the picture is at v${current?.version ?? 0}; proposal ${id} was made on v${proposal.base_version}`,
      409,
    );
  }
  const version = {
    version: current.version + 1,
    sha: proposal.sha,
    w: proposal.w,
    h: proposal.h,
    parent: current.version,
    mask: proposal.mask,
    instruction: proposal.instruction,
    proposal: id,
    createdAt: new Date().toISOString(),
  };
  const saved = await versionModel()
    .findOneAndUpdate(
      {
        ...scope(userId, conversationId),
        key,
        versions: { $size: versions.length },
        proposals: { $elemMatch: { id, state: 'proposed' } },
      },
      {
        $push: { versions: version },
        $set: { 'proposals.$.state': 'accepted', 'proposals.$.version': version.version },
      },
      { new: true },
    )
    .lean();
  if (!saved) {
    throw new ImageSelectionError('the picture changed while the proposal was accepted', 409);
  }
  return { key, versions: saved.versions, version, changed: [] };
}

/** Rejecting keeps the picture where it is; the proposal stays in the history, marked. */
async function rejectProposal({ userId, conversationId, key, id }) {
  await findProposal(userId, conversationId, key, id);
  await versionModel().updateOne(
    { ...scope(userId, conversationId), key, proposals: { $elemMatch: { id, state: 'proposed' } } },
    { $set: { 'proposals.$.state': 'rejected' } },
  );
  return { key, id, state: 'rejected' };
}

/**
 * A person's own edit from the toolbar, stored as the next version of `key`. Only on top of the
 * current version, so an edit made meanwhile (the model's or another tab's) is never overwritten.
 */
async function saveVersion({ userId, conversationId, key, base_version: baseVersion, png, edit }) {
  if (!KEY_RE.test(String(key ?? ''))) {
    throw new ImageSelectionError('bad key');
  }
  checkPng(png);
  let info;
  try {
    info = await sharp(png).metadata();
  } catch {
    throw new ImageSelectionError('png could not be read');
  }
  const w = info.width;
  const h = info.height;
  if (!w || !h || w > MAX_SIDE || h > MAX_SIDE) {
    throw new ImageSelectionError(`png must be at most ${MAX_SIDE} px a side`);
  }
  const row = await versionModel()
    .findOne({ ...scope(userId, conversationId), key })
    .lean();
  const versions = row?.versions ?? [];
  const current = versions[versions.length - 1];
  if (!current) {
    throw new ImageSelectionError('the picture is not stored yet', 409);
  }
  if (Number(baseVersion) !== current.version) {
    throw new ImageSelectionError(
      `the picture is at v${current.version}, not v${baseVersion}`,
      409,
    );
  }
  const sha = sha256(png);
  const where = { ...scope(userId, conversationId), sha };
  await blobModel().updateOne(
    where,
    { $setOnInsert: { ...where, kind: 'image', w, h, png } },
    { upsert: true },
  );
  const version = {
    version: current.version + 1,
    sha,
    w,
    h,
    parent: current.version,
    by: 'person',
    edit: typeof edit === 'string' ? edit.trim().slice(0, SUMMARY_MAX) : '',
    createdAt: new Date().toISOString(),
  };
  const saved = await versionModel()
    .findOneAndUpdate(
      { ...scope(userId, conversationId), key, versions: { $size: versions.length } },
      { $push: { versions: version }, $set: { failed: null } },
      { new: true },
    )
    .lean();
  if (!saved) {
    throw new ImageSelectionError('the picture changed while it was being saved', 409);
  }
  return { key, versions: saved.versions, version, changed: [] };
}

module.exports = {
  acceptProposal,
  rejectProposal,
  saveVersion,
  putBlob,
  getBlob,
  getVersions,
  bytesOf,
  applyReplace,
  createImageEditor,
  ImageEditorError,
  ImageSelectionError,
  segment,
  checkSegmentRequest: checkRequest,
  SegmentRequestError,
  BLOBS,
  VERSIONS,
};
