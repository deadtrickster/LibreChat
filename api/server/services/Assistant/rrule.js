/**
 * The RFC 5545 subset reminders use: FREQ DAILY/WEEKLY/MONTHLY, INTERVAL, BYDAY, BYMONTHDAY,
 * BYHOUR, BYMINUTE, COUNT, UNTIL. Occurrences are wall times in a zone, so "every day at 8"
 * stays at 8 across a DST change.
 */
const { wallToInstant, normalizeWall } = require('./zoned');

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY']);
/** Periods walked before giving up: ten years of days. */
const MAX_PERIODS = 3660;

class RRuleError extends Error {}

function ints(value, min, max, name) {
  return String(value)
    .split(',')
    .map((raw) => {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < min || n > max || n === 0) {
        if (!(n === 0 && min === 0)) {
          throw new RRuleError(`${name} ${raw} is out of range`);
        }
      }
      return n;
    });
}

function parseUntil(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(value);
  if (!m) {
    throw new RRuleError(`UNTIL ${value} is not a date`);
  }
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 23), +(m[5] ?? 59), +(m[6] ?? 59));
}

/** Parses `FREQ=WEEKLY;BYDAY=MO,WE` (an `RRULE:` prefix is allowed) into a plain object. */
function parseRRule(text) {
  const body = String(text ?? '')
    .trim()
    .replace(/^RRULE:/i, '');
  if (!body) {
    throw new RRuleError('empty rule');
  }
  const rule = { interval: 1 };
  for (const pair of body.split(';')) {
    if (!pair) {
      continue;
    }
    const [rawKey, value] = pair.split('=');
    const key = rawKey.trim().toUpperCase();
    const v = String(value ?? '')
      .trim()
      .toUpperCase();
    switch (key) {
      case 'FREQ':
        if (!FREQS.has(v)) {
          throw new RRuleError(`FREQ ${v} is not supported`);
        }
        rule.freq = v;
        break;
      case 'INTERVAL':
        [rule.interval] = ints(v, 1, 366, 'INTERVAL');
        break;
      case 'COUNT':
        [rule.count] = ints(v, 1, 10000, 'COUNT');
        break;
      case 'UNTIL':
        rule.until = parseUntil(v);
        break;
      case 'BYDAY':
        rule.byDay = v.split(',').map((d) => {
          const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d.trim());
          if (!m) {
            throw new RRuleError(`BYDAY ${d} is not a weekday`);
          }
          return { dow: DAYS.indexOf(m[2]), nth: m[1] ? Number(m[1]) : 0 };
        });
        break;
      case 'BYMONTHDAY':
        rule.byMonthDay = ints(v, -31, 31, 'BYMONTHDAY');
        break;
      case 'BYHOUR':
        rule.byHour = ints(v, 0, 23, 'BYHOUR');
        break;
      case 'BYMINUTE':
        rule.byMinute = ints(v, 0, 59, 'BYMINUTE');
        break;
      case 'WKST':
        break;
      default:
        throw new RRuleError(`${key} is not supported`);
    }
  }
  if (!rule.freq) {
    throw new RRuleError('FREQ is required');
  }
  return rule;
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Days of one period, in order, as `{y, m, d}`. */
function periodDays(rule, start, index) {
  if (rule.freq === 'DAILY') {
    const day = normalizeWall({ y: start.y, m: start.m, d: start.d + index * rule.interval });
    if (rule.byDay && !rule.byDay.some((b) => b.dow === day.dow)) {
      return [];
    }
    if (rule.byMonthDay && !matchesMonthDay(rule.byMonthDay, day)) {
      return [];
    }
    return [day];
  }
  if (rule.freq === 'WEEKLY') {
    /* Weeks start on Monday, the RFC default. */
    const startDow = (start.dow + 6) % 7;
    const monday = normalizeWall({
      y: start.y,
      m: start.m,
      d: start.d - startDow + index * 7 * rule.interval,
    });
    const wanted = rule.byDay ? rule.byDay.map((b) => b.dow) : [start.dow];
    const days = [];
    for (let i = 0; i < 7; i++) {
      const day = normalizeWall({ y: monday.y, m: monday.m, d: monday.d + i });
      if (wanted.includes(day.dow)) {
        days.push(day);
      }
    }
    return days;
  }
  const first = normalizeWall({ y: start.y, m: start.m + index * rule.interval, d: 1 });
  const length = daysInMonth(first.y, first.m);
  const all = [];
  for (let d = 1; d <= length; d++) {
    all.push(normalizeWall({ y: first.y, m: first.m, d }));
  }
  if (rule.byDay) {
    return all.filter((day) =>
      rule.byDay.some((b) => {
        if (b.dow !== day.dow) {
          return false;
        }
        if (!b.nth) {
          return true;
        }
        const same = all.filter((x) => x.dow === b.dow);
        const pos = b.nth > 0 ? b.nth - 1 : same.length + b.nth;
        return same[pos]?.d === day.d;
      }),
    );
  }
  const monthDays = rule.byMonthDay ?? [start.d];
  return all.filter((day) => matchesMonthDay(monthDays, day));
}

