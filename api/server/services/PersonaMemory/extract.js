const { logger } = require('@librechat/data-schemas');
const store = require('./store');
const { isEnabled } = require('./connection');
const { resolvePerson } = require('./tools');

const OPS = ['ADD', 'UPDATE', 'INVALIDATE', 'NOOP'];
const MAX_OPS = 20;

/** Which cheap model the caller should run the extractor on, and how often. */
function extractorConfig(env = process.env) {
  const every = Number.parseInt(env.PERSONA_MEMORY_EXTRACT_EVERY ?? '', 10);
  return {
    endpoint: env.PERSONA_MEMORY_EXTRACTOR_ENDPOINT || null,
    model: env.PERSONA_MEMORY_EXTRACTOR_MODEL || null,
    every: Number.isFinite(every) && every > 0 ? every : 1,
  };
}

const nameOf = (p) => p?.name ?? p?.id ?? 'someone';

function renderMessage(m) {
  return `[${m.messageId}] ${m.at ? `${String(m.at).slice(0, 16)} ` : ''}${nameOf(m.speaker)}: ${String(m.text ?? '').slice(0, 2000)}`;
}

function renderFact(f) {
  const about = f.about.filter((p) => p.kind !== 'fact').map(nameOf);
  const said = f.saidBy.length ? `; said by ${nameOf(f.saidBy[0])}` : '';
  return `[${f.id}] ${f.text} (about: ${about.join(', ') || '-'}${said}; since ${String(f.validFrom ?? '').slice(0, 10)})`;
}

function buildExtractionPrompt({ personaName, newMessages, recent = [], facts = [] }) {
  return [
    `You maintain the long-term memory of ${personaName ?? 'a chat persona'}.`,
    'Read the NEW messages (earlier ones are context only) and decide what to store.',
    'Only durable things: facts, preferences, events, relations, beliefs (what someone thinks).',
    'Write absolute dates: resolve "yesterday", "next week" against the message timestamp.',
    'Prefer UPDATE over INVALIDATE+ADD when a known fact changed. Do not repeat known facts.',
    'Reply with JSON only: {"ops":[...]} where each op is one of',
    '{"op":"ADD","text":"...","kind":"fact|preference|event|relation|belief","about":["name"],' +
      '"said_by":"name","importance":1-10,"valid_from":"ISO date","message_id":"id"}',
    '{"op":"UPDATE","id":"fact id","text":"...", ...same fields as ADD}',
    '{"op":"INVALIDATE","id":"fact id"}',
    '{"op":"NOOP"}',
    '',
    'Known facts:',
    ...(facts.length ? facts.map(renderFact) : ['(none)']),
    '',
    'Earlier messages:',
    ...(recent.length ? recent.map(renderMessage) : ['(none)']),
    '',
    'NEW messages:',
    ...newMessages.map(renderMessage),
  ].join('\n');
}

