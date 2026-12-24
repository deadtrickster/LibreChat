/**
 * Reminders and timers: one Mongo document per reminder in `assistant_reminders`, the occurrence
 * being delivered tracked on the document. The model's arguments are a proposal; this module
 * normalises them (zone, DST, past occurrences) and states the result in words.
 */
const mongoose = require('mongoose');
const { wallAt, wallToInstant, parseWall, isValidTimeZone, normalizeWall } = require('./zoned');
const { parseRRule, nextOccurrence, describeRule, RRuleError } = require('./rrule');

const COLLECTION = 'assistant_reminders';
const TIMER_GRACE_MS = 15 * 60_000;
const MAX_GRACE_MS = 24 * 3600_000;
const SNOOZE_MS = 10 * 60_000;
const DEFAULT_MAX_SNOOZES = 2;
const DEFAULT_ESCALATE_MIN = 15;
const TEXT_MAX = 300;
const LOG_MAX = 50;

const STATES = [
  'scheduled',
  'firing',
  'delivered',
  'snoozed',
  'acked',
  'missed',
  'cancelled',
  'done',
];
/** States the scheduler still acts on. */
const LIVE = ['scheduled', 'firing', 'delivered', 'snoozed'];

class ReminderError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const schema = new mongoose.Schema(
  {
    owner: { type: String, required: true },
    createdBy: { type: String, required: true },
    text: { type: String, required: true },
    kind: { type: String, enum: ['timer', 'reminder'], default: 'reminder' },
    rule: {
      at: { type: Date, default: null },
      rrule: { type: String, default: null },
      dtstart: { type: String, default: null },
      tz: { type: String, default: 'UTC' },
      tzMode: { type: String, enum: ['fixed', 'floating', 'absolute'], default: 'absolute' },
    },
    nextFireAt: { type: Date, default: null },
    /** When the scheduler next has to act: fire, give up on the grace, or tell a guardian. */
    wakeAt: { type: Date, default: null },
    graceUntil: { type: Date, default: null },
    occurrence: { type: Number, default: 0 },
    state: { type: String, enum: STATES, default: 'scheduled' },
    snoozeUntil: { type: Date, default: null },
    snoozes: { type: Number, default: 0 },
    firedAt: { type: Date, default: null },
    /** The latest ring of this occurrence; a snooze rings again. */
    rungAt: { type: Date, default: null },
    late: { type: Boolean, default: false },
    escalatedAt: { type: Date, default: null },
    notify: {
      push: { type: Boolean, default: true },
      speak: { type: Boolean, default: false },
      escalateToGuardianAfterMin: { type: Number, default: null },
    },
    policy: {
      ownerMayCancel: { type: Boolean, default: true },
      ownerMaySnooze: { type: Boolean, default: true },
      maxSnoozes: { type: Number, default: null },
    },
    source: {
      conversationId: { type: String, default: null },
      messageId: { type: String, default: null },
      via: { type: String, default: 'chat' },
      utterance: { type: String, default: null },
    },
    deliveries: { type: [mongoose.Schema.Types.Mixed], default: [] },
    history: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { collection: COLLECTION, timestamps: true, minimize: false },
);
schema.index({ state: 1, wakeAt: 1 });
schema.index({ owner: 1, state: 1, nextFireAt: 1 });
schema.index({ createdBy: 1, owner: 1 });

const model = () =>
  mongoose.models.AssistantReminder ?? mongoose.model('AssistantReminder', schema);

const cleanText = (text) =>
  String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TEXT_MAX);

/** The zone a rule fires in: a floating rule follows its owner's zone of the moment. */
function ruleZone(rule, ownerTz) {
  if (rule.tzMode === 'floating' && isValidTimeZone(ownerTz)) {
    return ownerTz;
  }
  return isValidTimeZone(rule.tz) ? rule.tz : 'UTC';
}

