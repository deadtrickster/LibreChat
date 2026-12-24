/**
 * The chat trash: a delete sets `trashedAt` and keeps everything, a restore clears it, and a
 * leader-only purge destroys chats whose retention has passed through the same path as an
 * immediate delete. `TRASH_RETENTION_DAYS=0` turns the trash off and deletes at once.
 */
const mongoose = require('mongoose');
const { logger, runAsSystem, tenantStorage } = require('@librechat/data-schemas');

const DEFAULT_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PURGE_INTERVAL_MS = 60 * 60 * 1000;
const PURGE_BATCH = 200;

/** Files a chat owns outright; agent, assistant, avatar and skill files outlive any one chat. */
const CHAT_OWNED_FILE_CONTEXTS = [
  'message_attachment',
  'image_generation',
  'execute_code',
  'run_artifact',
];

function retentionDays(value = process.env.TRASH_RETENTION_DAYS) {
  if (value == null || String(value).trim() === '') {
    return DEFAULT_RETENTION_DAYS;
  }
  const days = Number(value);
  return Number.isFinite(days) && days >= 0 ? days : DEFAULT_RETENTION_DAYS;
}

const enabled = () => retentionDays() > 0;

function purgeAt(trashedAt) {
  const at = new Date(trashedAt).getTime();
  return Number.isNaN(at) ? null : new Date(at + retentionDays() * DAY_MS);
}

/** The pinned Assistant chat is cleared from its own menu, never deleted or trashed. */
async function assistantChatId(userId) {
  try {
    const profile = await require('~/server/services/Assistant/profile').getProfile(userId);
    return profile?.conversationId ?? null;
  } catch {
    return null;
  }
}

async function isUndeletable(userId, conversationId) {
  const id = await assistantChatId(userId);
  return id != null && id === conversationId;
}

async function undeletableIds(userId) {
  const id = await assistantChatId(userId);
  return id == null ? [] : [id];
}

/**
 * Drops what belongs to these chats alone and that upstream delete leaves behind: the
 * selection row, and files no other chat's message refers to. Files are expired, so the file
 * sweep removes their storage and record together.
 */
async function releaseRemnants(userId, conversationIds) {
  const user = String(userId);
  const ids = conversationIds.map(String);
  /* Without a live connection the driver would queue these writes instead of failing. */
  if (ids.length === 0 || mongoose.connection.readyState !== 1) {
    return { files: 0 };
  }
  try {
    await mongoose.connection
      .collection('selections')
      .deleteMany({ user, conversationId: { $in: ids } });
  } catch (error) {
    logger.warn('[Trash] selection cleanup failed', error);
  }
  const File = mongoose.models.File;
  const Message = mongoose.models.Message;
  if (File == null || Message == null) {
    return { files: 0 };
  }
  const files = await File.find({
    user,
    conversationId: { $in: ids },
    expiredAt: null,
    $or: [{ context: { $in: CHAT_OWNED_FILE_CONTEXTS } }, { context: null }],
  })
    .select('file_id')
    .lean();
  const owned = [];
  for (const { file_id } of files) {
    const elsewhere = await Message.exists({
      'files.file_id': file_id,
      conversationId: { $nin: ids },
    });
    if (elsewhere == null) {
      owned.push(file_id);
    }
  }
  if (owned.length > 0) {
    await File.updateMany(
      { user, file_id: { $in: owned }, expiredAt: null },
      { $set: { expiredAt: new Date() } },
    );
  }
  return { files: owned.length };
}

/**
 * Destroys every chat whose retention has passed, each in its owner's tenant. `destroy` is the
 * route's delete path; `loadConfig` supplies the agents checkpointer it needs.
 */
async function purgeExpired({ destroy, loadConfig, db, now = new Date() }) {
  if (!enabled()) {
    return { purged: 0, failed: 0 };
  }
  const cutoff = new Date(now.getTime() - retentionDays() * DAY_MS);
  const rows = await runAsSystem(() => db.getExpiredTrash(cutoff, PURGE_BATCH));
  let purged = 0;
  let failed = 0;
  for (const row of rows) {
    const tenantId = row.tenantId || undefined;
    const userId = String(row.user);
    try {
      await tenantStorage.run({ tenantId, userId }, async () => {
        const config = loadConfig ? await loadConfig({ tenantId }) : undefined;
        await destroy({
          userId,
          tenantId,
          checkpointer: config?.endpoints?.agents?.checkpointer,
          conversationId: row.conversationId,
        });
      });
      purged += 1;
    } catch (error) {
      failed += 1;
      logger.error(`[Trash] purge of ${row.conversationId} failed`, error);
    }
  }
  if (purged > 0 || failed > 0) {
    logger.info(`[Trash] purged ${purged} expired chat(s), ${failed} failed`);
  }
  return { purged, failed };
}

function purgeInterval(value = process.env.TRASH_PURGE_INTERVAL_MS) {
  const ms = Number(value);
  return value != null && String(value).trim() !== '' && Number.isFinite(ms) && ms > 0
    ? ms
    : DEFAULT_PURGE_INTERVAL_MS;
}

/** Runs the purge now and then on an interval, on the leader only, one pass at a time. */
function startTrashPurge({ destroy, loadConfig, db, isLeader }) {
  let running = false;
  const run = async () => {
    if (running || !enabled()) {
      return;
    }
    running = true;
    try {
      if (isLeader && !(await isLeader())) {
        return;
      }
      await purgeExpired({ destroy, loadConfig, db });
    } catch (error) {
      logger.error('[Trash] purge pass failed', error);
    } finally {
      running = false;
    }
  };
  run();
  const timer = setInterval(run, purgeInterval());
  timer.unref?.();
  return timer;
}

module.exports = {
  DEFAULT_RETENTION_DAYS,
  CHAT_OWNED_FILE_CONTEXTS,
  retentionDays,
  enabled,
  purgeAt,
  isUndeletable,
  undeletableIds,
  releaseRemnants,
  purgeExpired,
  purgeInterval,
  startTrashPurge,
};
