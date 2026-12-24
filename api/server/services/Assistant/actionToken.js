/**
 * A notification's Snooze and Done buttons work from a locked screen, where the service worker
 * has no session. Each push carries a token signed for one reminder occurrence that expires
 * with its grace; it can snooze or finish that occurrence and nothing else.
 */
const crypto = require('crypto');

function secret() {
  const value = process.env.ASSISTANT_ACTION_SECRET || process.env.JWT_SECRET;
  if (!value) {
    throw new Error('ASSISTANT_ACTION_SECRET or JWT_SECRET is required');
  }
  return value;
}

const sign = (body) =>
  crypto.createHmac('sha256', secret()).update(`assistant-action:${body}`).digest('base64url');

function mintActionToken({ reminderId, occurrence, expiresAt }) {
  const body = Buffer.from(
    JSON.stringify({ r: String(reminderId), o: Number(occurrence), e: Number(expiresAt) }),
  ).toString('base64url');
  return `${body}.${sign(body)}`;
}

/** The reminder and occurrence a token names, or null when it is forged or expired. */
function readActionToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 512) {
    return null;
  }
  const [body, mac] = token.split('.');
  if (!body || !mac) {
    return null;
  }
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    return null;
  }
  try {
    const { r, o, e } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof r !== 'string' || !Number.isInteger(o) || !(e > now)) {
      return null;
    }
    return { reminderId: r, occurrence: o, expiresAt: e };
  } catch {
    return null;
  }
}

module.exports = { mintActionToken, readActionToken };
