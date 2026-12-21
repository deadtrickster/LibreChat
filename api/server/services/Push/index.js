/**
 * Web push notifications: a card opened in a letibot session, a mention, or a message in a shared
 * conversation, delivered to the devices a user subscribed. See `hooks.js` for what a saved
 * message earns and `presence.js` for how "looking at that chat" silences it.
 */
const { getPush } = require('./service');
const { installPushHooks, notifySavedMessage } = require('./hooks');
const presence = require('./presence');
const store = require('./store');

/** What the browser needs to subscribe: the public key only, and nothing when push is off.
 *  Also what `/api/config` hands the client so it can show or hide its notification settings. */
function clientConfig() {
  return getPush().clientConfig();
}

function isEnabled() {
  return getPush().isEnabled();
}

function notifyUser(userId, input) {
  return getPush().notifyUser(userId, input);
}

module.exports = {
  getPush,
  isEnabled,
  clientConfig,
  notifyUser,
  notifySavedMessage,
  installPushHooks,
  presence,
  store,
};
