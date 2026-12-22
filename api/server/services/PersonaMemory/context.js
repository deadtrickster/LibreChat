const store = require('./store');
const { isEnabled } = require('./connection');

const DEFAULTS = { perPerson: 5, maxFacts: 15, maxChars: 1500 };

const day = (date) => (date ? String(date).slice(0, 10) : '');
const nameOf = (p) => p?.name ?? p?.id ?? '?';

function factLine(fact) {
  const about = fact.about.filter((p) => p.kind !== 'fact').map(nameOf);
  const notes = [
    fact.saidBy.length ? `said by ${nameOf(fact.saidBy[0])}` : '',
    fact.validFrom ? `since ${day(fact.validFrom)}` : '',
  ].filter(Boolean);
  const who = about.length ? `${about.join(', ')}: ` : '';
  return `- [${fact.id}] ${who}${fact.text}${notes.length ? ` (${notes.join(', ')})` : ''}`;
}

function messageLine(msg) {
  return `- [message ${day(msg.at)}] ${nameOf(msg.speaker)}: ${msg.text}`;
}

/**
 * Auto-recall before a persona turn: what it knows about the people present, plus matches for
 * `opts.query`, and only what everyone in `opts.conversationId` may hear. Bounded per person, by
 * entries and by characters; '' when nothing is known.
 */
async function buildMemoryContext(personaId, participants = [], opts = {}) {
  if (!isEnabled() || !personaId) {
    return '';
  }
  const { perPerson, maxFacts, maxChars, query } = { ...DEFAULTS, ...opts };
  const others = participants
    .filter((p) => p?.id && !(p.kind === 'persona' && p.id === personaId))
    .map((p) => ({ id: p.id, kind: p.kind === 'persona' ? 'persona' : 'user', name: p.name }));
  if (!others.length && !query) {
    return '';
  }
  const presentKeys = new Set(others.map((p) => `${p.kind}:${p.id}`));
  const [summaries, entries] = await Promise.all([
    store.personSummaries(personaId, others),
    store.recall(personaId, {
      present: others,
      query,
      limit: 20,
      // The conversation is whose ears this is; none named is the owner alone.
      ...(opts.conversationId != null && { conversationId: opts.conversationId }),
    }),
  ]);

  const lines = [];
  let chars = 0;
  const push = (line) => {
    if (chars + line.length > maxChars) {
      return false;
    }
    lines.push(line);
    chars += line.length + 1;
    return true;
  };

  const people = [];
  for (const p of others) {
    const summary = summaries[`${p.kind}:${p.id}`];
    if (summary) {
      people.push(`- ${p.name ?? p.id}: ${summary}`);
    }
  }
  const perCount = new Map();
  const facts = [];
  for (const entry of entries) {
    if (facts.length >= maxFacts) {
      break;
    }
    if (entry.type === 'message') {
      facts.push(messageLine(entry));
      continue;
    }
    const subject = entry.about.find((p) => presentKeys.has(`${p.kind}:${p.id}`));
    if (!subject && !query) {
      continue;
    }
    const key = subject ? `${subject.kind}:${subject.id}` : '';
    if (subject && (perCount.get(key) ?? 0) >= perPerson) {
      continue;
    }
    perCount.set(key, (perCount.get(key) ?? 0) + 1);
    facts.push(factLine(entry));
  }
  if (!people.length && !facts.length) {
    return '';
  }
  if (people.length) {
    push('Who is here, as you know them:');
    people.every(push);
  }
  if (facts.length && push('What you remember (ids for memory_forget/supersedes):')) {
    facts.every(push);
  }
  return lines.join('\n');
}

module.exports = { buildMemoryContext, MEMORY_CONTEXT_DEFAULTS: DEFAULTS };
