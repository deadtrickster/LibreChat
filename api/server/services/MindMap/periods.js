/** Day and ISO-week periods in UTC. A week is Monday to Sunday. */
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDate(value) {
  const match = DATE_RE.exec(String(value ?? ''));
  if (!match) {
    return null;
  }
  const [, y, m, d] = match.map(Number);
  const time = Date.UTC(y, m - 1, d);
  const date = new Date(time);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return time;
}

function dayId(time) {
  return new Date(time).toISOString().slice(0, 10);
}

function dayPeriod(time) {
  const start = time - (time % DAY_MS);
  return { kind: 'day', id: dayId(start), start: new Date(start), end: new Date(start + DAY_MS) };
}

function weekPeriod(time) {
  const day = time - (time % DAY_MS);
  const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY_MS;
  const thursday = new Date(monday + 3 * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const week = 1 + Math.floor((thursday.getTime() - Date.UTC(isoYear, 0, 1)) / (7 * DAY_MS));
  const days = Array.from({ length: 7 }, (_, i) => dayId(monday + i * DAY_MS));
  return {
    kind: 'week',
    id: `${isoYear}-W${String(week).padStart(2, '0')}`,
    start: new Date(monday),
    end: new Date(monday + 7 * DAY_MS),
    days,
  };
}

/** Resolves `kind` and a YYYY-MM-DD date inside the period; null when either is invalid. */
function periodFor(kind, date) {
  const time = parseDate(date);
  if (time == null) {
    return null;
  }
  if (kind === 'day') {
    return dayPeriod(time);
  }
  if (kind === 'week') {
    return weekPeriod(time);
  }
  return null;
}

module.exports = { DAY_MS, parseDate, dayId, dayPeriod, weekPeriod, periodFor };
