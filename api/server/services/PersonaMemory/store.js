const { aql } = require('arangojs/aql');
const { getDb } = require('./connection');

const KINDS = ['fact', 'preference', 'event', 'relation'];
const PEOPLE = { users: 'user', personas: 'persona', facts: 'fact' };
const LIMITS = { text: 500, about: 8, recall: 20, query: 200, list: 500 };
const VIEW = 'facts_search';
const KEY_RE = /^[A-Za-z0-9_\-:.@()+,=;$!*'%]{1,254}$/;

class MemoryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let ready = null;

/** Collections, indexes and the search view, created idempotently on first use. */
function ensureSchema() {
  if (!ready) {
    ready = createSchema().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

async function createSchema() {
  const db = getDb();
  const ignoreDuplicate = (err) => {
    if (err?.errorNum !== 1207) {
      throw err;
    }
  };
  for (const name of ['facts', 'episodes', 'users', 'personas']) {
    if (!(await db.collection(name).exists())) {
      await db.createCollection(name).catch(ignoreDuplicate);
    }
  }
  for (const name of ['knows', 'about', 'said_by', 'from_episode']) {
    if (!(await db.collection(name).exists())) {
      await db.createEdgeCollection(name).catch(ignoreDuplicate);
    }
  }
  const facts = db.collection('facts');
  await facts.ensureIndex({ type: 'persistent', fields: ['persona', 'norm'] });
  await facts.ensureIndex({ type: 'persistent', fields: ['persona', 'updatedAt'] });
  const view = db.view(VIEW);
  if (!(await view.exists())) {
    await db
      .createView(VIEW, {
        type: 'arangosearch',
        links: { facts: { fields: { text: { analyzers: ['text_en'] } } } },
      })
      .catch(ignoreDuplicate);
  }
}

/** Lower-case, unicode-folded, punctuation-free text, for near-duplicate detection. */
function normalise(text) {
  return String(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function checkKey(key, what) {
  if (typeof key !== 'string' || !KEY_RE.test(key)) {
    throw new MemoryError(400, `invalid ${what}`);
  }
  return key;
}

/** `users/<id>`, `personas/<id>`, `facts/<id>`, or a bare id meaning a user. */
function toHandle(id) {
  if (id && typeof id === 'object') {
    const coll = { user: 'users', persona: 'personas', fact: 'facts' }[id.kind];
    if (!coll) {
      throw new MemoryError(400, 'invalid person kind');
    }
    return `${coll}/${checkKey(String(id.id), 'id')}`;
  }
  if (typeof id !== 'string') {
    throw new MemoryError(400, 'invalid id');
  }
  const slash = id.indexOf('/');
  if (slash < 0) {
    return `users/${checkKey(id, 'id')}`;
  }
  const coll = id.slice(0, slash);
  if (!PEOPLE[coll]) {
    throw new MemoryError(400, 'invalid id');
  }
  return `${coll}/${checkKey(id.slice(slash + 1), 'id')}`;
}

function personaHandle(personaId) {
  return `personas/${checkKey(personaId, 'persona id')}`;
}

function clampConfidence(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, n));
}

function cleanText(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new MemoryError(400, 'text is required');
  }
  return text.trim().slice(0, LIMITS.text);
}

async function ownedFact(personaId, factId) {
  const db = getDb();
  const cursor = await db.query(aql`
    FOR f IN facts FILTER f._key == ${checkKey(factId, 'fact id')} AND f.persona == ${personaId}
    RETURN f`);
  return cursor.next();
}

async function link(collection, from, to, extra = {}) {
  const db = getDb();
  const edges = db.collection(collection);
  await db.query(aql`
    UPSERT { _from: ${from}, _to: ${to} }
    INSERT MERGE(${extra}, { _from: ${from}, _to: ${to}, createdAt: DATE_ISO8601(DATE_NOW()) })
    UPDATE {}
    IN ${edges}`);
}

async function checkAboutTargets(personaId, handles) {
  for (const handle of handles) {
    if (handle.startsWith('facts/') && !(await ownedFact(personaId, handle.slice(6)))) {
      throw new MemoryError(404, 'fact not found');
    }
  }
}

/**
 * Stores a fact the persona knows. A fact with the same normalised text that is still valid is
 * reused: its people are merged and its confidence raised, so repeats do not pile up.
 */
async function remember(personaId, spec = {}) {
  await ensureSchema();
  const db = getDb();
  const persona = personaHandle(personaId);
  const text = cleanText(spec.text);
  const kind = KINDS.includes(spec.kind) ? spec.kind : 'fact';
  const about = [...new Set((spec.about ?? []).map(toHandle))].slice(0, LIMITS.about);
  const saidBy = spec.saidBy ? toHandle(spec.saidBy) : null;
  if (saidBy?.startsWith('facts/')) {
    throw new MemoryError(400, 'saidBy must be a person');
  }
  await checkAboutTargets(personaId, about);
  const confidence = clampConfidence(spec.confidence, 0.7);
  const source = spec.source ?? {};
  const norm = normalise(text);
  const now = new Date().toISOString();

  const facts = db.collection('facts');
  const existing = await (
    await db.query(aql`
      FOR f IN facts FILTER f.persona == ${personaId} AND f.norm == ${norm} AND f.validTo == null
      LIMIT 1 RETURN f`)
  ).next();

  let factKey;
  let deduped = false;
  if (existing) {
    factKey = existing._key;
    deduped = true;
    await facts.update(factKey, {
      updatedAt: now,
      confidence: Math.max(existing.confidence ?? 0, confidence),
    });
  } else {
    const meta = await facts.save({
      persona: personaId,
      text,
      norm,
      kind,
      confidence,
      createdAt: now,
      updatedAt: now,
      validFrom: spec.validFrom ? new Date(spec.validFrom).toISOString() : now,
      validTo: null,
      invalidatedBy: null,
      sourceConversationId: source.conversationId ?? null,
      sourceMessageId: source.messageId ?? null,
    });
    factKey = meta._key;
    await link('knows', persona, meta._id);
  }
  const factHandle = `facts/${factKey}`;
  for (const target of about) {
    if (target !== factHandle) {
      await link('about', factHandle, target);
    }
  }
  if (saidBy) {
    await link('said_by', factHandle, saidBy, { at: now });
  }
  if (source.messageId && KEY_RE.test(String(source.messageId))) {
    const episode = `episodes/${source.messageId}`;
    await db.query(aql`
      UPSERT { _key: ${String(source.messageId)} }
      INSERT { _key: ${String(source.messageId)}, conversationId: ${source.conversationId ?? null}, at: ${now} }
      UPDATE {} IN episodes`);
    await link('from_episode', factHandle, episode);
  }
  if (spec.supersedes && spec.supersedes !== factKey) {
    await invalidate(personaId, spec.supersedes, factKey);
  }
  return { factId: factKey, deduped };
}

/** Marks a fact as no longer true from now on; history keeps it. */
async function invalidate(personaId, factId, byFactId = null) {
  const fact = await ownedFact(personaId, factId);
  if (!fact) {
    return false;
  }
  await getDb()
    .collection('facts')
    .update(fact._key, { validTo: new Date().toISOString(), invalidatedBy: byFactId });
  return true;
}

/** Facts with their people, in the given key order. */
async function load(keys) {
  if (!keys.length) {
    return [];
  }
  const db = getDb();
  const cursor = await db.query(aql`
    FOR key IN ${keys}
      LET f = DOCUMENT('facts', key)
      FILTER f != null
      LET aboutList = (
        FOR e IN about FILTER e._from == f._id
          LET p = PARSE_IDENTIFIER(e._to)
          LET v = DOCUMENT(e._to)
          RETURN { id: p.key, coll: p.collection, name: v.name || v.username || v.text || null })
      LET saidByList = (
        FOR e IN said_by FILTER e._from == f._id
          LET p = PARSE_IDENTIFIER(e._to)
          LET v = DOCUMENT(e._to)
          RETURN { id: p.key, coll: p.collection, name: v.name || v.username || null })
      RETURN MERGE(UNSET(f, '_id', '_rev', 'norm', 'persona'), { about: aboutList, saidBy: saidByList })`);
  const rows = await cursor.all();
  const person = ({ id, coll, name }) => ({ id, kind: PEOPLE[coll] ?? coll, name });
  return rows.map(({ _key, about, saidBy, ...rest }) => ({
    id: _key,
    ...rest,
    about: about.map(person),
    saidBy: saidBy.map(person),
  }));
}

function boundLimit(limit, fallback = 8) {
  const n = Number.parseInt(limit, 10);
  if (!Number.isFinite(n) || n < 1) {
    return fallback;
  }
  return Math.min(n, LIMITS.recall);
}

/**
 * Facts the persona knows, by text (ArangoSearch BM25) and/or by the people they are about.
 * Without either, the most recently touched facts. Invalidated facts only on request.
 */
async function recall(personaId, opts = {}) {
  await ensureSchema();
  const db = getDb();
  personaHandle(personaId);
  const limit = boundLimit(opts.limit);
  const about = (opts.about ?? []).map(toHandle).slice(0, LIMITS.about);
  const all = opts.includeInvalid === true;
  const query = typeof opts.query === 'string' ? opts.query.trim().slice(0, LIMITS.query) : '';

  let cursor;
  if (query) {
    cursor = await db.query(aql`
      LET tokens = TOKENS(${query}, 'text_en')
      FOR d IN ${db.view(VIEW)}
        SEARCH ANALYZER(d.text IN tokens, 'text_en')
        OPTIONS { waitForSync: true }
        FILTER d.persona == ${personaId} AND (${all} OR d.validTo == null)
        FILTER LENGTH(${about}) == 0 OR LENGTH(
          FOR e IN about FILTER e._from == d._id AND e._to IN ${about} LIMIT 1 RETURN 1) > 0
        SORT BM25(d) DESC, d.updatedAt DESC
        LIMIT ${limit}
        RETURN d._key`);
  } else if (about.length) {
    cursor = await db.query(aql`
      FOR f IN facts
        FILTER f.persona == ${personaId} AND (${all} OR f.validTo == null)
        FILTER LENGTH(
          FOR e IN about FILTER e._from == f._id AND e._to IN ${about} LIMIT 1 RETURN 1) > 0
        SORT f.confidence DESC, f.updatedAt DESC
        LIMIT ${limit}
        RETURN f._key`);
  } else {
    cursor = await db.query(aql`
      FOR f IN facts
        FILTER f.persona == ${personaId} AND (${all} OR f.validTo == null)
        SORT f.updatedAt DESC
        LIMIT ${limit}
        RETURN f._key`);
  }
  return load(await cursor.all());
}

/** Soft by default (invalidated, kept as history); `hard` removes the fact and its edges. */
async function forget(personaId, factId, { hard = false } = {}) {
  await ensureSchema();
  personaHandle(personaId);
  if (!hard) {
    return invalidate(personaId, factId);
  }
  const fact = await ownedFact(personaId, factId);
  if (!fact) {
    return false;
  }
  const db = getDb();
  const id = fact._id;
  for (const name of ['knows', 'about', 'said_by', 'from_episode']) {
    await db.query(aql`
      FOR e IN ${db.collection(name)} FILTER e._from == ${id} OR e._to == ${id}
      REMOVE e IN ${db.collection(name)}`);
  }
  await db.collection('facts').remove(fact._key);
  return true;
}

/** Adds an `about` edge from a fact to a person or another fact. */
async function relate(personaId, factId, aboutId) {
  await ensureSchema();
  personaHandle(personaId);
  const fact = await ownedFact(personaId, factId);
  if (!fact) {
    throw new MemoryError(404, 'fact not found');
  }
  const target = toHandle(aboutId);
  await checkAboutTargets(personaId, [target]);
  if (target === fact._id) {
    throw new MemoryError(400, 'a fact cannot be about itself');
  }
  await link('about', fact._id, target);
  return { factId: fact._key, about: target };
}

function aboutPerson(personaId, personId, opts = {}) {
  return recall(personaId, { ...opts, about: [personId] });
}

/** Everything the persona knows, grouped by the person each fact is about; for the owner's view. */
async function listMemory(personaId, { includeInvalid = false } = {}) {
  await ensureSchema();
  const db = getDb();
  personaHandle(personaId);
  const keys = await (
    await db.query(aql`
      FOR f IN facts
        FILTER f.persona == ${personaId} AND (${includeInvalid} OR f.validTo == null)
        SORT f.updatedAt DESC
        LIMIT ${LIMITS.list}
        RETURN f._key`)
  ).all();
  const facts = await load(keys);
  const groups = new Map();
  for (const fact of facts) {
    const people = fact.about.filter((p) => p.kind !== 'fact');
    for (const person of people.length ? people : [null]) {
      const key = person ? `${person.kind}/${person.id}` : '';
      if (!groups.has(key)) {
        groups.set(key, { person, facts: [] });
      }
      groups.get(key).facts.push(fact);
    }
  }
  return [...groups.values()].sort((a, b) => {
    if (!a.person || !b.person) {
      return a.person ? -1 : 1;
    }
    return String(a.person.name ?? a.person.id).localeCompare(String(b.person.name ?? b.person.id));
  });
}

async function personaOwner(personaId) {
  await ensureSchema();
  const db = getDb();
  const doc = await (
    await db.query(aql`RETURN DOCUMENT('personas', ${checkKey(personaId, 'persona id')})`)
  ).next();
  return doc ? String(doc.owner) : null;
}

function resetSchemaCache() {
  ready = null;
}

module.exports = {
  KINDS,
  LIMITS,
  MemoryError,
  ensureSchema,
  resetSchemaCache,
  normalise,
  toHandle,
  remember,
  recall,
  forget,
  relate,
  aboutPerson,
  listMemory,
  personaOwner,
};