function matchesMonthDay(list, day) {
  const length = daysInMonth(day.y, day.m);
  return list.some((n) => (n > 0 ? n === day.d : length + n + 1 === day.d));
}

function timesOf(rule, start) {
  const hours = rule.byHour ?? [start.h];
  const minutes = rule.byMinute ?? [start.mi];
  const out = [];
  for (const h of [...hours].sort((a, b) => a - b)) {
    for (const mi of [...minutes].sort((a, b) => a - b)) {
      out.push({ h, mi });
    }
  }
  return out;
}

/**
 * Every occurrence from `dtstart` (a wall time) in order, as `{at, n}` with `n` counted from 0.
 * Occurrences before `dtstart` are skipped, as RFC 5545 says.
 */
function* occurrences(rule, dtstart, tz) {
  const start = normalizeWall(dtstart);
  const startAt = wallToInstant(start, tz).at;
  const times = timesOf(rule, start);
  let n = 0;
  for (let index = 0; index < MAX_PERIODS; index++) {
    for (const day of periodDays(rule, start, index)) {
      for (const time of times) {
        const { at } = wallToInstant({ ...day, ...time }, tz);
        if (at < startAt) {
          continue;
        }
        if (rule.until != null && at > rule.until) {
          return;
        }
        if (rule.count != null && n >= rule.count) {
          return;
        }
        yield { at, n };
        n += 1;
      }
    }
  }
}

/** The first occurrence strictly after `afterMs`, or null when the rule has ended. */
function nextOccurrence(rule, dtstart, tz, afterMs) {
  for (const occurrence of occurrences(rule, dtstart, tz)) {
    if (occurrence.at > afterMs) {
      return occurrence;
    }
  }
  return null;
}

/** A plain-words line for a rule, for the reply that states what was understood. */
function describeRule(rule, start, lang = 'en') {
  const names =
    {
      en: ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'],
      ru: [
        'по воскресеньям',
        'по понедельникам',
        'по вторникам',
        'по средам',
        'по четвергам',
        'по пятницам',
        'по субботам',
      ],
      de: ['sonntags', 'montags', 'dienstags', 'mittwochs', 'donnerstags', 'freitags', 'samstags'],
    }[lang] ?? [];
  const words = {
    en: { daily: 'every day', weekdays: 'weekdays', monthly: 'monthly on day', at: 'at' },
    ru: { daily: 'каждый день', weekdays: 'по будням', monthly: 'каждый месяц,', at: 'в' },
    de: { daily: 'täglich', weekdays: 'werktags', monthly: 'monatlich am', at: 'um' },
  }[lang] ?? { daily: 'every day', weekdays: 'weekdays', monthly: 'monthly on day', at: 'at' };
  const time = timesOf(rule, start)
    .map((t) => `${String(t.h).padStart(2, '0')}:${String(t.mi).padStart(2, '0')}`)
    .join(', ');
  let when;
  const dows = rule.byDay?.map((b) => b.dow) ?? null;
  if (rule.freq === 'DAILY' && !dows) {
    when = words.daily;
  } else if (dows && dows.length === 5 && [1, 2, 3, 4, 5].every((d) => dows.includes(d))) {
    when = words.weekdays;
  } else if (rule.freq === 'MONTHLY' && !dows) {
    when = `${words.monthly} ${(rule.byMonthDay ?? [start.d]).join(', ')}`;
  } else {
    when = (dows ?? [start.dow]).map((d) => names[d]).join(', ');
  }
  return `${when} ${words.at} ${time}`;
}

module.exports = { parseRRule, occurrences, nextOccurrence, describeRule, RRuleError };
