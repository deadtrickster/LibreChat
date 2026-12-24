/**
 * Three records, each in its own Mongo collection with a 90-day expiry:
 * - `assistant_routes`: one row per routed request, timings and the decision, never the words;
 * - `assistant_audit`: one row per tool call from any tier;
 * - `assistant_kid_log`: every search and fetch a kid's assistant made, for the guardians.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');

const KEEP_SECONDS = 90 * 24 * 3600;
const Mixed = mongoose.Schema.Types.Mixed;

function defineModel(name, collection, fields, indexes = []) {
  if (mongoose.models[name]) {
    return mongoose.models[name];
  }
  const schema = new mongoose.Schema(
    { ...fields, ts: { type: Date, default: Date.now } },
    { collection, versionKey: false },
  );
  schema.index({ ts: 1 }, { expireAfterSeconds: KEEP_SECONDS });
  for (const index of indexes) {
    schema.index(index);
  }
  return mongoose.model(name, schema);
}

const routeModel = () =>
  defineModel('AssistantRoute', 'assistant_routes', {
    userKey: String,
    via: String,
    rule: String,
    tier: Number,
    decidedBy: String,
    kid: Boolean,
    msStt: Number,
    msRoute: Number,
    msAnswer: Number,
    msTotal: Number,
    tools: [String],
  });

const auditModel = () =>
  defineModel(
    'AssistantAudit',
    'assistant_audit',
    { user: String, tier: Number, tool: String, result: String, cardId: String },
    [{ user: 1, ts: -1 }],
  );

const kidLogModel = () =>
  defineModel(
    'AssistantKidLog',
    'assistant_kid_log',
    {
      kid: String,
      tool: String,
      query: String,
      url: String,
      level: String,
      result: String,
      reason: String,
      detail: Mixed,
    },
    [{ kid: 1, ts: -1 }],
  );

/** A per-deployment salted hash: rows can be grouped by person without naming one. */
function userKey(userId) {
  const salt = process.env.ASSISTANT_LOG_SALT || process.env.JWT_SECRET || 'assistant';
  return crypto.createHmac('sha256', salt).update(String(userId)).digest('hex').slice(0, 16);
}

function quietly(promise, what) {
  return Promise.resolve(promise).catch((error) => {
    logger.warn(`[assistant] ${what} not written`, error?.message);
    return null;
  });
}

function logRoute(userId, row) {
  return quietly(routeModel().create({ userKey: userKey(userId), ...row }), 'route row');
}

function audit(userId, row) {
  return quietly(auditModel().create({ user: String(userId), ...row }), 'audit row');
}

function logKid(kidId, row) {
  return quietly(kidLogModel().create({ kid: String(kidId), ...row }), 'kid log row');
}

async function kidLog(kidId, { limit = 100 } = {}) {
  const rows = await kidLogModel()
    .find({ kid: String(kidId) })
    .sort({ ts: -1 })
    .limit(Math.min(500, limit))
    .lean();
  return rows.map(({ _id, ...row }) => ({ id: String(_id), ...row }));
}

/** Requests a person made today, for a kid's daily budget. */
async function routesSince(userId, since) {
  return routeModel().countDocuments({ userKey: userKey(userId), ts: { $gte: since } });
}

module.exports = {
  routeModel,
  auditModel,
  kidLogModel,
  userKey,
  logRoute,
  audit,
  logKid,
  kidLog,
  routesSince,
};
