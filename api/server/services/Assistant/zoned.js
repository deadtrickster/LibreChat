/**
 * Wall-clock time in an IANA zone without a date library: Intl gives the zone's view of an
 * instant, and a wall time maps back by trying the zone's offsets around it.
 */

const MINUTE = 60_000;
const formatters = new Map();

function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    formatters.set(tz, f);
  }
  return f;
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) {
    return false;
  }
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/** The zone's wall clock at an instant: `{y, m (1-12), d, h, mi, s, dow (0 = Sunday)}`. */
function wallAt(ms, tz) {
  const out = {};
  for (const part of formatter(tz).formatToParts(new Date(ms))) {
    if (part.type === 'weekday') {
      out.dow = WEEKDAYS[part.value];
    } else if (part.type !== 'literal') {
      out[part.type] = Number(part.value);
    }
  }
  return {
    y: out.year,
    m: out.month,
    d: out.day,
    h: out.hour,
    mi: out.minute,
    s: out.second,
    dow: out.dow,
  };
}

/** Minutes the zone is ahead of UTC at an instant. */
function offsetAt(ms, tz) {
  const w = wallAt(ms, tz);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MINUTE);
}

const sameWall = (a, b) =>
  a.y === b.y && a.m === b.m && a.d === b.d && a.h === b.h && a.mi === b.mi;

/** Normalises an overflowing wall time (day 32, minute 60) through UTC arithmetic. */
function normalizeWall({ y, m, d, h = 0, mi = 0 }) {
  const t = new Date(Date.UTC(y, m - 1, d, h, mi));
  return {
    y: t.getUTCFullYear(),
    m: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    h: t.getUTCHours(),
    mi: t.getUTCMinutes(),
    dow: t.getUTCDay(),
  };
}

function exactInstants(wall, tz) {
  const guess = Date.UTC(wall.y, wall.m - 1, wall.d, wall.h, wall.mi);
  const offsets = new Set([
    offsetAt(guess - 36 * 60 * MINUTE, tz),
    offsetAt(guess, tz),
    offsetAt(guess + 36 * 60 * MINUTE, tz),
  ]);
  const hits = [];
  for (const offset of offsets) {
    const t = guess - offset * MINUTE;
    if (sameWall(wallAt(t, tz), wall)) {
      hits.push(t);
    }
  }
  return hits.sort((a, b) => a - b);
}

/**
 * The instant a wall time names in a zone. A repeated hour takes its first instant; a time in a
 * DST gap moves to the first valid minute after it. Returns `{at, shifted}`.
 */
function wallToInstant(input, tz) {
  let wall = normalizeWall(input);
  for (let step = 0; step <= 24 * 60; step++) {
    const hits = exactInstants(wall, tz);
    if (hits.length > 0) {
      return { at: hits[0], shifted: step > 0 };
    }
    wall = normalizeWall({ ...wall, mi: wall.mi + 1 });
  }
  throw new Error(`no valid time near ${JSON.stringify(input)} in ${tz}`);
}

/** Parses `YYYY-MM-DD[THH:MM[:SS]]` (a trailing zone designator is refused) into a wall time. */
function parseWall(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(
    String(text ?? '').trim(),
  );
  if (!match) {
    return null;
  }
  const wall = {
    y: Number(match[1]),
    m: Number(match[2]),
    d: Number(match[3]),
    h: match[4] != null ? Number(match[4]) : 0,
    mi: match[5] != null ? Number(match[5]) : 0,
  };
  if (wall.m < 1 || wall.m > 12 || wall.d < 1 || wall.d > 31 || wall.h > 23 || wall.mi > 59) {
    return null;
  }
  return wall;
}

const pad = (n) => String(n).padStart(2, '0');
const formatWall = (w) => `${w.y}-${pad(w.m)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}`;

module.exports = {
  isValidTimeZone,
  wallAt,
  offsetAt,
  wallToInstant,
  normalizeWall,
  parseWall,
  formatWall,
};