/** Tolerates prose or code fences around the JSON; keeps well-formed ops only. */
function parseOps(text) {
  const raw = String(text ?? '');
  const start = raw.search(/[[{]/);
  if (start < 0) {
    return [];
  }
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'));
  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return [];
  }
  const ops = Array.isArray(parsed) ? parsed : parsed?.ops;
  if (!Array.isArray(ops)) {
    return [];
  }
  return ops
    .filter((op) => op && typeof op === 'object' && OPS.includes(String(op.op).toUpperCase()))
    .map((op) => ({ ...op, op: String(op.op).toUpperCase() }))
    .slice(0, MAX_OPS);
}

/** Applies extractor ops; one bad op is skipped, not fatal. Returns counts per outcome. */
async function applyOps(personaId, ops, ctx = {}) {
  const counts = { added: 0, updated: 0, invalidated: 0, noop: 0, skipped: 0 };
  const messages = new Map((ctx.newMessages ?? []).map((m) => [String(m.messageId), m]));
  const lastMessage = ctx.newMessages?.[ctx.newMessages.length - 1];
  for (const op of ops) {
    try {
      if (op.op === 'NOOP') {
        counts.noop += 1;
        continue;
      }
      if (op.op === 'INVALIDATE') {
        const ok = await store.forget(personaId, String(op.id ?? ''), { mode: 'outdated' });
        counts[ok ? 'invalidated' : 'skipped'] += 1;
        continue;
      }
      if (op.op === 'UPDATE' && !op.id) {
        counts.skipped += 1;
        continue;
      }
      const message = messages.get(String(op.message_id)) ?? lastMessage;
      const about = [];
      for (const ref of Array.isArray(op.about) ? op.about : []) {
        const found = await resolvePerson(personaId, ref, ctx, { create: true });
        if (found) {
          about.push(found);
        }
      }
      const saidBy =
        (op.said_by ? await resolvePerson(personaId, op.said_by, ctx, { create: true }) : null) ??
        message?.speaker ??
        null;
      await store.remember(personaId, {
        text: op.text,
        kind: op.kind,
        about,
        saidBy,
        importance: op.importance,
        validFrom: op.valid_from,
        supersedes: op.op === 'UPDATE' ? String(op.id) : undefined,
        source: message
          ? { conversationId: ctx.conversationId, messageId: message.messageId, at: message.at }
          : { conversationId: ctx.conversationId },
      });
      counts[op.op === 'UPDATE' ? 'updated' : 'added'] += 1;
    } catch (err) {
      if (!(err instanceof store.MemoryError)) {
        throw err;
      }
      counts.skipped += 1;
    }
  }
  return counts;
}

/**
 * One pass: record the new messages, pull related known facts, ask the extractor model via
 * `complete(prompt) -> text`, apply its ops. Messages are { messageId, speaker, text, at }.
 */
async function extractMemories(personaId, input, { complete }) {
  const newMessages = (input.newMessages ?? []).filter((m) => m?.messageId && m.text);
  if (!newMessages.length) {
    return { added: 0, updated: 0, invalidated: 0, noop: 0, skipped: 0 };
  }
  for (const m of newMessages) {
    await store.observeMessage(personaId, {
      messageId: m.messageId,
      conversationId: input.conversationId,
      speaker: m.speaker ? { id: m.speaker.id, kind: m.speaker.kind } : undefined,
      text: m.text,
      at: m.at,
    });
  }
  const others = (input.participants ?? [])
    .filter((p) => !(p.kind === 'persona' && p.id === personaId))
    .map((p) => ({ id: p.id, kind: p.kind }));
  const facts = await store.recall(personaId, {
    query: newMessages.map((m) => m.text).join(' '),
    present: others,
    messages: false,
    touch: false,
    limit: 10,
  });
  const prompt = buildExtractionPrompt({
    personaName: input.personaName,
    newMessages,
    recent: input.recent ?? [],
    facts,
  });
  const ops = parseOps(await complete(prompt));
  return applyOps(personaId, ops, { ...input, newMessages });
}

const queues = new Map();

/**
 * Off the reply path: buffers messages per persona and runs extraction every N of them,
 * one pass at a time per persona. Never throws; returns the pass promise for tests.
 */
function scheduleExtraction(personaId, input, { complete, every } = {}) {
  if (!isEnabled() || !personaId || typeof complete !== 'function') {
    return Promise.resolve(null);
  }
  const state = queues.get(personaId) ?? { pending: [], chain: Promise.resolve() };
  queues.set(personaId, state);
  state.pending.push(...(input.newMessages ?? []));
  const threshold = every ?? extractorConfig().every;
  if (state.pending.length < threshold) {
    return Promise.resolve(null);
  }
  const batch = state.pending.splice(0);
  state.chain = state.chain
    .then(() => extractMemories(personaId, { ...input, newMessages: batch }, { complete }))
    .catch((err) => {
      logger.warn(`[PersonaMemory] extraction failed for persona ${personaId}: ${err.message}`);
      return null;
    });
  return state.chain;
}

module.exports = {
  extractorConfig,
  buildExtractionPrompt,
  parseOps,
  applyOps,
  extractMemories,
  scheduleExtraction,
};
