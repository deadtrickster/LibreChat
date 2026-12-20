const store = require('./store');

const { KINDS, LIMITS } = store;

const MEMORY_TOOL_NAMES = ['memory_remember', 'memory_recall', 'memory_forget', 'memory_about'];

const personRef = {
  type: 'string',
  maxLength: 120,
  description: 'Name of a person present in the conversation, or their id.',
};

/** JSON-schema tool definitions (LCTool shape: name, description, parameters). */
const memoryToolDefinitions = [
  {
    name: 'memory_remember',
    description:
      'Remember a durable fact, preference, event or relation, linked to the people it is about. ' +
      'Keep it to one short sentence. Repeating a known fact does not create a copy.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: LIMITS.text },
        kind: { type: 'string', enum: KINDS },
        about: { type: 'array', items: personRef, maxItems: LIMITS.about },
        said_by: personRef,
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        supersedes: {
          type: 'string',
          description: 'Id of a remembered fact this one replaces; the old one stops being valid.',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'memory_recall',
    description: 'Search what you remember, by words and/or by the people it is about.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: LIMITS.query },
        about: { type: 'array', items: personRef, maxItems: LIMITS.about },
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.recall },
      },
    },
  },
  {
    name: 'memory_forget',
    description: 'Forget a remembered fact that is wrong or no longer true, by its id.',
    parameters: {
      type: 'object',
      properties: { fact_id: { type: 'string', maxLength: 254 } },
      required: ['fact_id'],
    },
  },
  {
    name: 'memory_about',
    description: 'Everything you remember about one person.',
    parameters: {
      type: 'object',
      properties: {
        person: personRef,
        limit: { type: 'integer', minimum: 1, maximum: LIMITS.recall },
      },
      required: ['person'],
    },
  },
];

/**
 * Resolves a model-supplied person reference against the participants
 * (`[{ id, kind: 'user'|'persona', name }]`): by id, `kind/id`, or case-insensitive name.
 */
function resolvePerson(ref, ctx) {
  if (typeof ref !== 'string' || !ref.trim()) {
    return null;
  }
  const wanted = ref.trim().replace(/^@/, '');
  const lower = wanted.toLowerCase();
  const people = ctx.participants ?? [];
  const hit =
    people.find((p) => p.id === wanted || `${p.kind}s/${p.id}` === wanted) ??
    people.find((p) => (p.name ?? '').toLowerCase() === lower);
  if (hit) {
    return { id: hit.id, kind: hit.kind };
  }
  if (/^(users|personas)\/[^/]+$/.test(wanted)) {
    return wanted;
  }
  return null;
}

function resolveMany(refs, ctx) {
  const resolved = [];
  const unresolved = [];
  for (const ref of Array.isArray(refs) ? refs.slice(0, LIMITS.about) : []) {
    const person = resolvePerson(ref, ctx);
    (person ? resolved : unresolved).push(person ?? String(ref).slice(0, 120));
  }
  return { resolved, unresolved };
}

function compact(fact) {
  const out = {
    id: fact.id,
    text: fact.text,
    kind: fact.kind,
    about: fact.about.filter((p) => p.kind !== 'fact').map((p) => p.name ?? p.id),
  };
  if (fact.saidBy.length) {
    out.said_by = fact.saidBy[0].name ?? fact.saidBy[0].id;
  }
  if (fact.validTo) {
    out.valid_to = fact.validTo;
  }
  return out;
}

function fail(message) {
  return JSON.stringify({ error: message });
}

/** Runs one memory tool call; always resolves to a short JSON string for the model. */
async function executeMemoryTool(name, args, personaId, ctx = {}) {
  const input = args && typeof args === 'object' ? args : {};
  try {
    switch (name) {
      case 'memory_remember': {
        if (typeof input.text !== 'string' || !input.text.trim()) {
          return fail('text is required');
        }
        const { resolved, unresolved } = resolveMany(input.about, ctx);
        const saidBy =
          (input.said_by ? resolvePerson(input.said_by, ctx) : null) ?? ctx.speaker ?? null;
        const result = await store.remember(personaId, {
          text: input.text,
          kind: input.kind,
          about: resolved,
          saidBy,
          confidence: input.confidence,
          supersedes: typeof input.supersedes === 'string' ? input.supersedes : undefined,
          source: { conversationId: ctx.conversationId, messageId: ctx.messageId },
        });
        return JSON.stringify({
          remembered: result.factId,
          ...(result.deduped ? { already_known: true } : {}),
          ...(unresolved.length ? { unknown_people: unresolved } : {}),
        });
      }
      case 'memory_recall': {
        const { resolved, unresolved } = resolveMany(input.about, ctx);
        if (unresolved.length && !resolved.length && !input.query) {
          return fail(`unknown people: ${unresolved.join(', ')}`);
        }
        const facts = await store.recall(personaId, {
          query: typeof input.query === 'string' ? input.query : undefined,
          about: resolved,
          limit: input.limit,
        });
        return JSON.stringify({ facts: facts.map(compact) });
      }
      case 'memory_forget': {
        if (typeof input.fact_id !== 'string' || !input.fact_id) {
          return fail('fact_id is required');
        }
        const ok = await store.forget(personaId, input.fact_id);
        return JSON.stringify(ok ? { forgotten: input.fact_id } : { error: 'fact not found' });
      }
      case 'memory_about': {
        const person = resolvePerson(input.person, ctx);
        if (!person) {
          return fail(`unknown person: ${String(input.person ?? '').slice(0, 120)}`);
        }
        const facts = await store.aboutPerson(personaId, person, { limit: input.limit });
        return JSON.stringify({ facts: facts.map(compact) });
      }
      default:
        return fail(`unknown tool ${name}`);
    }
  } catch (err) {
    if (err instanceof store.MemoryError) {
      return fail(err.message);
    }
    throw err;
  }
}

/**
 * LangChain tools bound to one persona and turn, the same `tool()` shape LibreChat's built-in
 * agent tools use. `ctx`: { participants, speaker, conversationId, messageId }.
 */
function memoryTools(personaId, ctx = {}) {
  const { isEnabled } = require('./connection');
  if (!isEnabled() || !personaId) {
    return [];
  }
  const { tool } = require('@librechat/agents/langchain/tools');
  return memoryToolDefinitions.map((def) =>
    tool((args) => executeMemoryTool(def.name, args, personaId, ctx), {
      name: def.name,
      description: def.description,
      schema: def.parameters,
    }),
  );
}

module.exports = {
  MEMORY_TOOL_NAMES,
  memoryToolDefinitions,
  executeMemoryTool,
  memoryTools,
  resolvePerson,
};
