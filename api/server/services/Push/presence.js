/**
 * Who is looking at what, right now: the browser tells the server which conversation is on
 * screen in a focused tab, and a notification for that conversation stays quiet.
 *
 * In-process, like the Collab live bus: the page reports when it navigates or changes focus, and
 * a report older than the TTL is forgotten so a closed tab cannot silence a chat for long.
 */
const TTL_MS = 120_000;

/** userId -> { conversationId, at } */
const looking = new Map();

/** `conversationId` null, or a tab that is not focused, ends the report. */
function report(userId, { conversationId, focused } = {}) {
  const key = String(userId ?? '');
  if (!key) {
    return;
  }
  if (focused === true && typeof conversationId === 'string' && conversationId.trim() !== '') {
    looking.set(key, { conversationId: conversationId.trim(), at: Date.now() });
    return;
  }
  looking.delete(key);
}

function isLooking(userId, conversationId, now = Date.now()) {
  const entry = looking.get(String(userId ?? ''));
  if (!entry) {
    return false;
  }
  if (now - entry.at > TTL_MS) {
    looking.delete(String(userId));
    return false;
  }
  return entry.conversationId === String(conversationId ?? '');
}

function clear() {
  looking.clear();
}

module.exports = { report, isLooking, clear, TTL_MS };
