const DEFAULTS = {
  homeMessages: 20,
  homeChars: 12000,
  groupMessages: 40,
  groupChars: 16000,
  decisionMessages: 12,
  decisionInstructionChars: 2000,
};

function intEnv(name, fallback) {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function limits() {
  return {
    homeMessages: intEnv('PERSONA_HOME_MESSAGES', DEFAULTS.homeMessages),
    homeChars: intEnv('PERSONA_HOME_CHARS', DEFAULTS.homeChars),
    groupMessages: intEnv('PERSONA_GROUP_MESSAGES', DEFAULTS.groupMessages),
    groupChars: intEnv('PERSONA_GROUP_CHARS', DEFAULTS.groupChars),
    decisionMessages: DEFAULTS.decisionMessages,
    decisionInstructionChars: DEFAULTS.decisionInstructionChars,
  };
}

const { cardsOf, cardText, answerText } = require('./cards');

function contentText(message) {
  return message.content
    .filter((part) => part?.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : (part.text?.value ?? '')))
    .join('\n');
}

/** Card answers read as "picked 2 (label)"; card parts are spelled out after the text. */
function messageText(message) {
  const answer = message?.metadata?.cardAnswer;
  if (answer && Array.isArray(answer.choices)) {
    return answerText(answer);
  }
  const cards = cardsOf(message);
  if (cards.length > 0) {
    return [contentText(message).trim(), ...cards.map(cardText)].filter(Boolean).join('\n');
  }
  if (typeof message?.text === 'string' && message.text.trim()) {
    return message.text;
  }
  if (Array.isArray(message?.content)) {
    return contentText(message);
  }
  return '';
}

function personaIdOf(message) {
  return message?.metadata?.personaId ?? null;
}

/** Display name of a message's author; B's attribution fields win over the stored sender.
 *  LibreChat saves every human message with the placeholder sender `User`, so the owner's
 *  display name stands in for it. */
function authorOf(message, ownerName) {
  if (message?.isCreatedByUser) {
    const stored = message.authorName || message.senderName || message.sender;
    return stored && stored !== 'User' ? stored : ownerName || 'User';
  }
  return message?.sender || 'AI';
}

/** Newest messages that fit both the count and the character budget, oldest first. */
function tail(messages, count, chars) {
  const out = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0 && out.length < count; i--) {
    const text = messageText(messages[i]);
    if (!text) {
      continue;
    }
    if (used + text.length > chars && out.length > 0) {
      break;
    }
    used += text.length;
    out.unshift(messages[i]);
  }
  return out;
}

function latestSummary(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (typeof messages[i]?.summary === 'string' && messages[i].summary.trim()) {
      return messages[i].summary;
    }
  }
  return null;
}

