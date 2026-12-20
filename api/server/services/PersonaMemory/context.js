const store = require('./store');
const { isEnabled } = require('./connection');

const DEFAULTS = { perPerson: 5, maxFacts: 15, maxChars: 1500 };

/**
 * Auto-recall before a persona turn: what the persona knows about the people present, bounded
 * by facts per person, total facts and characters. Empty string when there is nothing to add.
 * `participants`: [{ id, kind: 'user'|'persona', name }]; the persona itself is skipped.
 */
async function buildMemoryContext(personaId, participants = [], opts = {}) {
  if (!isEnabled() || !personaId) {
    return '';
  }
  const { perPerson, maxFacts, maxChars } = { ...DEFAULTS, ...opts };
  const seen = new Set();
  const lines = [];
  let chars = 0;
  for (const person of participants) {
    if (!person?.id || (person.kind === 'persona' && person.id === personaId)) {
      continue;
    }
    if (lines.length >= maxFacts || chars >= maxChars) {
      break;
    }
    const facts = await store.aboutPerson(
      personaId,
      { id: person.id, kind: person.kind === 'persona' ? 'persona' : 'user' },
      { limit: perPerson },
    );
    for (const fact of facts) {
      if (seen.has(fact.id) || lines.length >= maxFacts) {
        continue;
      }
      const line = `- ${person.name ?? person.id}: ${fact.text} [${fact.id}]`;
      if (chars + line.length > maxChars) {
        break;
      }
      seen.add(fact.id);
      lines.push(line);
      chars += line.length + 1;
    }
  }
  if (!lines.length) {
    return '';
  }
  return [
    'What you remember about the people here (ids in brackets, for memory_forget/supersedes):',
    ...lines,
  ].join('\n');
}

module.exports = { buildMemoryContext, MEMORY_CONTEXT_DEFAULTS: DEFAULTS };
