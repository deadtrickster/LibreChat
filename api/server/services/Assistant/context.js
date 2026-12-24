/**
 * Topics in the pinned Assistant chat. A turn goes into a topic only by an explicit rule the
 * person can see: a tap, a spoken command, or the shown default (continue within N minutes).
 * A pause never closes anything. Each message carries `metadata.assistant.context`.
 */
const { v4: uuidv4 } = require('uuid');
const { clean } = require('./grammar');

const DEFAULT_NEW_AFTER_MIN = 10;
const MIN_NEW_AFTER = 1;
const MAX_NEW_AFTER = 240;
const LABEL_CHARS = 48;

/* Only at the start of an utterance, so "continue the story" inside a question is not a command. */
const NEW_TOPIC =
  /^(new topic|new conversation|new chat|start over|start a new topic|новая тема|новый разговор|новый чат|начн[её]м (заново|сначала)|давай заново|neues thema|neues gespräch|neuer chat|von vorn|von vorne)(?=\s|$)/;
const CONTINUE =
  /^(continue|keep going|go on|продолжай|продолжим|продолжи|дальше|weiter|mach weiter|weitermachen)(?=\s|$)/;

/* A reminder or alarm phrase: a single-shot action unless the person continued explicitly. */
const REMIND =
  /\b(remind me|remind|set (an |a )?(alarm|reminder)|wake me|alarm for|напомни\w*|разбуди\w*|будильник\w*|поставь (будильник|напоминание)|erinnere?( mich)?|erinnerung|wecker|weck mich|wecke mich)\b|напомн|будильн|разбуд/;

const LINES = {
  en: { fresh: 'New topic.', cont: (l) => (l ? `Continuing: ${l}.` : 'Continuing.') },
  ru: { fresh: 'Новая тема.', cont: (l) => (l ? `Продолжаем: ${l}.` : 'Продолжаем.') },
  de: { fresh: 'Neues Thema.', cont: (l) => (l ? `Weiter mit: ${l}.` : 'Weiter.') },
};

function clampMinutes(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) {
    return DEFAULT_NEW_AFTER_MIN;
  }
  return Math.min(MAX_NEW_AFTER, Math.max(MIN_NEW_AFTER, n));
}

/** The topic's name: its first words, cut at a word. No model names it. */
function labelOf(text) {
  const words = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!words) {
    return null;
  }
  if (words.length <= LABEL_CHARS) {
    return words;
  }
  const cut = words.slice(0, LABEL_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

/**
 * A spoken "new topic" / "continue" at the start: `{mode, rest, lang}`, where `rest` is the original
 * text after the command (may be empty). Null when the utterance does not start with one.
 */
function matchContextCommand(input) {
  const text = clean(input);
  const hit = NEW_TOPIC.exec(text) ?? CONTINUE.exec(text);
  if (!hit) {
    return null;
  }
  const mode = NEW_TOPIC.test(text) ? 'new' : 'continue';
  /* A bare command has too few words for the language guess, so the phrase says it. */
  let lang = 'en';
  if (/[а-яё]/.test(hit[0])) {
    lang = 'ru';
  } else if (/^(neue|von vorn|weiter|mach weiter)/.test(hit[0])) {
    lang = 'de';
  }
  const words = hit[0].split(' ').length;
  const rest = String(input)
    .trim()
    .split(/\s+/)
    .slice(words)
    .join(' ')
    .replace(/^[\s,.;:!?-]+/, '')
    .trim();
  return { mode, rest, lang };
}

const isReminderRequest = (text) => REMIND.test(clean(text));

/** Topics in transcript order: `[{id, label, lastAt}]`, single-shot runs left out. */
function topicsOf(rows) {
  const byId = new Map();
  for (const m of rows) {
    const c = m.context;
    if (!c?.id || c.singleShot) {
      continue;
    }
    const t = byId.get(c.id) ?? { id: c.id, label: null, lastAt: null };
    t.label = t.label ?? c.label ?? null;
    t.lastAt = m.createdAt ?? t.lastAt;
    byId.delete(c.id);
    byId.set(c.id, t);
  }
  return [...byId.values()];
}

/** The topic a "continue" joins: the latest one with a message, or null. */
function currentTopic(rows) {
  const topics = topicsOf(rows);
  return topics.length ? topics[topics.length - 1] : null;
}

function defaultMode(current, now, newAfterMin) {
  if (!current?.lastAt) {
    return 'new';
  }
  const age = now - new Date(current.lastAt).getTime();
  return age < clampMinutes(newAfterMin) * 60_000 ? 'continue' : 'new';
}

/**
 * Where this turn goes. requested: 'new'|'continue'|undefined, as the client showed it;
 * by: 'tap' when the person chose it, else the shown default; command from the utterance wins.
 * singleShot: a timer or reminder request, which never joins a topic unless continued explicitly.
 */
function resolveContext({
  rows,
  requested,
  requestedId,
  by,
  command,
  singleShot,
  text,
  now,
  newAfterMin,
}) {
  const current = currentTopic(rows);
  let mode;
  let how;
  if (command) {
    mode = command.mode;
    how = 'voice';
  } else if (requested === 'new' || requested === 'continue') {
    mode = requested;
    how = by === 'tap' ? 'tap' : 'default';
  } else {
    mode = defaultMode(current, now, newAfterMin);
    how = 'default';
  }
  const explicitContinue = mode === 'continue' && how !== 'default';
  if (singleShot && !explicitContinue) {
    return {
      context: { id: uuidv4(), label: labelOf(text), mode: 'new', by: how, singleShot: true },
      next: current,
    };
  }
  if (mode === 'continue') {
    const target =
      (requestedId && topicsOf(rows).find((t) => t.id === requestedId)) || current || null;
    if (target) {
      /* The first words said into a topic opened by a bare "new topic" name it, and read as new. */
      const context = target.label
        ? { id: target.id, label: target.label, mode, by: how }
        : { id: target.id, label: labelOf(text), mode: 'new', by: how };
      return { context, next: { id: target.id, label: context.label } };
    }
  }
  const context = { id: uuidv4(), label: labelOf(text), mode: 'new', by: how };
  return { context, next: { id: context.id, label: context.label } };
}

function commandReply(lang, mode, label) {
  const L = LINES[lang] ?? LINES.en;
  return mode === 'new' ? L.fresh : L.cont(label && label.replace(/[\s.?!…]+$/, ''));
}

module.exports = {
  DEFAULT_NEW_AFTER_MIN,
  MIN_NEW_AFTER,
  MAX_NEW_AFTER,
  clampMinutes,
  labelOf,
  matchContextCommand,
  isReminderRequest,
  topicsOf,
  currentTopic,
  defaultMode,
  resolveContext,
  commandReply,
};