function formatHomeHistory(persona, homeMessages, opts = limits()) {
  const summary = latestSummary(homeMessages);
  const recent = tail(homeMessages, opts.homeMessages, opts.homeChars);
  if (!summary && recent.length === 0) {
    return '';
  }
  const lines = recent.map((m) => {
    const who = m.isCreatedByUser ? 'Owner' : persona.name;
    return `${who}: ${messageText(m)}`;
  });
  return [
    `<home_memory>`,
    summary ? `Summary of earlier talks:\n${summary}\n` : '',
    lines.join('\n'),
    `</home_memory>`,
  ]
    .filter(Boolean)
    .join('\n');
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function mentionedPersonas(text, personas) {
  if (typeof text !== 'string' || !text.includes('@')) {
    return [];
  }
  return personas.filter((p) =>
    new RegExp(`(^|[^\\p{L}\\p{N}_])@${escapeRegExp(p.name)}(?![\\p{L}\\p{N}_])`, 'iu').test(text),
  );
}

const LANGUAGES = { ru: 'Russian', en: 'English', de: 'German' };

const LANGUAGE_RULE =
  'You speak Russian, English and German. Answer in the language the person addressed you in.';

/** The rule for the three languages, plus which one the last human message used. */
function languageHint(language) {
  const name = LANGUAGES[language];
  return name
    ? `${LANGUAGE_RULE} The last message is in ${name}. Answer in ${name}.`
    : LANGUAGE_RULE;
}

function transcript(persona, groupMessages, opts, ownerName) {
  return tail(groupMessages, opts.groupMessages, opts.groupChars).map((m) => {
    const mine = personaIdOf(m) === persona.personaId;
    return mine
      ? { role: 'assistant', content: messageText(m) }
      : { role: 'user', content: `${authorOf(m, ownerName)}: ${messageText(m)}` };
  });
}

/**
 * Prompt for a persona's turn: its instructions, its bounded home history, recalled facts
 * about the people present, and the group conversation as the message list.
 */
function buildReplyPrompt({
  persona,
  homeMessages = [],
  groupMessages = [],
  people = [],
  recall = '',
  language = null,
  ownerName = null,
}) {
  const opts = limits();
  const others = people.filter((name) => name !== persona.name);
  const instructions = [
    persona.instructions?.trim(),
    `You are ${persona.name}, one participant in a group conversation` +
      (others.length ? ` with ${others.join(', ')}.` : '.') +
      ` Speak only as ${persona.name}, in your own voice, and do not prefix your reply with your name.`,
    formatHomeHistory(persona, homeMessages, opts),
    recall ? `<known_facts>\n${recall}\n</known_facts>` : '',
    languageHint(language),
  ]
    .filter(Boolean)
    .join('\n\n');
  const messages = transcript(persona, groupMessages, opts, ownerName);
  /* Repeated next to the turn: small models drift to English when it sits only in the system prompt. */
  const lang = LANGUAGES[language] ? ` Answer in ${LANGUAGES[language]}.` : '';
  messages.push({ role: 'user', content: `[${persona.name}, it is your turn to speak.${lang}]` });
  return { instructions, messages };
}

/** Prompt for the cheap speak-or-not call: no tools, JSON out. */
function buildDecisionPrompt({ persona, groupMessages = [], people = [], ownerName = null }) {
  const opts = limits();
  const recent = tail(groupMessages, opts.decisionMessages, opts.groupChars)
    .map((m) => `${authorOf(m, ownerName)}: ${messageText(m)}`)
    .join('\n');
  const character = (persona.instructions ?? '').slice(0, opts.decisionInstructionChars);
  const instructions = [
    `You decide whether ${persona.name} would speak next in a group chat` +
      (people.length ? ` with ${people.join(', ')}` : '') +
      '. Speak when there is something worth adding: a question to them, their topic, a reaction ' +
      'that moves the conversation. Stay quiet when others are talking among themselves or when ' +
      'a reply would only repeat. Answer with JSON only: ' +
      '{"speak": true|false, "urgency": 0..1, "reason": "<short>"}.',
    character ? `Who ${persona.name} is:\n${character}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { instructions, messages: [{ role: 'user', content: recent || '(no messages yet)' }] };
}

function parseDecision(text) {
  const match = typeof text === 'string' ? text.match(/\{[\s\S]*\}/) : null;
  if (!match) {
    return { speak: false, urgency: 0, reason: 'unparseable decision' };
  }
  try {
    const raw = JSON.parse(match[0]);
    const urgency = Math.min(1, Math.max(0, Number(raw.urgency) || 0));
    return {
      speak: raw.speak === true || raw.speak === 'true',
      urgency,
      reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 200) : '',
    };
  } catch {
    return { speak: false, urgency: 0, reason: 'unparseable decision' };
  }
}

module.exports = {
  LANGUAGE_RULE,
  languageHint,
  limits,
  messageText,
  personaIdOf,
  authorOf,
  formatHomeHistory,
  mentionedPersonas,
  buildReplyPrompt,
  buildDecisionPrompt,
  parseDecision,
};