/** The next occurrence of a rule strictly after `after`, as `{at, n}`, or null. */
function nextOf(rule, after, ownerTz) {
  if (!rule.rrule) {
    const at = rule.at ? new Date(rule.at).getTime() : null;
    return at != null && at > after ? { at, n: 0 } : null;
  }
  const tz = ruleZone(rule, ownerTz);
  return nextOccurrence(parseRRule(rule.rrule), parseWall(rule.dtstart), tz, after);
}

/** Grace for an occurrence: timers 15 min, reminders up to the next occurrence, at most 24 h. */
function graceFor(doc, fireAt, ownerTz) {
  if (doc.kind === 'timer') {
    return TIMER_GRACE_MS;
  }
  const next = doc.rule.rrule ? nextOf(doc.rule, fireAt, ownerTz) : null;
  return next ? Math.min(MAX_GRACE_MS, Math.max(60_000, next.at - fireAt)) : MAX_GRACE_MS;
}

function durationMs(input) {
  const total =
    (Number(input.inSeconds) || 0) * 1000 +
    (Number(input.inMinutes) || 0) * 60_000 +
    (Number(input.inHours) || 0) * 3600_000;
  return total > 0 ? total : null;
}

/**
 * Turns a request into a stored rule. Input: `text`, `kind`, and one of `inSeconds/inMinutes/
 * inHours` (relative), `at` (a wall time in `tz`, or an ISO instant with a zone), or `rrule`
 * with `dtstart` (a wall time; defaults to today). `tzMode` overrides the default mode.
 */
function normalizeRule(input, { now, tz }) {
  const zone = [input.tz, tz].find(isValidTimeZone) ?? 'UTC';
  const duration = durationMs(input);
  if (duration != null) {
    if (duration > 366 * 24 * 3600_000) {
      throw new ReminderError(400, 'That is too far ahead', 'too_far');
    }
    return { rule: { at: new Date(now + duration), tz: zone, tzMode: 'absolute' }, shifted: false };
  }
  if (input.rrule) {
    let parsed;
    try {
      parsed = parseRRule(input.rrule);
    } catch (error) {
      if (error instanceof RRuleError) {
        throw new ReminderError(
          400,
          `The repeat rule is not understood: ${error.message}`,
          'bad_rule',
        );
      }
      throw error;
    }
    let start = input.dtstart ? parseWall(input.dtstart) : null;
    if (input.dtstart && !start) {
      throw new ReminderError(400, 'dtstart must be a local date and time', 'bad_time');
    }
    if (!start) {
      const w = wallAt(now, zone);
      start = {
        y: w.y,
        m: w.m,
        d: w.d,
        h: parsed.byHour ? 0 : w.h,
        mi: parsed.byMinute ? 0 : w.mi,
      };
    }
    const w = normalizeWall(start);
    const dtstart = `${w.y}-${String(w.m).padStart(2, '0')}-${String(w.d).padStart(2, '0')}T${String(w.h).padStart(2, '0')}:${String(w.mi).padStart(2, '0')}`;
    const tzMode = input.tzMode === 'fixed' ? 'fixed' : 'floating';
    return {
      rule: { rrule: String(input.rrule).replace(/^RRULE:/i, ''), dtstart, tz: zone, tzMode },
      shifted: false,
    };
  }
  if (input.at) {
    const text = String(input.at).trim();
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(text)) {
      const at = Date.parse(text);
      if (Number.isNaN(at)) {
        throw new ReminderError(400, 'at is not a time', 'bad_time');
      }
      return { rule: { at: new Date(at), tz: zone, tzMode: 'absolute' }, shifted: false };
    }
    const wall = parseWall(text);
    if (!wall) {
      throw new ReminderError(400, 'at must be a local date and time', 'bad_time');
    }
    const { at, shifted } = wallToInstant(wall, zone);
    return {
      rule: {
        at: new Date(at),
        tz: zone,
        tzMode: input.tzMode === 'floating' ? 'floating' : 'fixed',
      },
      shifted,
    };
  }
  throw new ReminderError(400, 'A reminder needs a time', 'no_time');
}

const LOCALES = { en: 'en-GB', ru: 'ru-RU', de: 'de-DE' };

