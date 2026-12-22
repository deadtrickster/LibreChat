const { getDb } = require('./connection');

const KINDS = ['fact', 'preference', 'event', 'relation', 'belief'];
const LIMITS = {
  text: 500,
  about: 8,
  recall: 20,
  query: 200,
  list: 500,
  message: 4000,
  snippet: 200,
  aliases: 16,
  name: 120,
};
const RANK = { rrfK: 60, fanout: 50, hubCap: 50, bonus: 0.01 };
const VIEW = 'memory_search';
const KEY_RE = /^[A-Za-z0-9_\-:.@()+,=;$!*'%]{1,254}$/;
const DOCS = ['facts', 'messages', 'people', 'users', 'personas'];
const EDGES = ['knows', 'about', 'said_by', 'derived_from', 'supersedes', 'knows_person'];
/** The social graph's conversation vertices and membership edges, read for audiences. */
const SOCIAL = [
  ['conversations', false],
  ['member_of', true],
];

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
  const db = await getDb();
  const ignoreDuplicate = (err) => {
    if (err?.errorNum !== 1207) {
      throw err;
    }
  };
  for (const name of DOCS) {
    if (!(await db.collection(name).exists())) {
      await db.createCollection(name).catch(ignoreDuplicate);
    }
  }
  for (const name of EDGES) {
    if (!(await db.collection(name).exists())) {
      await db.createEdgeCollection(name).catch(ignoreDuplicate);
    }
  }
  for (const [name, edge] of SOCIAL) {
    if (!(await db.collection(name).exists())) {
      await (edge ? db.createEdgeCollection(name) : db.createCollection(name)).catch(
        ignoreDuplicate,
      );
    }
  }
  const facts = db.collection('facts');
  await facts.ensureIndex({ type: 'persistent', fields: ['persona', 'norm'] });
  await facts.ensureIndex({ type: 'persistent', fields: ['persona', 'updatedAt'] });
  await db.collection('about').ensureIndex({ type: 'persistent', fields: ['_to', 'persona'] });
  await db
    .collection('people')
    .ensureIndex({ type: 'persistent', fields: ['persona', 'nameNorm'] });
  const view = db.view(VIEW);
  if (!(await view.exists())) {
    const text = { analyzers: ['text_en'] };
    await db
      .createView(VIEW, {
        type: 'arangosearch',
        links: {
          facts: { fields: { text, persona: {} } },
          messages: { fields: { text, seenBy: {} } },
          people: { fields: { name: text, aliases: text, persona: {} } },
        },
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

function checkPersona(personaId) {
  return checkKey(personaId, 'persona id');
}

async function rows(query, bindVars = {}) {
  return (await (await getDb()).query(query, bindVars)).all();
}

async function one(query, bindVars = {}) {
  return (await rows(query, bindVars))[0];
}

const AUDIENCE_AQL = `
  LET conv = DOCUMENT('conversations', @c)
  LET persona = DOCUMENT('personas', @p)
  LET owner = conv != null ? conv.owner : (persona || {}).owner
  LET members = (
    FOR e IN member_of
      FILTER e._to == CONCAT('conversations/', @c) AND STARTS_WITH(e._from, 'users/')
      RETURN PARSE_IDENTIFIER(e._from).key)
  RETURN { owner, humans: UNION_DISTINCT(members, owner == null ? [] : [owner]) }`;

/**
 * Who can read a conversation: its human members and its owner. A conversation the graph does
 * not know (a home chat, anything never shared) is its persona's owner's: only the owner puts a
 * persona in a conversation.
 */
async function audienceOf(personaId, conversationId) {
  const id = conversationId == null ? null : String(conversationId);
  if (id == null || id === '') {
    return null;
  }
  checkPersona(personaId);
  await ensureSchema();
  const row = (await rows(AUDIENCE_AQL, { c: id, p: personaId }))[0];
  return {
    conversationId: id,
    humans: [...new Set((row?.humans ?? []).map(String))].sort(),
    owner: row?.owner == null ? null : String(row.owner),
  };
}

/** The audience as given (null stays null), else the one `conversationId` resolves to. */
async function resolveAudience(personaId, { audience, conversationId } = {}) {
  if (audience !== undefined) {
    return audience
      ? {
          conversationId: audience.conversationId == null ? null : String(audience.conversationId),
          humans: [...new Set((audience.humans ?? []).map(String))],
        }
      : null;
  }
  return conversationId == null ? null : audienceOf(personaId, conversationId);
}

/**
 * Whose call this is. Nothing named (`undefined`) is the owner's own call, ungated; an audience
 * that was named but could not be resolved admits nothing.
 */
async function callAudience(personaId, opts = {}) {
  if (opts.audience === undefined && opts.conversationId === undefined) {
    return undefined;
  }
  return (await resolveAudience(personaId, opts)) ?? { conversationId: null, humans: [] };
}

/**
 * Whether `factIds` are invisible to this call: true from inside a conversation for facts outside
 * its audience. The owner's own call, which names no conversation, sees everything.
 */
async function hiddenFrom(personaId, factIds, opts = {}) {
  const gate = await callAudience(personaId, opts);
  return Boolean(gate) && !(await admitted(personaId, factIds, gate)).length;
}

/** A user id as a scope key: encoded, so a comma in an id cannot split the list. */
const scopeKey = (id) => encodeURIComponent(String(id));
const scopeKeys = (humans) => [...new Set(humans.map(scopeKey))].sort();

/** `private:<humans>`, `conv:<id>` when no human is known, null when neither is. */
function scopeOfAudience(audience) {
  if (!audience) {
    return null;
  }
  const humans = scopeKeys(audience.humans ?? []);
  if (humans.length) {
    return `private:${humans.join(',')}`;
  }
  return audience.conversationId ? `conv:${audience.conversationId}` : null;
}

/** True when everyone in `audience` is inside `scope`: the write-side twin of the recall filter. */
function covers(scope, audience) {
  if (!scope || !audience) {
    return false;
  }
  const humans = scopeKeys(audience.humans ?? []);
  if (scope.startsWith('private:')) {
    const allowed = scope.slice('private:'.length).split(',');
    return humans.length > 0 && humans.every((id) => allowed.includes(id));
  }
  return (
    scope.startsWith('conv:') &&
    scope.slice('conv:'.length) === String(audience.conversationId ?? '')
  );
}

/** True when nobody in `present` is outside `audience`. */
function withinAudience(present, audience) {
  const here = (present?.humans ?? []).map(String);
  const there = (audience?.humans ?? []).map(String);
  return here.length > 0 && here.every((id) => there.includes(id));
}

/** The user behind a speaker reference: a persona, a third party or nobody owns nothing. */
function userId(ref) {
  if (ref == null) {
    return null;
  }
  if (typeof ref === 'object') {
    return ref.kind === 'user' && ref.id != null ? String(ref.id) : null;
  }
  return String(ref);
}

const presentOf = (audience) =>
  (audience?.humans ?? []).map((id) => ({ id: String(id), key: scopeKey(id) }));
const audienceBind = (audience) => ({
  present: presentOf(audience),
  conversationId: audience?.conversationId ?? null,
});

function iso(value, fallback) {
  if (value == null || value === '') {
    return fallback;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new MemoryError(400, 'invalid date');
  }
  return date.toISOString();
}

function clamp(value, min, max, fallback) {
  if (value == null || value === '') {
    return fallback;
  }
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/**
 * A person reference as a `people/<key>` handle. Humans and personas are one vertex each
 * across conversations (`user:<id>`, `persona:<id>`); third parties are per persona.
 */
function personRef(ref) {
  if (ref && typeof ref === 'object') {
    if (ref.kind === 'user' || ref.kind === 'persona') {
      const id = checkKey(String(ref.id), 'id');
      return {
        handle: `people/${ref.kind}:${id}`,
        seed: { kind: ref.kind === 'user' ? 'human' : 'persona', id, name: ref.name },
      };
    }
    if (ref.kind === 'third_party' && ref.id) {
      return { handle: `people/${checkKey(String(ref.id), 'id')}` };
    }
    throw new MemoryError(400, 'invalid person');
  }
  if (typeof ref !== 'string') {
    throw new MemoryError(400, 'invalid person');
  }
  const slash = ref.indexOf('/');
  if (slash < 0) {
    return personRef({ kind: 'user', id: ref });
  }
  const coll = ref.slice(0, slash);
  const key = ref.slice(slash + 1);
  if (coll === 'users') {
    return personRef({ kind: 'user', id: key });
  }
  if (coll === 'personas') {
    return personRef({ kind: 'persona', id: key });
  }
  if (coll === 'people') {
    return { handle: `people/${checkKey(key, 'id')}` };
  }
  throw new MemoryError(400, 'invalid person');
}

/** Creates or refreshes the vertices behind person references; returns their handles. */
async function ensurePeople(refs) {
  const handles = [];
  for (const ref of refs) {
    const { handle, seed } = personRef(ref);
    if (seed) {
      await (
        await getDb()
      ).query(
        `LET src = DOCUMENT(@source, @id)
         LET found = @name || src.name || src.username || null
         UPSERT { _key: @key }
         INSERT { _key: @key, kind: @kind, refId: @id, name: found,
                  nameNorm: LOWER(found || ''), aliases: [], aliasesNorm: [],
                  createdAt: DATE_ISO8601(DATE_NOW()) }
         UPDATE { name: found == null ? OLD.name : found,
                  nameNorm: found == null ? OLD.nameNorm : LOWER(found) }
         IN people`,
        {
          source: seed.kind === 'human' ? 'users' : 'personas',
          id: seed.id,
          name: seed.name ?? null,
          key: handle.slice('people/'.length),
          kind: seed.kind,
        },
      );
    } else if (!(await one('RETURN DOCUMENT(@h) != null', { h: handle }))) {
      throw new MemoryError(404, 'person not found');
    }
    handles.push(handle);
  }
  return [...new Set(handles)];
}

/**
 * Finds or creates a third party (someone outside the chat) this persona knows by name.
 * Exact name/alias match first; then BM25 candidates, each confirmed by `confirm` (an LLM
 * yes/no) when given; otherwise a new vertex.
 */
async function resolveThirdParty(personaId, name, { confirm, create = true } = {}) {
  checkPersona(personaId);
  const clean = String(name ?? '')
    .trim()
    .slice(0, LIMITS.name);
  if (!clean) {
    throw new MemoryError(400, 'name is required');
  }
  await ensureSchema();
  const lower = clean.toLowerCase();
  const exact = await one(
    `FOR p IN people FILTER p.persona == @p AND p.kind == 'third_party'
       FILTER p.nameNorm == @n OR @n IN p.aliasesNorm LIMIT 1 RETURN p`,
    { p: personaId, n: lower },
  );
  if (exact) {
    return { handle: exact._id, created: false };
  }
  if (confirm) {
    const candidates = await rows(
      `FOR d IN ${VIEW}
         SEARCH ANALYZER(d.name IN TOKENS(@q, 'text_en') OR d.aliases IN TOKENS(@q, 'text_en'),
                         'text_en') AND d.persona == @p
         OPTIONS { waitForSync: true }
         SORT BM25(d) DESC LIMIT 3 RETURN d`,
      { q: clean, p: personaId },
    );
    for (const candidate of candidates) {
      if (await confirm({ name: candidate.name, aliases: candidate.aliases ?? [] }, clean)) {
        await (await getDb()).collection('people').update(candidate._key, {
          aliases: [...new Set([...(candidate.aliases ?? []), clean])].slice(0, LIMITS.aliases),
          aliasesNorm: [...new Set([...(candidate.aliasesNorm ?? []), lower])].slice(
            0,
            LIMITS.aliases,
          ),
        });
        return { handle: candidate._id, created: false };
      }
    }
  }
  if (!create) {
    return null;
  }
  const meta = await (await getDb()).collection('people').save({
    kind: 'third_party',
    persona: personaId,
    name: clean,
    nameNorm: lower,
    aliases: [],
    aliasesNorm: [],
    createdAt: new Date().toISOString(),
  });
  return { handle: meta._id, created: true };
}

/** Stores a message the persona saw: the episodic layer facts derive from, with its audience. */
async function observeMessage(personaId, msg = {}) {
  checkPersona(personaId);
  await ensureSchema();
  const key = checkKey(String(msg.messageId ?? ''), 'message id');
  const audience = await resolveAudience(personaId, {
    audience: msg.audience,
    conversationId: msg.conversationId,
  });
  const [speaker] = msg.speaker ? await ensurePeople([msg.speaker]) : [null];
  await (
    await getDb()
  ).query(
    `UPSERT { _key: @key }
     INSERT { _key: @key, conversationId: @conv, speaker: @speaker, text: @text, at: @at,
              seenBy: [@p], owner: @owner, scope: @scope }
     UPDATE { seenBy: UNION_DISTINCT(OLD.seenBy || [], [@p]),
              text: @text != '' ? @text : OLD.text,
              speaker: OLD.speaker || @speaker }
     IN messages`,
    {
      key,
      p: personaId,
      conv: msg.conversationId ?? null,
      speaker,
      text: typeof msg.text === 'string' ? msg.text.slice(0, LIMITS.message) : '',
      at: iso(msg.at, new Date().toISOString()),
      owner: userId(msg.speaker),
      scope: scopeOfAudience(audience),
    },
  );
  return `messages/${key}`;
}

async function ownedFact(personaId, factId) {
  return one('FOR f IN facts FILTER f._key == @k AND f.persona == @p RETURN f', {
    k: checkKey(String(factId ?? ''), 'fact id'),
    p: personaId,
  });
}

async function link(collection, from, to, extra = {}) {
  await (
    await getDb()
  ).query(
    `UPSERT { _from: @from, _to: @to }
     INSERT MERGE(@extra, { _from: @from, _to: @to, createdAt: DATE_ISO8601(DATE_NOW()) })
     UPDATE {} IN @@coll`,
    { from, to, extra, '@coll': collection },
  );
}

/** About targets: people (created as needed) or facts the persona owns. */
async function aboutHandles(personaId, refs) {
  const people = [];
  const facts = [];
  for (const ref of refs.slice(0, LIMITS.about)) {
    if (typeof ref === 'string' && ref.startsWith('facts/')) {
      if (!(await ownedFact(personaId, ref.slice(6)))) {
        throw new MemoryError(404, 'fact not found');
      }
      facts.push(ref);
    } else {
      people.push(ref);
    }
  }
  return [...(await ensurePeople(people)), ...facts];
}

const VALID_NOW = (f) =>
  `(${f}.expiredAt == null AND (${f}.validTo == null OR ${f}.validTo > DATE_ISO8601(DATE_NOW())))`;

/**
 * A new fact replaces an old one only if the same person stated both, or the new speaker is
 * who the old fact is about. Otherwise both stay and recall shows who said what.
 */
async function maySupersede(oldFact, saidBy) {
  const old = await one(
    `RETURN {
       saidBy: (FOR e IN said_by FILTER e._from == @f RETURN e._to),
       about: (FOR e IN about FILTER e._from == @f RETURN e._to) }`,
    { f: oldFact._id },
  );
  if (!old.saidBy.length) {
    return true;
  }
  return saidBy != null && (old.saidBy.includes(saidBy) || old.about.includes(saidBy));
}

/**
 * Stores a fact the persona knows, scoped to whoever could read the conversation it came from
 * (`audience`, or `conversationId` / `source.conversationId`, resolves it). A still-valid fact with
 * the same text is reused, its scope never widened; `supersedes` expires the old fact when the
 * speaker rule allows and this audience may see it.
 */
async function remember(personaId, spec = {}) {
  checkPersona(personaId);
  await ensureSchema();
  const db = await getDb();
  if (typeof spec.text !== 'string' || !spec.text.trim()) {
    throw new MemoryError(400, 'text is required');
  }
  const text = spec.text.trim().slice(0, LIMITS.text);
  const kind = KINDS.includes(spec.kind) ? spec.kind : 'fact';
  const source = spec.source ?? {};
  const audience = await resolveAudience(personaId, {
    audience: spec.audience,
    conversationId: spec.conversationId ?? source.conversationId,
  });
  const about = await aboutHandles(personaId, spec.about ?? []);
  const [saidBy] = spec.saidBy ? await ensurePeople([spec.saidBy]) : [null];
  const confidence = clamp(spec.confidence, 0, 1, 0.7);
  const importance = Math.round(clamp(spec.importance, 1, 10, 5));
  const norm = normalise(text);
  const now = new Date().toISOString();

  let messageHandle = null;
  if (source.messageId) {
    messageHandle = await observeMessage(personaId, {
      messageId: source.messageId,
      conversationId: source.conversationId,
      text: source.text,
      speaker: source.speaker,
      at: source.at,
      audience,
    });
  }

  const existing = await one(
    `FOR f IN facts FILTER f.persona == @p AND f.norm == @n AND ${VALID_NOW('f')}
     LIMIT 1 RETURN f`,
    { p: personaId, n: norm },
  );
  const old = spec.supersedes ? await ownedFact(personaId, spec.supersedes) : null;
  /* From inside a conversation a fact outside its audience does not exist. */
  if (
    spec.supersedes &&
    (!old ||
      (await hiddenFrom(personaId, [old._id], {
        audience: spec.audience,
        conversationId: spec.conversationId,
      })))
  ) {
    throw new MemoryError(404, 'fact not found');
  }

  let factKey;
  if (existing) {
    factKey = existing._key;
    await db.collection('facts').update(factKey, {
      updatedAt: now,
      confidence: Math.max(existing.confidence ?? 0, confidence),
      importance: Math.max(existing.importance ?? 0, importance),
    });
  } else {
    const meta = await db.collection('facts').save({
      persona: personaId,
      text,
      norm,
      kind,
      confidence,
      importance,
      accessCount: 0,
      lastAccessed: null,
      createdAt: now,
      updatedAt: now,
      expiredAt: null,
      validFrom: iso(spec.validFrom, iso(source.at, now)),
      validTo: iso(spec.validTo, null),
      owner: userId(spec.owner) ?? userId(source.speaker),
      scope: scopeOfAudience(audience),
      source: {
        conversationId: source.conversationId ?? null,
        messageId: source.messageId ?? null,
      },
    });
    factKey = meta._key;
    await link('knows', `personas/${personaId}`, meta._id);
  }
  const factHandle = `facts/${factKey}`;
  for (const target of about) {
    if (target !== factHandle) {
      await link('about', factHandle, target, { persona: personaId });
    }
  }
  if (saidBy) {
    await link('said_by', factHandle, saidBy, { at: now });
  }
  /* A repeat said to a wider audience than the fact's scope would carry its snippet along. */
  if (messageHandle && (!existing || covers(existing.scope, audience))) {
    await link('derived_from', factHandle, messageHandle);
  }

  let superseded = false;
  if (old && old._key !== factKey && (await maySupersede(old, saidBy))) {
    const fact = await db.collection('facts').document(factKey);
    await db.collection('facts').update(old._key, {
      expiredAt: now,
      validTo: old.validTo ?? fact.validFrom,
    });
    await link('supersedes', factHandle, old._id);
    superseded = true;
  }
  return { factId: factKey, deduped: Boolean(existing), superseded };
}

/** `outdated` (default): the fact stops being valid now, history keeps it. `delete`: gone. */
async function forget(personaId, factId, opts = {}) {
  checkPersona(personaId);
  await ensureSchema();
  const mode = opts.hard === true ? 'delete' : (opts.mode ?? 'outdated');
  const fact = await ownedFact(personaId, factId);
  /* From inside a conversation a fact outside its audience does not exist. */
  if (!fact || (await hiddenFrom(personaId, [fact._id], opts))) {
    return false;
  }
  const db = await getDb();
  if (mode !== 'delete') {
    const now = new Date().toISOString();
    await db.collection('facts').update(fact._key, { validTo: now, updatedAt: now });
    return true;
  }
  for (const name of EDGES) {
    await db.query('FOR e IN @@c FILTER e._from == @f OR e._to == @f REMOVE e IN @@c', {
      '@c': name,
      f: fact._id,
    });
  }
  await db.collection('facts').remove(fact._key);
  return true;
}

/** Adds an `about` edge from a fact to a person or another fact. */
async function relate(personaId, factId, aboutRef) {
  checkPersona(personaId);
  await ensureSchema();
  const fact = await ownedFact(personaId, factId);
  if (!fact) {
    throw new MemoryError(404, 'fact not found');
  }
  const [target] = await aboutHandles(personaId, [aboutRef]);
  if (target === fact._id) {
    throw new MemoryError(400, 'a fact cannot be about itself');
  }
  await link('about', fact._id, target, { persona: personaId });
  return { factId: fact._key, about: target };
}

/** Per-persona summary of a person, written by a reflection job or the owner. */
async function setPersonSummary(personaId, ref, summary) {
  checkPersona(personaId);
  await ensureSchema();
  const [handle] = await ensurePeople([ref]);
  await (
    await getDb()
  ).query(
    `UPSERT { _from: @from, _to: @to }
     INSERT { _from: @from, _to: @to, summary: @s, updatedAt: DATE_ISO8601(DATE_NOW()) }
     UPDATE { summary: @s, updatedAt: DATE_ISO8601(DATE_NOW()) } IN knows_person`,
    {
      from: `personas/${personaId}`,
      to: handle,
      s: String(summary ?? '').slice(0, LIMITS.message),
    },
  );
  return handle;
}

const VALID = (f) => `(@history OR ${VALID_NOW(f)})`;
const FACT_ABOUT = (f) => `(LENGTH(@about) == 0 OR LENGTH(
  FOR ab IN about FILTER ab._from == ${f}._id AND ab._to IN @about LIMIT 1 RETURN 1) > 0)`;
const FACT_OK = (f) => `(${f}.persona == @p AND ${VALID(f)} AND ${FACT_ABOUT(f)})`;
const MESSAGE_OK = (m) =>
  `(@messages AND @p IN ${m}.seenBy AND (LENGTH(@about) == 0 OR ${m}.speaker IN @about))`;

const PRELUDE = `
LET personaOwner = (DOCUMENT('personas', @p) || {}).owner
LET presentKeys = (FOR h IN @present RETURN h.key)`;
const scoped = (d, kind) => `(${d}.scope != null AND STARTS_WITH(${d}.scope, '${kind}:'))`;
const sourceOf = (d) =>
  `(${d}.source != null ? ${d}.source.conversationId : ${d}.sourceConversationId)`;

const ownerOf = (d, source) => {
  const conversation = `DOCUMENT('conversations', ${source})`;
  return `(${d}.owner != null ? ${d}.owner : ((${source} != null AND ${conversation} != null)
    ? ${conversation}.owner : personaOwner))`;
};

/**
 * Whether a fact or message may be recalled to @present inside @conversationId: `private:` needs
 * every present human in it, `conv:` the same conversation, anything else (no scope yet, `family`,
 * unknown) its owner alone, or one human at most when no owner can be found.
 */
const ADMIT = (d, source) => {
  const owner = ownerOf(d, source);
  return `(
  (${scoped(d, 'private')} AND LENGTH(@present) > 0 AND LENGTH(@present) == LENGTH(
    INTERSECTION(presentKeys, SPLIT(SUBSTRING(${d}.scope, 8), ','))))
  OR (${scoped(d, 'conv')} AND @conversationId != null AND @conversationId == SUBSTRING(${d}.scope, 5))
  OR (NOT ${scoped(d, 'private')} AND NOT ${scoped(d, 'conv')} AND LENGTH(@present) == 1
    AND (${owner} == null OR ${owner} == @present[0].id)))`;
};
const ADMIT_FACT = (d) => ADMIT(d, sourceOf(d));

/** The ids in `ids` that `audience` may be told about, by the recall filter. */
async function admitted(personaId, ids, audience) {
  if (!ids.length || !audience) {
    return [];
  }
  return rows(
    `${PRELUDE}
     FOR id IN @ids
       LET d = DOCUMENT(id)
       FILTER d != null AND ${ADMIT('d', `(IS_SAME_COLLECTION('facts', d) ? ${sourceOf('d')} : d.conversationId)`)}
       RETURN id`,
    { p: personaId, ids, ...audienceBind(audience) },
  );
}

/**
 * One query: BM25 over facts and messages, fused by reciprocal rank (k=60) with a graph walk
 * from the people present and the text hits that never passes through hubs over `hubCap`. Every
 * fact and message passes the audience filter on its way in.
 */
const RECALL_AQL = `${PRELUDE}
LET now = DATE_ISO8601(DATE_NOW())
LET tokens = @query == '' ? [] : TOKENS(@query, 'text_en')
LET textHits = LENGTH(tokens) == 0 ? [] : (
  FOR d IN ${VIEW}
    SEARCH ANALYZER(d.text IN tokens, 'text_en') AND (d.persona == @p OR d.seenBy == @p)
    OPTIONS { waitForSync: true }
    LET full = DOCUMENT(d._id)
    FILTER IS_SAME_COLLECTION('facts', d)
      ? (${FACT_OK('full')} AND ${ADMIT_FACT('full')})
      : (${MESSAGE_OK('d')} AND ${ADMIT('full', 'full.conversationId')})
    SORT BM25(d) DESC
    LIMIT @fanout
    RETURN d._id)
LET peopleHits = LENGTH(tokens) == 0 ? [] : (
  FOR d IN ${VIEW}
    SEARCH ANALYZER(d.name IN tokens OR d.aliases IN tokens, 'text_en')
    OPTIONS { waitForSync: true }
    FILTER IS_SAME_COLLECTION('people', d) AND (d.persona == null OR d.persona == @p)
    SORT BM25(d) DESC
    LIMIT 5
    RETURN d._id)
LET seeds = UNION_DISTINCT(@seeds, @query == '' ? @about : [], peopleHits)
LET hop1 = (
  FOR s IN seeds
    FOR f IN (
      FOR e IN about FILTER e._to == s AND e.persona == @p
        LET f = DOCUMENT(e._from)
        FILTER ${FACT_OK('f')} AND ${ADMIT_FACT('f')}
        SORT f.importance DESC, f.updatedAt DESC
        LIMIT @hubCap
        RETURN f)
      RETURN f)
LET topFacts = (FOR id IN textHits FILTER STARTS_WITH(id, 'facts/') LIMIT 10 RETURN id)
LET hop2 = (
  FOR fid IN topFacts
    FOR e IN about FILTER e._from == fid
      LET degree = LENGTH(
        FOR x IN about FILTER x._to == e._to AND x.persona == @p LIMIT @hubCapPlus RETURN 1)
      FILTER degree <= @hubCap
      FOR e2 IN about FILTER e2._to == e._to AND e2.persona == @p AND e2._from != fid
        LET f = DOCUMENT(e2._from)
        FILTER ${FACT_OK('f')} AND ${ADMIT_FACT('f')}
        RETURN f)
LET recent = (LENGTH(tokens) == 0 AND LENGTH(seeds) == 0) ? (
  FOR f IN facts FILTER ${FACT_OK('f')} AND ${ADMIT_FACT('f')} SORT f.updatedAt DESC LIMIT @fanout RETURN f) : []
LET walked = (
  FOR f IN UNION(hop1, hop2, recent, [])
    COLLECT id = f._id INTO g
    LET doc = FIRST(g).f
    SORT doc.importance DESC, doc.updatedAt DESC
    LIMIT @fanout
    RETURN id)
LET graphHits = APPEND(topFacts, walked, true)
FOR id IN UNION_DISTINCT(textHits, graphHits)
  LET d = DOCUMENT(id)
  LET r1 = POSITION(textHits, id, true)
  LET r2 = POSITION(graphHits, id, true)
  LET rrf = (r1 >= 0 ? 1 / (@k + r1 + 1) : 0) + (r2 >= 0 ? 1 / (@k + r2 + 1) : 0)
  LET age = DATE_DIFF(d.lastAccessed || d.updatedAt || d.at || now, now, 'd', true)
  LET importance = IS_SAME_COLLECTION('facts', d) ? (d.importance || 5) / 10 : 0.3
  LET access = MIN([d.accessCount || 0, 10]) / 10
  LET score = rrf + @bonus * (0.5 * importance + 0.35 / (1 + age / 30) + 0.15 * access)
  SORT score DESC
  LIMIT @limit
  RETURN id`;

function boundLimit(limit, fallback = 8) {
  const n = Number.parseInt(limit, 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, LIMITS.recall) : fallback;
}

const PERSON_AQL = (h) => `FIRST(
  LET v = DOCUMENT(${h})
  RETURN { handle: ${h}, kind: v.kind, refId: v.refId, name: v.name })`;

function person(p) {
  if (!p) {
    return null;
  }
  const key = p.handle.split('/')[1];
  if (p.kind === 'fact' || p.kind === 'third_party') {
    return { id: key, kind: p.kind, name: p.name ?? null };
  }
  return { id: p.refId, kind: p.kind === 'human' ? 'user' : p.kind, name: p.name ?? null };
}

/** Facts and messages by id, in order, with people, dates and a source snippet. */
async function load(ids) {
  if (!ids.length) {
    return [];
  }
  const out = await rows(
    `FOR id IN @ids
       LET d = DOCUMENT(id)
       FILTER d != null
       RETURN IS_SAME_COLLECTION('facts', d) ? {
         type: 'fact', id: d._key, text: d.text, kind: d.kind, confidence: d.confidence,
         importance: d.importance, createdAt: d.createdAt,
         updatedAt: d.updatedAt, validFrom: d.validFrom, validTo: d.validTo,
         expiredAt: d.expiredAt, accessCount: d.accessCount, owner: d.owner, scope: d.scope,
         about: (FOR e IN about FILTER e._from == d._id
           RETURN IS_SAME_COLLECTION('facts', e._to)
             ? { handle: e._to, kind: 'fact', name: DOCUMENT(e._to).text }
             : ${PERSON_AQL('e._to')}),
         saidBy: (FOR e IN said_by FILTER e._from == d._id RETURN ${PERSON_AQL('e._to')}),
         supersedes: (FOR e IN supersedes FILTER e._from == d._id
           RETURN PARSE_IDENTIFIER(e._to).key),
         source: FIRST(FOR e IN derived_from FILTER e._from == d._id
           LET m = DOCUMENT(e._to)
           RETURN { messageId: m._key, conversationId: m.conversationId, at: m.at,
                    snippet: SUBSTRING(m.text, 0, @snippet) })
       } : {
         type: 'message', id: d._key, text: SUBSTRING(d.text, 0, @snippet),
         conversationId: d.conversationId, at: d.at,
         speaker: d.speaker == null ? null : ${PERSON_AQL('d.speaker')}
       }`,
    { ids, snippet: LIMITS.snippet },
  );
  return out.map((entry) =>
    entry.type === 'fact'
      ? {
          ...entry,
          about: entry.about.map(person),
          saidBy: entry.saidBy.map(person),
          source: entry.source ?? null,
        }
      : { ...entry, speaker: person(entry.speaker) },
  );
}

/** With no conversation named, the persona's owner is the one reading. */
async function ownerAudience(personaId) {
  const owner = await personaOwner(personaId);
  return { conversationId: null, humans: owner == null ? [] : [owner] };
}

/**
 * Facts, and unless `messages: false` raw messages, the persona remembers. `conversationId`
 * (or a resolved `audience`) is whose ears this is: only what everyone there may hear comes back.
 * opts: query; about [person refs, strict filter]; present [person refs, graph seeds only];
 * history (include expired/outdated facts); limit; touch (false: do not count as an access).
 */
async function recall(personaId, opts = {}) {
  checkPersona(personaId);
  await ensureSchema();
  const about = (opts.about ?? []).slice(0, LIMITS.about).map((ref) => personRef(ref).handle);
  const seeds = (opts.present ?? []).slice(0, 32).map((ref) => personRef(ref).handle);
  const audience = (await resolveAudience(personaId, opts)) ?? (await ownerAudience(personaId));
  const ids = await rows(RECALL_AQL, {
    p: personaId,
    ...audienceBind(audience),
    query: typeof opts.query === 'string' ? opts.query.trim().slice(0, LIMITS.query) : '',
    about,
    seeds,
    history: opts.history === true || opts.includeInvalid === true,
    messages: opts.messages !== false && about.length === 0,
    fanout: RANK.fanout,
    hubCap: RANK.hubCap,
    hubCapPlus: RANK.hubCap + 1,
    k: RANK.rrfK,
    bonus: RANK.bonus,
    limit: boundLimit(opts.limit),
  });
  const entries = await load(ids);
  const factKeys = entries.filter((e) => e.type === 'fact').map((e) => e.id);
  if (factKeys.length && opts.touch !== false) {
    await (
      await getDb()
    ).query(
      `FOR k IN @keys
         LET f = DOCUMENT('facts', k)
         UPDATE f WITH { accessCount: (f.accessCount || 0) + 1,
                         lastAccessed: DATE_ISO8601(DATE_NOW()) } IN facts`,
      { keys: factKeys },
    );
  }
  return entries;
}

/** Facts about one person (no messages). */
function aboutPerson(personaId, ref, opts = {}) {
  return recall(personaId, { ...opts, about: [ref], messages: false });
}

/** A person as this persona knows them: the vertex, its per-persona summary, top facts. */
async function personProfile(personaId, ref, opts = {}) {
  checkPersona(personaId);
  await ensureSchema();
  const { handle } = personRef(ref);
  const profile = await one(
    `LET v = DOCUMENT(@h)
     RETURN v == null ? null : {
       kind: v.kind, refId: v.refId, key: v._key, name: v.name, owner: v.persona,
       summary: FIRST(FOR e IN knows_person FILTER e._from == @from AND e._to == @h
         RETURN e.summary) }`,
    { h: handle, from: `personas/${personaId}` },
  );
  if (!profile || (profile.kind === 'third_party' && profile.owner !== personaId)) {
    return null;
  }
  return {
    person: person({ handle, kind: profile.kind, refId: profile.refId, name: profile.name }),
    summary: profile.summary ?? null,
    facts: await aboutPerson(personaId, ref, opts),
  };
}

/** Per-persona summaries for several people: { 'user:<id>' | 'persona:<id>' | key: text }. */
async function personSummaries(personaId, refs) {
  checkPersona(personaId);
  await ensureSchema();
  const handles = refs.map((ref) => personRef(ref).handle);
  const list = await rows(
    `FOR e IN knows_person FILTER e._from == @from AND e._to IN @h
     RETURN [PARSE_IDENTIFIER(e._to).key, e.summary]`,
    { from: `personas/${personaId}`, h: handles },
  );
  return Object.fromEntries(list);
}

/** Everything the persona knows, grouped by the person each fact is about; the owner's view. */
async function listMemory(personaId, { includeInvalid = false } = {}) {
  checkPersona(personaId);
  await ensureSchema();
  const ids = await rows(
    `FOR f IN facts FILTER f.persona == @p AND (@all OR ${VALID_NOW('f')})
     SORT f.updatedAt DESC LIMIT @n RETURN f._id`,
    { p: personaId, all: includeInvalid, n: LIMITS.list },
  );
  const facts = await load(ids);
  const groups = new Map();
  for (const fact of facts) {
    const people = fact.about.filter((p) => p.kind !== 'fact');
    for (const who of people.length ? people : [null]) {
      const key = who ? `${who.kind}/${who.id}` : '';
      if (!groups.has(key)) {
        groups.set(key, { person: who, facts: [] });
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

/** Drops everything a deleted persona knew: facts, their edges, summaries, third parties. */
async function forgetPersona(personaId) {
  checkPersona(personaId);
  await ensureSchema();
  const db = await getDb();
  const ids = await rows('FOR f IN facts FILTER f.persona == @p RETURN f._id', { p: personaId });
  for (const name of EDGES) {
    await db.query('FOR e IN @@c FILTER e._from IN @ids OR e._to IN @ids REMOVE e IN @@c', {
      '@c': name,
      ids: [...ids, `personas/${personaId}`],
    });
  }
  await db.query('FOR f IN facts FILTER f.persona == @p REMOVE f IN facts', { p: personaId });
  await db.query(
    "FOR x IN people FILTER x.persona == @p AND x.kind == 'third_party' REMOVE x IN people",
    { p: personaId },
  );
  await db.query(
    `FOR m IN messages FILTER @p IN m.seenBy
       LET rest = REMOVE_VALUE(m.seenBy, @p)
       FILTER LENGTH(rest) == 0 REMOVE m IN messages`,
    { p: personaId },
  );
  await db.query(
    'FOR m IN messages FILTER @p IN m.seenBy UPDATE m WITH { seenBy: REMOVE_VALUE(m.seenBy, @p) } IN messages',
    { p: personaId },
  );
  return ids.length;
}

async function personaOwner(personaId) {
  await ensureSchema();
  const doc = await one("RETURN DOCUMENT('personas', @k)", {
    k: checkKey(String(personaId ?? ''), 'persona id'),
  });
  return doc && doc.owner != null ? String(doc.owner) : null;
}

function resetSchemaCache() {
  ready = null;
}

module.exports = {
  KINDS,
  LIMITS,
  RANK,
  MemoryError,
  ensureSchema,
  resetSchemaCache,
  normalise,
  personRef,
  ensurePeople,
  resolveThirdParty,
  observeMessage,
  remember,
  recall,
  forget,
  relate,
  aboutPerson,
  personProfile,
  setPersonSummary,
  personSummaries,
  listMemory,
  forgetPersona,
  personaOwner,
  audienceOf,
  scopeOfAudience,
  withinAudience,
  userId,
  rows,
};
