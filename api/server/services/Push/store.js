/**
 * Mongo records for web push: one document per device subscription in `push_subscriptions`, and
 * one preferences document per user in `push_prefs` (absent means every kind is on).
 *
 * Kept in LibreChat's own Mongo, beside the rest of a user's settings; the endpoint and its keys
 * are a device's push credentials and are never logged or returned by a route.
 */
const mongoose = require('mongoose');

const SUBSCRIPTIONS = 'push_subscriptions';
const PREFS = 'push_prefs';

const subscriptionSchema = new mongoose.Schema(
  {
    user: { type: String, required: true },
    endpoint: { type: String, required: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    ua: { type: String, default: '' },
    created: { type: Date, default: Date.now },
    last_ok: { type: Date, default: null },
  },
  { collection: SUBSCRIPTIONS, timestamps: false },
);
subscriptionSchema.index({ user: 1, endpoint: 1 }, { unique: true });

const prefsSchema = new mongoose.Schema(
  {
    user: { type: String, required: true, unique: true },
    cards: { type: Boolean, default: true },
    mentions: { type: Boolean, default: true },
    sharedChat: { type: Boolean, default: true },
    reminders: { type: Boolean, default: true },
  },
  { collection: PREFS, timestamps: true },
);

const subscriptionModel = () =>
  mongoose.models.PushSubscription ?? mongoose.model('PushSubscription', subscriptionSchema);

const prefsModel = () => mongoose.models.PushPrefs ?? mongoose.model('PushPrefs', prefsSchema);

async function listSubscriptions(userId) {
  const rows = await subscriptionModel()
    .find({ user: String(userId) })
    .lean();
  return rows.map((row) => ({
    user: row.user,
    endpoint: row.endpoint,
    keys: { p256dh: row.keys?.p256dh, auth: row.keys?.auth },
    ua: row.ua,
    created: row.created,
    last_ok: row.last_ok ?? null,
  }));
}

async function upsertSubscription(row) {
  await subscriptionModel().updateOne(
    { user: String(row.user), endpoint: row.endpoint },
    {
      $set: { keys: row.keys, ua: row.ua ?? '', last_ok: null },
      $setOnInsert: { created: row.created ?? new Date() },
    },
    { upsert: true },
  );
}

async function removeSubscription(userId, endpoint) {
  await subscriptionModel().deleteOne({ user: String(userId), endpoint: String(endpoint ?? '') });
}

async function markOk(userId, endpoint, at) {
  await subscriptionModel().updateOne(
    { user: String(userId), endpoint },
    { $set: { last_ok: at } },
  );
}

async function getPrefs(userId) {
  const row = await prefsModel()
    .findOne({ user: String(userId) }, '-_id cards mentions sharedChat reminders')
    .lean();
  if (!row) {
    return null;
  }
  return {
    cards: row.cards !== false,
    mentions: row.mentions !== false,
    sharedChat: row.sharedChat !== false,
    reminders: row.reminders !== false,
  };
}

async function setPrefs(userId, prefs) {
  await prefsModel().updateOne(
    { user: String(userId) },
    {
      $set: {
        cards: prefs.cards,
        mentions: prefs.mentions,
        sharedChat: prefs.sharedChat,
        reminders: prefs.reminders !== false,
      },
    },
    { upsert: true },
  );
}

const store = {
  listSubscriptions,
  upsertSubscription,
  removeSubscription,
  markOk,
  getPrefs,
  setPrefs,
};

module.exports = {
  SUBSCRIPTIONS,
  PREFS,
  store,
  subscriptionModel,
  prefsModel,
  listSubscriptions,
  upsertSubscription,
  removeSubscription,
  markOk,
  getPrefs,
  setPrefs,
};