function sayInstant(ms, tz, lang, now) {
  const locale = LOCALES[lang] ?? 'en-GB';
  const time = new Intl.DateTimeFormat(locale, {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(ms);
  const day = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(t);
  const words = { en: ['today', 'tomorrow'], ru: ['сегодня', 'завтра'], de: ['heute', 'morgen'] }[
    lang
  ] ?? ['today', 'tomorrow'];
  if (day(ms) === day(now)) {
    return `${words[0]} ${time}`;
  }
  if (day(ms) === day(now + 24 * 3600_000)) {
    return `${words[1]} ${time}`;
  }
  const date = new Intl.DateTimeFormat(locale, {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(ms);
  return `${date} ${time}`;
}

/** The normalised reminder in words, so a misheard time shows at once. */
function describe(doc, { lang = 'en', tz, ownerTz, now = Date.now() } = {}) {
  const viewTz = isValidTimeZone(tz) ? tz : ruleZone(doc.rule, ownerTz);
  const firstWords = { en: 'first', ru: 'первый раз', de: 'zuerst' }[lang] ?? 'first';
  const zoneNote = (zone) => (zone !== viewTz ? ` (${zone})` : '');
  if (doc.rule.rrule) {
    const zone = ruleZone(doc.rule, ownerTz);
    const parsed = parseRRule(doc.rule.rrule);
    const start = normalizeWall(parseWall(doc.rule.dtstart));
    const rule = describeRule(parsed, start, lang);
    const next = doc.nextFireAt
      ? `, ${firstWords} ${sayInstant(new Date(doc.nextFireAt).getTime(), zone, lang, now)}`
      : '';
    return `${rule}${next}${zoneNote(zone)}`;
  }
  const at = new Date(doc.nextFireAt ?? doc.rule.at).getTime();
  const zone = doc.rule.tzMode === 'absolute' ? viewTz : ruleZone(doc.rule, ownerTz);
  return `${sayInstant(at, zone, lang, now)}${zoneNote(zone)}`;
}

function pushLog(list, entry) {
  const out = [...(list ?? []), entry];
  return out.length > LOG_MAX ? out.slice(out.length - LOG_MAX) : out;
}

/** Plain view of a reminder for a route: no delivery internals beyond per-occurrence state. */
function view(doc, { lang, tz, ownerTz, now } = {}) {
  if (!doc) {
    return null;
  }
  let words = null;
  try {
    words = describe(doc, { lang, tz, ownerTz, now });
  } catch {
    words = null;
  }
  return {
    id: String(doc._id),
    owner: doc.owner,
    createdBy: doc.createdBy,
    text: doc.text,
    kind: doc.kind,
    rule: {
      at: doc.rule.at ?? null,
      rrule: doc.rule.rrule ?? null,
      dtstart: doc.rule.dtstart ?? null,
      tz: doc.rule.tz,
      tzMode: doc.rule.tzMode,
    },
    recurring: Boolean(doc.rule.rrule),
    nextFireAt: doc.nextFireAt,
    state: doc.state,
    occurrence: doc.occurrence,
    snoozes: doc.snoozes,
    snoozeUntil: doc.snoozeUntil,
    firedAt: doc.firedAt,
    rungAt: doc.rungAt,
    late: doc.late,
    policy: doc.policy,
    notify: doc.notify,
    source: { via: doc.source?.via ?? null, conversationId: doc.source?.conversationId ?? null },
    history: (doc.history ?? []).slice(-10),
    words,
    createdAt: doc.createdAt,
  };
}

module.exports = {
  COLLECTION,
  STATES,
  LIVE,
  TIMER_GRACE_MS,
  MAX_GRACE_MS,
  SNOOZE_MS,
  DEFAULT_MAX_SNOOZES,
  DEFAULT_ESCALATE_MIN,
  ReminderError,
  model,
  cleanText,
  ruleZone,
  nextOf,
  graceFor,
  normalizeRule,
  describe,
  sayInstant,
  pushLog,
  view,
};
