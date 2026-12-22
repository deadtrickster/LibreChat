const store = require('./store');
const { getDb } = require('./connection');

const BATCH = 500;

/**
 * Facts written before scopes, with what the graph knows of where they were said: the source
 * conversation (the fact's own fields, else its first source message), who said it, and who was
 * a member when the fact was stored. With no conversation, the audience is the owner alone.
 */
const FACT_PLAN = `
  FOR f IN facts
    FILTER f.scope == null AND (@p == null OR f.persona == @p)
    LET persona = DOCUMENT('personas', f.persona)
    LET derived = FIRST(
      FOR e IN derived_from FILTER e._from == f._id SORT e._to LIMIT 1 RETURN DOCUMENT(e._to))
    LET conversationId = f.source != null ? f.source.conversationId
      : f.sourceConversationId != null ? f.sourceConversationId
      : derived != null ? derived.conversationId : null
    LET conv = conversationId == null ? null : DOCUMENT('conversations', conversationId)
    LET speaker = derived != null AND derived.conversationId == conversationId
      ? DOCUMENT(derived.speaker) : null
    LET saidBy = speaker != null AND speaker.kind == 'human' ? speaker.refId : null
    LET owner = conv != null AND conv.owner != null ? conv.owner : (persona || {}).owner
    LET own = saidBy != null ? saidBy : f.owner != null ? f.owner : owner
    RETURN {
      key: f._key,
      conversationId,
      messageId: f.source != null
        ? (f.source.messageId != null ? f.source.messageId : null)
        : f.sourceMessageId,
      owner: own,
      humans: conv == null ? (own == null ? [] : [own]) : UNION_DISTINCT(
        (
          FOR e IN member_of
            FILTER e._to == conv._id AND STARTS_WITH(e._from, 'users/')
              AND (e.at == null OR DATE_TIMESTAMP(e.at) <= DATE_TIMESTAMP(f.createdAt))
            RETURN PARSE_IDENTIFIER(e._from).key),
        conv.owner == null ? [] : [conv.owner])
    }`;

/** The same for raw messages a persona saw: the conversation, the speaker, the members then. */
const MESSAGE_PLAN = `
  FOR m IN messages
    FILTER m.scope == null AND (@p == null OR @p IN m.seenBy)
    LET conv = m.conversationId == null ? null : DOCUMENT('conversations', m.conversationId)
    LET persona = FIRST(
      FOR p IN m.seenBy FILTER p != null SORT p LIMIT 1 RETURN DOCUMENT('personas', p))
    LET speaker = m.speaker == null ? null : DOCUMENT(m.speaker)
    LET saidBy = speaker != null AND speaker.kind == 'human' ? speaker.refId : null
    LET owner = conv != null AND conv.owner != null ? conv.owner : (persona || {}).owner
    LET own = saidBy != null ? saidBy : m.owner != null ? m.owner : owner
    RETURN {
      key: m._key,
      conversationId: m.conversationId != null ? m.conversationId : null,
      messageId: m._key,
      owner: own,
      humans: conv == null ? (own == null ? [] : [own]) : UNION_DISTINCT(
        (
          FOR e IN member_of
            FILTER e._to == conv._id AND STARTS_WITH(e._from, 'users/')
              AND (e.at == null OR DATE_TIMESTAMP(e.at) <= DATE_TIMESTAMP(m.at))
            RETURN PARSE_IDENTIFIER(e._from).key),
        conv.owner == null ? [] : [conv.owner])
    }`;

/** How many rows each plan would give which kind of scope. */
function tally(rows) {
  const counts = { privateOne: 0, privateMany: 0, conv: 0, ownerOnly: 0 };
  for (const row of rows) {
    if (row.scope == null) {
      counts.ownerOnly += 1;
    } else if (!row.scope.startsWith('private:')) {
      counts.conv += 1;
    } else if (row.scope.includes(',')) {
      counts.privateMany += 1;
    } else {
      counts.privateOne += 1;
    }
  }
  return counts;
}

async function apply(collection, rows) {
  const db = await getDb();
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH).map((row) => {
      const patch = { owner: row.owner };
      if (row.scope != null) {
        patch.scope = row.scope;
      }
      if (row.conversationId != null) {
        patch.source = { conversationId: row.conversationId, messageId: row.messageId ?? null };
      }
      return { key: row.key, patch };
    });
    await db.query('FOR row IN @rows UPDATE row.key WITH row.patch IN @@collection', {
      rows: batch,
      '@collection': collection,
    });
  }
  return rows.length;
}

async function survey(collection, personaId) {
  const db = await getDb();
  const rows = await (await db.query(planOf(collection), { p: personaId ?? null })).all();
  for (const row of rows) {
    row.scope = store.scopeOfAudience(row);
  }
  const totals = await (
    await db.query(
      `RETURN {
         total: LENGTH(FOR d IN @@collection FILTER @p == null OR d.persona == @p OR @p IN (d.seenBy || []) RETURN 1),
         alreadyScoped: LENGTH(FOR d IN @@collection
           FILTER d.scope != null AND (@p == null OR d.persona == @p OR @p IN (d.seenBy || [])) RETURN 1) }`,
      { p: personaId ?? null, '@collection': collection },
    )
  ).all();
  return { rows, total: totals[0] };
}

const planOf = (collection) => (collection === 'messages' ? MESSAGE_PLAN : FACT_PLAN);

/**
 * Gives facts and messages written before scopes their audience, from the membership of their
 * source conversation at the time: what the owner-alone rule infers, written down. One with a
 * conversation but no human gets `conv:<id>`; with no owner at all it stays unscoped. Dry run by
 * default: counts only, nothing written.
 */
async function backfillScope({ dryRun = true, personaId = null } = {}) {
  await store.ensureSchema();
  const result = { dryRun };
  for (const collection of ['facts', 'messages']) {
    const { rows, total } = await survey(collection, personaId);
    result[collection] = {
      total: total.total,
      alreadyScoped: total.alreadyScoped,
      legacy: rows.length,
      toScope: tally(rows),
      updated: 0,
    };
    if (!dryRun) {
      result[collection].updated = await apply(collection, rows);
    }
  }
  return result;
}

module.exports = { backfillScope };
