/**
 * Tier 0: requests answered by rules, no model. Russian, English and German. Each matcher
 * returns `{intent, args}` or null; anything unmatched goes to tier 1.
 */

const NUMBER_WORDS = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  'forty-five': 45,
  fifty: 50,
  sixty: 60,
  один: 1,
  одну: 1,
  одна: 1,
  два: 2,
  две: 2,
  три: 3,
  четыре: 4,
  пять: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
  пятнадцать: 15,
  двадцать: 20,
  тридцать: 30,
  сорок: 40,
  пятьдесят: 50,
  ein: 1,
  eine: 1,
  einen: 1,
  eins: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  fünfzehn: 15,
  zwanzig: 20,
  dreißig: 30,
  vierzig: 40,
  fünfzig: 50,
};

const UNIT = [
  [/^(s|sec|secs|second|seconds|сек|секунд[ауы]?|sekunden?)$/, 1],
  [/^(m|min|mins|minute|minutes|мин|минут[ауы]?|minuten?)$/, 60],
  [/^(h|hr|hrs|hour|hours|час|часа|часов|stunden?)$/, 3600],
];

function detectLanguage(text) {
  if (/[а-яё]/i.test(text)) {
    return 'ru';
  }
  if (
    /[äöüß]|\b(ich|mir|mich|der|die|das|ein|einen|eine|wie|ist|was|bitte|stell|meine|für|auf|minuten|stunden|später|erledigt|abbrechen)\b/i.test(
      text,
    )
  ) {
    return 'de';
  }
  return 'en';
}

const clean = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[.!?,;:¿¡"«»]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function numberOf(token) {
  if (/^\d+([.,]\d+)?$/.test(token)) {
    return Number(token.replace(',', '.'));
  }
  return NUMBER_WORDS[token] ?? null;
}

function unitOf(token) {
  for (const [pattern, seconds] of UNIT) {
    if (pattern.test(token)) {
      return seconds;
    }
  }
  return null;
}

/** Seconds named in a phrase ("10 minutes", "полчаса", "1 hour 30 min"), or null. */
function durationIn(text) {
  if (/\b(half an hour|half hour)\b|полчаса|(eine )?halbe stunde/.test(text)) {
    return 1800;
  }
  if (/\b(quarter of an hour|quarter hour)\b|четверть часа|viertelstunde/.test(text)) {
    return 900;
  }
  const tokens = text.split(' ');
  let total = 0;
  for (let i = 0; i < tokens.length; i++) {
    let n = numberOf(tokens[i]);
    let unitToken = tokens[i + 1];
    const glued = /^(\d+)([a-zа-я]+)$/.exec(tokens[i]);
    if (n == null && glued) {
      n = Number(glued[1]);
      unitToken = glued[2];
    }
    const unit = n != null && unitToken ? unitOf(unitToken) : null;
    if (n != null && unit) {
      total += n * unit;
      i += glued && unitToken === glued[2] ? 0 : 1;
    }
  }
  return total > 0 ? total : null;
}

const TIMER_WORD = /\b(timer|таймер\w*|timers)\b|таймер/;
const CANCEL_WORD =
  /\b(cancel|stop|delete|remove|clear|отмени\w*|останови\w*|убери|удали\w*|сбрось|abbrechen|stopp\w*|stoppen|lösch\w*|beende\w*|aus)\b|отмен|останов|abbrech|lösch/;
const LIST_REMINDERS =
  /\b(what are my reminders|list (my )?reminders|my reminders|show (my )?reminders|any reminders)\b|какие (у меня )?напоминания|мои напоминания|список напоминаний|meine erinnerungen|welche erinnerungen|erinnerungen anzeigen/;
const LIST_TIMERS =
  /\b(what timers|my timers|list (my )?timers|how much time (is )?left|time left)\b|какие таймеры|сколько (времени )?осталось|meine timer|wie viel zeit (ist )?noch/;
const SNOOZE =
  /^(snooze|remind me later|later|отложи\w*|позже|напомни позже|später|schlummer\w*|erinnere mich später)(?=\s|$)/;
const DONE =
  /^(done|i did it|did it|ok done|finished|готово|сделал\w*|сделано|выполнено|erledigt|fertig|gemacht)(?=\s|$)/;
