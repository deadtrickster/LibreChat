const crypto = require('crypto');

/**
 * The device authorization grant's state (RFC 8628 shape): a device asks for a code pair, a
 * signed-in person approves or denies the short user code, and the device's poll with the long
 * device code is answered once. Entries live in this process only; a restart drops pending codes.
 */

/** Consonants without look-alikes (no vowels, so no words; no I/O/0/1). */
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;
const DEFAULT_TTL_SECONDS = 600;
const MIN_TTL_SECONDS = 10;
const DEFAULT_INTERVAL_SECONDS = 5;
const SLOW_DOWN_STEP_SECONDS = 5;
const MAX_PENDING = 500;
/** A finished entry is kept this long so a late poll reads its real outcome, not invalid_grant. */
const FINISHED_KEEP_MS = 60_000;

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();
const key = (value) => digest(value).toString('hex');

/** Upper case, alphabet letters only: "bcdf-ghjk", "BCDF GHJK" and "BCDFGHJK" are one code. */
function normalizeUserCode(raw) {
  const letters = String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  if (letters.length !== USER_CODE_LENGTH) {
    return null;
  }
  for (const c of letters) {
    if (!USER_CODE_ALPHABET.includes(c)) {
      return null;
    }
  }
  return letters;
}

const formatUserCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

function randomUserCode(randomBytes) {
  const max = 256 - (256 % USER_CODE_ALPHABET.length);
  let out = '';
  while (out.length < USER_CODE_LENGTH) {
    for (const b of randomBytes(16)) {
      if (b < max && out.length < USER_CODE_LENGTH) {
        out += USER_CODE_ALPHABET[b % USER_CODE_ALPHABET.length];
      }
    }
  }
  return out;
}

