const store = require('./store');

const { KINDS, LIMITS } = store;

const MEMORY_TOOL_NAMES = ['memory_remember', 'memory_recall', 'memory_forget', 'memory_about'];

const personRef = {
  type: 'string',
  maxLength: LIMITS.name,
  description: 'Name of a person (present in the chat or not), or their id.',
};

/** JSON-schema tool definitions (LCTool shape: name, description, parameters). */
const memoryToolDefinitions = [
  {
    name: 'memory_remember',
    description:
      'Remember something durable: a fact, preference, event, relation, or belief (what someone ' +
      'thinks). One short sentence, linked to the people it is about. Repeats are merged. Use ' +
      'supersedes when it replaces something you remembered before.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: LIMITS.text },
        kind: { type: 'string', enum: KINDS },
        about: { type: 'array', items: personRef, maxItems: LIMITS.about },
        said_by: personRef,
        importance: { type: 'integer', minimum: 1, maximum: 10 },
        valid_from: { type: 'string', description: 'ISO date it became true, if not now.' },
        supersedes: { type: 'string', description: 'Id of the remembered fact this replaces.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'memory_recall',
    description:
      'Search your memory - facts and past messages - by words and/or the people involved. ' +
      'Results carry dates and who said what.',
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
    description:
      'Forget a remembered fact by id. mode outdated (default): it is no longer true, kept as ' +
      'history. mode delete: it was wrong or someone asked you to forget it.',
    parameters: {
      type: 'object',
      properties: {
        fact_id: { type: 'string', maxLength: 254 },
        mode: { type: 'string', enum: ['outdated', 'delete'] },
      },
      required: ['fact_id'],
    },
  },
  {
    name: 'memory_about',
    description: 'What you know about one person: your summary of them and the top facts.',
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

function personKey(p) {
  return { id: p.id, kind: p.kind };
}

/**
 * Resolves a model-supplied person against the participants
 * (`[{ id, kind: 'user'|'persona', name }]`) by id, `kind/id` or case-insensitive name;
 * anyone else is a third party of this persona, created only when `create`.
 */
async function resolvePerson(personaId, ref, ctx, { create = false } = {}) {
  if (typeof ref !== 'string' || !ref.trim()) {
    return null;
  }
  const wanted = ref.trim().replace(/^@/, '').slice(0, LIMITS.name);
  const lower = wanted.toLowerCase();
  const people = ctx.participants ?? [];
  const hit =
    people.find((p) => p.id === wanted || `${p.kind}s/${p.id}` === wanted) ??
    people.find((p) => (p.name ?? '').toLowerCase() === lower);
  if (hit) {
    return personKey(hit);
  }
  if (/^(users|personas|people)\/[^/]+$/.test(wanted)) {
    return wanted;
  }
  const third = await store.resolveThirdParty(personaId, wanted, {
    confirm: ctx.confirmPerson,
    create,
  });
  return third ? third.handle : null;
}

async function resolveMany(personaId, refs, ctx, opts) {
  const resolved = [];
  const unresolved = [];
  for (const ref of Array.isArray(refs) ? refs.slice(0, LIMITS.about) : []) {
    const found = await resolvePerson(personaId, ref, ctx, opts);
    (found ? resolved : unresolved).push(found ?? String(ref).slice(0, LIMITS.name));
  }
  return { resolved, unresolved };
}

const day = (date) => (date ? String(date).slice(0, 10) : undefined);
const nameOf = (p) => (p ? (p.name ?? p.id) : undefined);

/** Structured, compact recall entry for the model: text, dates, speaker, source snippet. */
function compact(entry) {
  if (entry.type === 'message') {
    return {
      type: 'message',
      id: entry.id,
      text: entry.text,
      speaker: nameOf(entry.speaker),
      at: day(entry.at),
    };
  }
  const out = {
    id: entry.id,
    text: entry.text,
    kind: entry.kind,
    about: entry.about.filter((p) => p.kind !== 'fact').map(nameOf),
    since: day(entry.validFrom),
  };
  if (entry.saidBy.length) {
    out.said_by = nameOf(entry.saidBy[0]);
  }
  if (entry.validTo) {
    out.until = day(entry.validTo);
  }
  if (entry.source?.snippet) {
    out.source = entry.source.snippet;
  }
  return out;
}

function fail(message) {
  return JSON.stringify({ error: message });
}

function present(ctx, personaId) {
  return (ctx.participants ?? [])
    .filter((p) => !(p.kind === 'persona' && p.id === personaId))
    .map(personKey);
}

/** The conversation a tool call is made from: its audience gates what the persona may know here. */
const where = (ctx) => (ctx.conversationId != null ? { conversationId: ctx.conversationId } : {});

/** Runs one memory tool call; always resolves to a short JSON string for the model. */
async function executeMemoryTool(name, args, personaId, ctx = {}) {
  const input = args && typeof args === 'object' ? args : {};
  try {
    switch (name) {
      case 'memory_remember': {
        if (typeof input.text !== 'string' || !input.text.trim()) {
          return fail('text is required');
        }
        const { resolved, unresolved } = await resolveMany(personaId, input.about, ctx, {
          create: true,
        });
        const saidBy =
          (input.said_by
            ? await resolvePerson(personaId, input.said_by, ctx, { create: true })
            : null) ??
          ctx.speaker ??
          null;
        const result = await store.remember(personaId, {
          text: input.text,
          kind: input.kind,
          about: resolved,
          saidBy,
          importance: input.importance,
          validFrom: input.valid_from,
          supersedes: typeof input.supersedes === 'string' ? input.supersedes : undefined,
          source: { conversationId: ctx.conversationId, messageId: ctx.messageId },
          ...where(ctx),
          owner: store.userId(ctx.speaker),
        });
        return JSON.stringify({
          remembered: result.factId,
          ...(result.deduped ? { already_known: true } : {}),
          ...(input.supersedes && !result.superseded ? { kept_both: true } : {}),
          ...(unresolved.length ? { unknown_people: unresolved } : {}),
        });
      }
      case 'memory_recall': {
        const { resolved, unresolved } = await resolveMany(personaId, input.about, ctx);
        if (unresolved.length && !resolved.length && !input.query) {
          return fail(`unknown people: ${unresolved.join(', ')}`);
        }
        const entries = await store.recall(personaId, {
          query: typeof input.query === 'string' ? input.query : undefined,
          about: resolved,
          present: present(ctx, personaId),
          limit: input.limit,
          ...where(ctx),
        });
        return JSON.stringify({ results: entries.map(compact) });
      }
      case 'memory_forget': {
        if (typeof input.fact_id !== 'string' || !input.fact_id) {
          return fail('fact_id is required');
        }
        const mode = input.mode === 'delete' ? 'delete' : 'outdated';
        const ok = await store.forget(personaId, input.fact_id, { mode, ...where(ctx) });
        return JSON.stringify(
          ok ? { forgotten: input.fact_id, mode } : { error: 'fact not found' },
        );
      }
      case 'memory_about': {
        const who = await resolvePerson(personaId, input.person, ctx);
        const profile = who
          ? await store.personProfile(personaId, who, { limit: input.limit, ...where(ctx) })
          : null;
        if (!profile) {
          return fail(`unknown person: ${String(input.person ?? '').slice(0, LIMITS.name)}`);
        }
        return JSON.stringify({
          person: nameOf(profile.person),
          summary: profile.summary ?? undefined,
          facts: profile.facts.map(compact),
        });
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
 * agent tools use. ctx: { participants, speaker, conversationId, messageId, confirmPerson? }.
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
  compact,
};