const TIME_Q =
  /\b(what time is it|what's the time|whats the time|current time)\b|который час|сколько (сейчас )?времени|wie spät ist es|wie viel uhr/;
const DATE_Q =
  /\b(what day is (it|today)|what's the date|whats the date|what is the date|today's date)\b|какое (сегодня )?число|какой сегодня день|welcher tag ist (heute)?|welches datum|der wievielte/;
const STATUS_Q =
  /^(status|how is it going|how's it going|any news|статус|как дела с задачей|как там|wie läuft es)(?=\s|$)/;

const CONVERSIONS = {
  km: { mi: 0.621371, m: 1000 },
  mi: { km: 1.609344 },
  kg: { lb: 2.20462 },
  lb: { kg: 0.453592 },
  cm: { in: 0.393701 },
  in: { cm: 2.54 },
  m: { ft: 3.28084, km: 0.001 },
  ft: { m: 0.3048 },
  l: { gal: 0.264172 },
  gal: { l: 3.78541 },
};
const UNIT_ALIASES = {
  km: 'km',
  kilometer: 'km',
  kilometers: 'km',
  kilometres: 'km',
  километр: 'km',
  километров: 'km',
  километра: 'km',
  kilometern: 'km',
  mi: 'mi',
  mile: 'mi',
  miles: 'mi',
  миля: 'mi',
  мили: 'mi',
  миль: 'mi',
  meilen: 'mi',
  meile: 'mi',
  kg: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  килограмм: 'kg',
  кг: 'kg',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  фунт: 'lb',
  фунтов: 'lb',
  pfund: 'lb',
  cm: 'cm',
  см: 'cm',
  inch: 'in',
  inches: 'in',
  in: 'in',
  дюйм: 'in',
  дюймов: 'in',
  zoll: 'in',
  m: 'm',
  meter: 'm',
  meters: 'm',
  metres: 'm',
  метр: 'm',
  метров: 'm',
  ft: 'ft',
  foot: 'ft',
  feet: 'ft',
  фут: 'ft',
  футов: 'ft',
  fuß: 'ft',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litres: 'l',
  литр: 'l',
  литров: 'l',
  gal: 'gal',
  gallon: 'gal',
  gallons: 'gal',
  gallonen: 'gal',
  галлон: 'gal',
  c: 'c',
  celsius: 'c',
  f: 'f',
  fahrenheit: 'f',
};

function conversion(text) {
  const m = /(-?\d+(?:[.,]\d+)?)\s*°?\s*([a-zа-яß]+)\s+(?:in|to|into|в|auf)\s+°?([a-zа-яß]+)/.exec(
    text,
  );
  if (!m) {
    return null;
  }
  const value = Number(m[1].replace(',', '.'));
  const from = UNIT_ALIASES[m[2]];
  const to = UNIT_ALIASES[m[3]];
  if (!from || !to) {
    return null;
  }
  let result;
  if (from === 'c' && to === 'f') {
    result = (value * 9) / 5 + 32;
  } else if (from === 'f' && to === 'c') {
    result = ((value - 32) * 5) / 9;
  } else if (CONVERSIONS[from]?.[to]) {
    result = value * CONVERSIONS[from][to];
  } else {
    return null;
  }
  return { value, from, to, result: Math.round(result * 100) / 100 };
}

/** The rule a request matches, as `{intent, args, lang}`, or null for tier 1. */
function matchTier0(input) {
  const text = clean(input);
  if (!text || text.length > 160) {
    return null;
  }
  const lang = detectLanguage(text);
  const hit = (intent, args = {}) => ({ intent, args, lang });

  if (TIMER_WORD.test(text)) {
    if (CANCEL_WORD.test(text)) {
      return hit('timer_cancel');
    }
    if (
      /\b(list|what|which|show|how)\b|какие|сколько|welche|zeig/.test(text) &&
      !durationIn(text)
    ) {
      return hit('timer_list');
    }
    const seconds = durationIn(text);
    /* A timer with anything else to do ("and remind me to call") is a compound: tier 1. */
    if (seconds && !/\b(and|и|und)\b.*\b(remind|call|напомни|позвон|erinner|ruf)/.test(text)) {
      return hit('timer_set', { seconds });
    }
    return null;
  }
  if (LIST_REMINDERS.test(text)) {
    return hit('reminder_list');
  }
  if (LIST_TIMERS.test(text)) {
    return hit('timer_list');
  }
  if (SNOOZE.test(text) && text.split(' ').length <= 6) {
    return hit('snooze', { seconds: durationIn(text) });
  }
  if (DONE.test(text) && text.split(' ').length <= 4) {
    return hit('done');
  }
  if (TIME_Q.test(text)) {
    return hit('time');
  }
  if (DATE_Q.test(text)) {
    return hit('date');
  }
  if (STATUS_Q.test(text) && text.split(' ').length <= 5) {
    return hit('status');
  }
  const converted = conversion(text);
  if (converted) {
    return hit('convert', converted);
  }
  return null;
}

module.exports = { matchTier0, detectLanguage, durationIn, conversion, clean };