/** Equal-length digests compared without an early exit. */
function sameDigest(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createGrantStore({
  now = () => Date.now(),
  randomBytes = crypto.randomBytes,
  ttlSeconds = DEFAULT_TTL_SECONDS,
  intervalSeconds = DEFAULT_INTERVAL_SECONDS,
  maxPending = MAX_PENDING,
} = {}) {
  /** sha256(device_code) hex -> entry; the codes themselves are never stored. */
  const byDevice = new Map();
  /** sha256(user_code) hex -> device key */
  const byUser = new Map();

  function sweep() {
    const t = now();
    for (const [k, e] of byDevice) {
      const finishedLongAgo = e.finishedAt != null && t - e.finishedAt > FINISHED_KEEP_MS;
      if (t > e.expiresAt + FINISHED_KEEP_MS || finishedLongAgo) {
        byDevice.delete(k);
        byUser.delete(e.userKey);
      }
    }
  }

  function pendingCount() {
    let n = 0;
    for (const e of byDevice.values()) {
      if (e.status === 'pending' && now() <= e.expiresAt) {
        n += 1;
      }
    }
    return n;
  }

  /**
   * A new code pair. `expiresIn` may only shorten the lifetime. Returns null when too many codes
   * are pending, so an unauthenticated caller cannot grow the map without bound.
   */
  function create({ name, userAgent, ip, expiresIn } = {}) {
    sweep();
    if (pendingCount() >= maxPending) {
      return null;
    }
    let ttl = ttlSeconds;
    const asked = Number(expiresIn);
    if (Number.isFinite(asked) && asked > 0) {
      ttl = Math.max(MIN_TTL_SECONDS, Math.min(ttlSeconds, Math.floor(asked)));
    }
    let userCode;
    do {
      userCode = randomUserCode(randomBytes);
    } while (byUser.has(key(userCode)));
    const deviceCode = randomBytes(32).toString('base64url');
    const t = now();
    const entry = {
      id: key(deviceCode).slice(0, 12),
      deviceDigest: digest(deviceCode),
      userDigest: digest(userCode),
      userKey: key(userCode),
      name: name || null,
      userAgent: userAgent || null,
      ip: ip || null,
      createdAt: t,
      expiresAt: t + ttl * 1000,
      interval: intervalSeconds,
      lastPollAt: null,
      status: 'pending',
      decidedBy: null,
      decidedByName: null,
      accountId: null,
      finishedAt: null,
    };
    byDevice.set(key(deviceCode), entry);
    byUser.set(entry.userKey, key(deviceCode));
    return {
      id: entry.id,
      deviceCode,
      userCode: formatUserCode(userCode),
      expiresIn: ttl,
      interval: intervalSeconds,
    };
  }

  function entryForUserCode(raw) {
    const code = normalizeUserCode(raw);
    if (!code) {
      return null;
    }
    const deviceKey = byUser.get(key(code));
    const entry = deviceKey ? byDevice.get(deviceKey) : undefined;
    if (!entry || !sameDigest(entry.userDigest, digest(code))) {
      return null;
    }
    return entry;
  }

  const view = (e) => ({
    id: e.id,
    name: e.name,
    userAgent: e.userAgent,
    createdAt: new Date(e.createdAt).toISOString(),
    expiresAt: new Date(e.expiresAt).toISOString(),
  });

  /** What the approving person is shown, or why there is nothing to approve. */
  function lookup(rawUserCode) {
    sweep();
    const e = entryForUserCode(rawUserCode);
    if (!e) {
      return { error: 'not_found' };
    }
    if (now() > e.expiresAt) {
      return { error: 'expired' };
    }
    if (e.status !== 'pending') {
      return { error: 'already_used' };
    }
    return { device: view(e) };
  }

  function decide(rawUserCode, outcome, { approverId, approverName, accountId } = {}) {
    const found = lookup(rawUserCode);
    if (found.error) {
      return found;
    }
    const e = entryForUserCode(rawUserCode);
    e.status = outcome;
    e.decidedBy = approverId ?? null;
    e.decidedByName = approverName ?? approverId ?? null;
    e.accountId = outcome === 'approved' ? accountId : null;
    return { device: view(e) };
  }

  const approve = (rawUserCode, who) => decide(rawUserCode, 'approved', who);
  const deny = (rawUserCode, who) => decide(rawUserCode, 'denied', who);

  /**
   * The device's poll. Answers one of the RFC 8628 errors, or `{ approved }` exactly once: the
   * entry is spent before the caller mints the session.
   */
  function poll(rawDeviceCode) {
    sweep();
    if (typeof rawDeviceCode !== 'string' || rawDeviceCode.length === 0) {
      return { error: 'invalid_request' };
    }
    const e = byDevice.get(key(rawDeviceCode));
    if (!e || !sameDigest(e.deviceDigest, digest(rawDeviceCode))) {
      return { error: 'invalid_grant' };
    }
    const t = now();
    if (e.status === 'consumed') {
      return { error: 'invalid_grant' };
    }
    if (e.status === 'denied') {
      e.finishedAt = e.finishedAt ?? t;
      return { error: 'access_denied' };
    }
    if (t > e.expiresAt) {
      return { error: 'expired_token' };
    }
    if (e.lastPollAt != null && t - e.lastPollAt < e.interval * 1000) {
      e.interval += SLOW_DOWN_STEP_SECONDS;
      e.lastPollAt = t;
      return { error: 'slow_down', interval: e.interval };
    }
    e.lastPollAt = t;
    if (e.status === 'pending') {
      return { error: 'authorization_pending', interval: e.interval };
    }
    e.status = 'consumed';
    e.finishedAt = t;
    return {
      approved: {
        id: e.id,
        accountId: e.accountId,
        decidedBy: e.decidedBy,
        decidedByName: e.decidedByName,
        name: e.name,
      },
    };
  }

  return { create, lookup, approve, deny, poll, size: () => byDevice.size };
}

module.exports = {
  createGrantStore,
  normalizeUserCode,
  formatUserCode,
  USER_CODE_ALPHABET,
  DEFAULT_TTL_SECONDS,
  DEFAULT_INTERVAL_SECONDS,
};
