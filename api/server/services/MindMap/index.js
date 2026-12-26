/**
 * Day and week mind maps in the social ArangoDB: periods -covers-> topics -mentions->
 * conv_summaries, topics -related- topics, week -rolls_up-> day. Built lazily on open.
 */
const crypto = require('crypto');
const { aql } = require('arangojs');
const { logger } = require('@librechat/data-schemas');
const Social = require('~/server/services/Social/db');
const { periodFor, dayPeriod, parseDate } = require('./periods');
const { clusterItems, buildTopics } = require('./cluster');
const { extractiveSummariser } = require('./summarise');

const VERTICES = ['periods', 'topics', 'conv_summaries'];
const EDGES = ['covers', 'mentions', 'related', 'rolls_up'];

class MindMapError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isEnabled() {
  return Social.isEnabled() && process.env.MINDMAP_ENABLED !== 'false';
}

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex');
const versionOf = (conv) => new Date(conv.updatedAt ?? 0).toISOString();
const summaryKey = (userId, conversationId) => `${userId}-${sha(conversationId).slice(0, 24)}`;
const periodKey = (userId, period) => `${userId}-${period.kind}-${period.id}`;
const byId = (a, b) => (a.conversationId < b.conversationId ? -1 : 1);

function importanceOf(conv, turnCount) {
  if (typeof conv.importance === 'number' && Number.isFinite(conv.importance)) {
    return conv.importance;
  }
  return Math.round(Math.min(1, Math.log2(1 + turnCount) / 6) * 1000) / 1000;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function createMindMap({ store, summariser, embedder, maxConversations = 200, concurrency = 3 }) {
  /** pkey -> in-flight build; one build per period per process */
  const building = new Map();
  const failed = new Map();
  let schema = null;

  function ensureSchema() {
    schema ??= Promise.all([
      Social.ensureCollection('periods', { indexes: [{ fields: ['user', 'kind'] }] }),
      Social.ensureCollection('topics', {
        indexes: [{ fields: ['period'] }, { fields: ['user', 'membership'] }],
      }),
      Social.ensureCollection('conv_summaries', {
        indexes: [{ fields: ['user', 'conversationId'], unique: true }],
      }),
      ...EDGES.map((name) =>
        Social.ensureCollection(name, { edge: true, indexes: [{ fields: ['period'] }] }),
      ),
    ]).catch((error) => {
      schema = null;
      throw error;
    });
    return schema;
  }

  async function snapshotDay(userId, period) {
    let convs = await store.listConversations(userId, period.start, period.end);
    if (convs.length > maxConversations) {
      convs = [...convs]
        .sort((a, b) => (b.periodTurns ?? 0) - (a.periodTurns ?? 0))
        .slice(0, maxConversations);
    }
    convs = [...convs].sort(byId);
    const signature = sha(
      [
        embedder.id,
        ...convs.map((c) => `${c.conversationId}:${versionOf(c)}:${c.periodTurns ?? 0}`),
      ].join('|'),
    );
    return { convs, signature };
  }

  async function loadDocs(collection, keys) {
    const db = await Social.getDb();
    const cursor = await db.query(aql`
      FOR k IN ${keys} LET d = DOCUMENT(${collection}, k) FILTER d != null RETURN d`);
    return cursor.all();
  }

  /** Summary nodes for `convs`; the model runs only for new or changed conversations. */
  async function summarise(user, convs) {
    const userId = String(user.id);
    const existing = new Map(
      (
        await loadDocs(
          'conv_summaries',
          convs.map((c) => summaryKey(userId, c.conversationId)),
        )
      ).map((d) => [d.conversationId, d]),
    );
    const changed = [];
    const docs = await mapLimit(convs, concurrency, async (conv) => {
      const old = existing.get(conv.conversationId);
      const version = versionOf(conv);
      if (old && old.version === version) {
        if (old.embedder !== embedder.id) {
          changed.push(old);
        } else if (old.title !== conv.title) {
          old.title = conv.title;
          changed.push(old);
        }
        return old;
      }
      const messages = await store.getMessages(userId, conv.conversationId);
      let result;
      try {
        result = await summariser.summarise({ user, conversation: conv, messages });
      } catch (error) {
        logger.warn('[MindMap] summary failed, using the extractive one', error?.message);
        result = await extractiveSummariser().summarise({ conversation: conv, messages });
      }
      const doc = {
        _key: summaryKey(userId, conv.conversationId),
        user: userId,
        conversationId: conv.conversationId,
        title: conv.title || 'Untitled',
        summary: result.summary,
        keyPoints: result.keyPoints ?? [],
        turnCount: messages.length,
        importance: importanceOf(conv, messages.length),
        version,
        summariser: summariser.id,
        summarisedAt: new Date().toISOString(),
        embedder: null,
        embedding: null,
      };
      changed.push(doc);
      return doc;
    });

    const toEmbed = changed.filter((d) => d.embedder !== embedder.id);
    if (toEmbed.length > 0) {
      const vectors = await embedder.embed(
        toEmbed.map((d) => [d.title, d.summary, ...(d.keyPoints ?? [])].join('\n')),
      );
      toEmbed.forEach((d, i) => {
        d.embedding = vectors[i];
        d.embedder = embedder.id;
      });
    }
    if (changed.length > 0) {
      const db = await Social.getDb();
      await db.collection('conv_summaries').saveAll(changed, { overwriteMode: 'replace' });
    }
    return docs;
  }

  /** Clusters summaries into topics and replaces the period's subgraph in one transaction. */
  async function writePeriod(user, period, pkey, summaries, { signature, days = [] }) {
    const userId = String(user.id);
    const items = summaries.map((s) => ({ id: s.conversationId, embedding: s.embedding }));
    const groups = clusterItems(items, embedder.threshold);
    const { topics, related } = buildTopics(items, groups, embedder);
    const docOf = new Map(summaries.map((s) => [s.conversationId, s]));

    for (const topic of topics) {
      topic.membership = sha(
        [embedder.id, ...topic.members.map((id) => `${id}:${docOf.get(id).version}`)].join('|'),
      );
    }
    const db = await Social.getDb();
    const known = new Map(
      (
        await (
          await db.query(aql`
            FOR t IN topics
              FILTER t.user == ${userId} AND t.membership IN ${topics.map((t) => t.membership)}
              RETURN { membership: t.membership, name: t.name, summary: t.summary }`)
        ).all()
      ).map((t) => [t.membership, t]),
    );
    const unnamed = [];
    for (const topic of topics) {
      const reuse = known.get(topic.membership);
      if (reuse) {
        Object.assign(topic, { name: reuse.name, summary: reuse.summary });
      } else if (topic.members.length === 1) {
        const only = docOf.get(topic.members[0]);
        Object.assign(topic, { name: only.title, summary: only.summary });
      } else {
        unnamed.push(topic);
      }
    }
    if (unnamed.length > 0) {
      const clusters = unnamed.map((t) => ({
        conversations: t.members.map((id) => ({
          title: docOf.get(id).title,
          summary: docOf.get(id).summary,
        })),
      }));
      let names;
      try {
        names = await summariser.nameTopics({ user, clusters });
      } catch (error) {
        logger.warn('[MindMap] topic naming failed, using titles', error?.message);
        names = await extractiveSummariser().nameTopics({ clusters });
      }
      unnamed.forEach((t, i) => Object.assign(t, names[i]));
    }

    const periodId = `periods/${pkey}`;
    const topicDocs = topics.map((t) => ({
      _key: `${pkey}-${t.membership.slice(0, 16)}`,
      user: userId,
      period: pkey,
      name: t.name,
      summary: t.summary,
      embedding: t.centroid,
      membership: t.membership,
      conversationIds: t.members,
      weight: t.members.length,
      importance:
        Math.round(t.members.reduce((s, id) => s + (docOf.get(id).importance ?? 0), 0) * 1000) /
        1000,
    }));
    const covers = topicDocs.map((t) => ({
      _key: t._key,
      _from: periodId,
      _to: `topics/${t._key}`,
      period: pkey,
      weight: t.weight,
    }));
    const mentions = topics.flatMap((t, i) =>
      t.mentions.map((m) => ({
        _key: sha(`${topicDocs[i]._key}|${m.id}`).slice(0, 24),
        _from: `topics/${topicDocs[i]._key}`,
        _to: `conv_summaries/${docOf.get(m.id)._key}`,
        period: pkey,
        weight: m.weight,
        primary: m.primary,
      })),
    );
    const relatedEdges = related.map((r) => ({
      _key: sha(`${topicDocs[r.from]._key}|${topicDocs[r.to]._key}`).slice(0, 24),
      _from: `topics/${topicDocs[r.from]._key}`,
      _to: `topics/${topicDocs[r.to]._key}`,
      period: pkey,
      weight: r.weight,
      similarity: r.similarity,
      shared: r.shared,
    }));
    const rollsUp = days.map((d) => ({
      _key: sha(`${pkey}|${d.pkey}`).slice(0, 24),
      _from: periodId,
      _to: `periods/${d.pkey}`,
      period: pkey,
      weight: d.count,
    }));
    const periodDoc = {
      _key: pkey,
      user: userId,
      kind: period.kind,
      id: period.id,
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      signature,
      conversationIds: summaries.map((s) => s.conversationId),
      conversationCount: summaries.length,
      builtAt: new Date().toISOString(),
      embedder: embedder.id,
    };

    const trx = await db.beginTransaction({ write: [...VERTICES, ...EDGES] });
    try {
      for (const name of EDGES) {
        await trx.step(() =>
          db.query(
            aql`FOR e IN ${db.collection(name)} FILTER e.period == ${pkey} REMOVE e IN ${db.collection(name)}`,
          ),
        );
      }
      await trx.step(() =>
        db.query(aql`FOR t IN topics FILTER t.period == ${pkey} REMOVE t IN topics`),
      );
      if (topicDocs.length > 0) {
        await trx.step(() => db.collection('topics').saveAll(topicDocs));
      }
      if (covers.length > 0) {
        await trx.step(() => db.collection('covers').saveAll(covers));
      }
      if (mentions.length > 0) {
        await trx.step(() => db.collection('mentions').saveAll(mentions));
      }
      if (relatedEdges.length > 0) {
        await trx.step(() => db.collection('related').saveAll(relatedEdges));
      }
      if (rollsUp.length > 0) {
        await trx.step(() => db.collection('rolls_up').saveAll(rollsUp));
      }
      await trx.step(() => db.collection('periods').save(periodDoc, { overwriteMode: 'replace' }));
      await trx.commit();
    } catch (error) {
      await trx.abort().catch(() => {});
      throw error;
    }
    return periodDoc;
  }

  async function storedPeriod(pkey) {
    const [doc] = await loadDocs('periods', [pkey]);
    return doc ?? null;
  }

  async function buildDay(user, period, { force = false, snapshot } = {}) {
    const pkey = periodKey(user.id, period);
    const snap = snapshot ?? (await snapshotDay(String(user.id), period));
    const stored = await storedPeriod(pkey);
    if (!force && stored?.signature === snap.signature) {
      return stored;
    }
    const summaries = await summarise(user, snap.convs);
    return writePeriod(user, period, pkey, summaries, { signature: snap.signature });
  }

  async function weekSnapshot(userId, period) {
    const days = await Promise.all(
      period.days.map(async (id) => {
        const day = dayPeriod(parseDate(id));
        return { day, snap: await snapshotDay(userId, day) };
      }),
    );
    return { days, signature: sha(days.map((d) => d.snap.signature).join('|')) };
  }

  async function buildWeek(user, period, { force = false } = {}) {
    const userId = String(user.id);
    const pkey = periodKey(userId, period);
    const week = await weekSnapshot(userId, period);
    const stored = await storedPeriod(pkey);
    if (!force && stored?.signature === week.signature) {
      return stored;
    }
    const days = [];
    for (const { day, snap } of week.days) {
      const doc = await locked(periodKey(userId, day), () =>
        buildDay(user, day, { snapshot: snap }),
      );
      days.push({ pkey: doc._key, count: doc.conversationCount, ids: doc.conversationIds });
    }
    const ids = [...new Set(days.flatMap((d) => d.ids))];
    const summaries = await loadDocs(
      'conv_summaries',
      ids.sort().map((id) => summaryKey(userId, id)),
    );
    return writePeriod(user, period, pkey, summaries, { signature: week.signature, days });
  }

  function locked(pkey, fn) {
    if (!building.has(pkey)) {
      const promise = Promise.resolve()
        .then(fn)
        .finally(() => building.delete(pkey));
      building.set(pkey, promise);
    }
    return building.get(pkey);
  }

  /** Builds (or confirms) the period graph; idempotent. */
  async function buildPeriod(user, kind, date, options = {}) {
    const period = periodFor(kind, date);
    if (!period) {
      throw new MindMapError(400, 'kind must be day or week and date YYYY-MM-DD');
    }
    await ensureSchema();
    const pkey = periodKey(user.id, period);
    return locked(pkey, () =>
      kind === 'day' ? buildDay(user, period, options) : buildWeek(user, period, options),
    );
  }

  async function isFresh(userId, period, pkey) {
    const stored = await storedPeriod(pkey);
    if (!stored) {
      return false;
    }
    const snap =
      period.kind === 'day'
        ? await snapshotDay(userId, period)
        : await weekSnapshot(userId, period);
    return stored.signature === snap.signature;
  }

  async function readGraph(pkey) {
    const db = await Social.getDb();
    const [row] = await (
      await db.query(aql`
        LET p = DOCUMENT('periods', ${pkey})
        FILTER p != null
        LET topics = (FOR t IN 1..1 OUTBOUND p covers SORT t.weight DESC, t.name RETURN UNSET(t, 'embedding'))
        LET mentions = (
          FOR t IN topics
            FOR c, e IN 1..1 OUTBOUND t._id mentions
              RETURN { topic: t._key, conv: UNSET(c, 'embedding'), weight: e.weight, primary: e.primary })
        LET related = (FOR r IN related FILTER r.period == ${pkey} RETURN r)
        LET days = (FOR d IN 1..1 OUTBOUND p rolls_up SORT d.id RETURN { date: d.id, conversations: d.conversationCount })
        RETURN { period: p, topics, mentions, related, days }`)
    ).all();
    return row ?? null;
  }

  function toResponse(period, row, status) {
    const nodes = [];
    const edges = [];
    const out = {
      period: {
        kind: period.kind,
        id: period.id,
        start: period.start.toISOString(),
        end: period.end.toISOString(),
        ...(period.days ? { days: period.days } : {}),
      },
      status,
      builtAt: row?.period?.builtAt ?? null,
      days: row?.days ?? [],
      nodes,
      edges,
    };
    if (!row) {
      return out;
    }
    nodes.push({ id: 'period', type: 'period', label: period.id });
    for (const t of row.topics) {
      nodes.push({
        id: `topic:${t._key}`,
        type: 'topic',
        label: t.name,
        summary: t.summary,
        weight: t.weight,
        importance: t.importance,
        conversationIds: t.conversationIds,
      });
      edges.push({ source: 'period', target: `topic:${t._key}`, type: 'covers', weight: t.weight });
    }
    const seen = new Set();
    for (const m of row.mentions) {
      const id = `conv:${m.conv.conversationId}`;
      if (!seen.has(id)) {
        seen.add(id);
        nodes.push({
          id,
          type: 'conversation',
          label: m.conv.title,
          summary: m.conv.summary,
          keyPoints: m.conv.keyPoints,
          conversationId: m.conv.conversationId,
          turnCount: m.conv.turnCount,
          importance: m.conv.importance,
        });
      }
      edges.push({
        source: `topic:${m.topic}`,
        target: id,
        type: 'mentions',
        weight: m.weight,
        primary: m.primary,
      });
    }
    for (const r of row.related) {
      edges.push({
        source: `topic:${r._from.slice('topics/'.length)}`,
        target: `topic:${r._to.slice('topics/'.length)}`,
        type: 'related',
        weight: r.weight,
      });
    }
    return out;
  }

  /**
   * The stored graph of a period. A missing or stale period starts a build in the background
   * and answers `building`; `wait` answers after the build instead.
   */
  async function getGraph(user, kind, date, { wait = false } = {}) {
    const period = periodFor(kind, date);
    if (!period) {
      throw new MindMapError(400, 'kind must be day or week and date YYYY-MM-DD');
    }
    await ensureSchema();
    const userId = String(user.id);
    const pkey = periodKey(userId, period);
    let pending = building.get(pkey);
    if (!pending && failed.has(pkey)) {
      failed.delete(pkey);
      return toResponse(period, await readGraph(pkey), 'error');
    }
    if (!pending && !(await isFresh(userId, period, pkey))) {
      pending = buildPeriod(user, kind, date);
      pending.catch((error) => {
        logger.error('[MindMap] build failed', error);
        failed.set(pkey, true);
      });
    }
    if (pending && wait) {
      await pending;
      failed.delete(pkey);
      pending = null;
    }
    const row = await readGraph(pkey);
    let status = row?.topics?.length ? 'ready' : 'empty';
    if (pending) {
      status = 'building';
    }
    return toResponse(period, row, status);
  }

  return { ensureSchema, buildPeriod, getGraph, readGraph, periodKey, summaryKey };
}

let service = null;

/** The process-wide service: Mongo conversations, env-configured summariser and embedder. */
function getService() {
  if (!service) {
    const { createMongoStore } = require('./store');
    const { resolveSummariser } = require('./summarise');
    const { resolveEmbedder } = require('./embed');
    service = createMindMap({
      store: createMongoStore(),
      summariser: resolveSummariser(),
      embedder: resolveEmbedder(),
      maxConversations: Number(process.env.MINDMAP_MAX_CONVERSATIONS) || 200,
    });
  }
  return service;
}

module.exports = { isEnabled, createMindMap, getService, MindMapError };
