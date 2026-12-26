/**
 * The push service this process uses, built from the environment and LibreChat's own Mongo.
 *
 * Settings come from `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (unset means the
 * feature hides itself) and `WEB_PUSH_ALLOWED_ADDRESSES` (`host:port` entries allowed to receive
 * a plain-http push endpoint, for a push service on a private network). The private key never
 * leaves this module and no subscription endpoint or key is ever logged.
 */
const { createPushService, readVapid } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const presence = require('./presence');
const { sendPush } = require('./transport');
const { store } = require('./store');

const list = (value) =>
  String(value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

let cached = null;

function signature() {
  return [
    process.env.VAPID_PUBLIC_KEY ?? '',
    process.env.VAPID_PRIVATE_KEY ?? '',
    process.env.VAPID_SUBJECT ?? '',
    process.env.WEB_PUSH_ALLOWED_ADDRESSES ?? '',
  ].join('\n');
}

function getPush() {
  const current = signature();
  if (cached && cached.signature === current) {
    return cached.service;
  }
  const vapid = readVapid(process.env);
  const allowedAddresses = list(process.env.WEB_PUSH_ALLOWED_ADDRESSES);
  if (!vapid.ok && (process.env.VAPID_PUBLIC_KEY || process.env.VAPID_PRIVATE_KEY)) {
    logger.warn(`[push] web push is off: ${vapid.reason}`);
  }
  const service = createPushService({
    store,
    vapid: vapid.ok ? vapid.config : null,
    allowedAddresses,
    send: (request) => sendPush(request, { allowedAddresses }),
    isLooking: presence.isLooking,
    logger: { warn: (...args) => logger.warn(...args) },
  });
  cached = { signature: current, service };
  return service;
}

module.exports = { getPush, list };
