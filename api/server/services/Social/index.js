/**
 * Social graph in ArangoDB: contacts, contact groups and conversation membership.
 * Vertices are keyed by Mongo ids; conversations and users stay in Mongo.
 * Every write checks ownership here, so routes and other callers stay thin.
 */
const { aql } = require('arangojs');
const { isEnabled, getDb, ensureCollection, resetConnection, databaseName } = require('./db');

const RELATIONS = ['family', 'friend', 'colleague', 'other'];
const ERR_UNIQUE_CONSTRAINT = 1210;

const SCHEMA = [
  ['users', {}],
  ['groups', { indexes: [{ fields: ['owner', 'name'], unique: true }] }],
  ['conversations', { indexes: [{ fields: ['owner'] }] }],
  ['contact', { edge: true, indexes: [{ fields: ['pair'], unique: true }] }],
  ['in_group', { edge: true, indexes: [{ fields: ['_from', '_to'], unique: true }] }],
  ['member_of', { edge: true, indexes: [{ fields: ['_from', '_to'], unique: true }] }],
];

class SocialError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'SocialError';
    this.status = status;
  }
}

const notFound = (what) => new SocialError(404, `${what} not found`);
const forbidden = (message) => new SocialError(403, message);
const conflict = (message) => new SocialError(409, message);
const badRequest = (message) => new SocialError(400, message);

let schemaPromise = null;

/** Creates every social collection and index; idempotent. */
function ensureSchema() {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      for (const [name, options] of SCHEMA) {
        await ensureCollection(name, options);
      }
      return getDb();
    })().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

function reset() {
  schemaPromise = null;
  resetConnection();
}

async function query(db, q) {
  const cursor = await db.query(q);
  return cursor.all();
}

/** Turns a unique-index violation into a 409. */
async function insertUnique(promise, message) {
  try {
    return await promise;
  } catch (error) {
    if (error?.errorNum === ERR_UNIQUE_CONSTRAINT) {
      throw conflict(message);
    }
    throw error;
  }
}

const models = () => require('~/models');
const userRef = (id) => `users/${id}`;
const conversationRef = (id) => `conversations/${id}`;
const pairOf = (a, b) => [String(a), String(b)].sort().join(':');
const userView = (u) => ({ userId: u._key, name: u.name, username: u.username });

async function upsertUser(db, user) {
  const key = String(user._id);
  const doc = { name: user.name ?? null, username: user.username ?? null };
  await db.query(aql`
    UPSERT { _key: ${key} } INSERT MERGE({ _key: ${key} }, ${doc}) UPDATE ${doc} IN users`);
  return key;
}

async function findTarget(to) {
  const value = String(to ?? '').trim();
  if (!value) {
    throw badRequest('to is required');
  }
  const { findUser } = models();
  const user = value.includes('@')
    ? await findUser({ email: value.toLowerCase() })
    : await findUser({ username: value });
  if (!user) {
    throw notFound('user');
  }
  return user;
}

async function contactEdge(db, a, b) {
  const [edge] = await query(db, aql`FOR e IN contact FILTER e.pair == ${pairOf(a, b)} RETURN e`);
  return edge ?? null;
}

async function areContacts(db, a, b) {
  const edge = await contactEdge(db, a, b);
  return edge?.status === 'accepted';
}

/* Contacts */

async function requestContact(fromId, to, relation = 'other') {
  if (!RELATIONS.includes(relation)) {
    throw badRequest(`relation must be one of ${RELATIONS.join(', ')}`);
  }
  const db = await ensureSchema();
  const target = await findTarget(to);
  if (String(target._id) === String(fromId)) {
    throw badRequest('cannot add yourself');
  }
  const from = await models().getUserById(String(fromId));
  if (!from) {
    throw notFound('user');
  }
  await upsertUser(db, from);
  const toKey = await upsertUser(db, target);
  const edge = {
    _from: userRef(fromId),
    _to: userRef(toKey),
    pair: pairOf(fromId, toKey),
    relation,
    status: 'pending',
    requestedBy: String(fromId),
    createdAt: new Date().toISOString(),
  };
  const saved = await insertUnique(db.collection('contact').save(edge), 'contact already exists');
  return { requestId: saved._key };
}

async function respondContact(requestId, userId, accept) {
  const db = await ensureSchema();
  const edge = await db.collection('contact').document(String(requestId), { graceful: true });
  if (!edge || edge.status !== 'pending' || edge._to !== userRef(userId)) {
    throw notFound('request');
  }
  if (accept) {
    await db.collection('contact').update(edge._key, {
      status: 'accepted',
      acceptedAt: new Date().toISOString(),
    });
  } else {
    await db.collection('contact').remove(edge._key);
  }
}

/* Ends the contact (or a pending request) and takes each out of the other's groups. */
async function removeContact(userId, otherId) {
  const db = await ensureSchema();
  const edge = await contactEdge(db, userId, otherId);
  if (!edge) {
    throw notFound('contact');
  }
  await db.collection('contact').remove(edge._key);
  const pairs = [
    [String(userId), String(otherId)],
    [String(otherId), String(userId)],
  ];
  for (const [owner, member] of pairs) {
    await db.query(aql`
      FOR g IN groups FILTER g.owner == ${owner}
        FOR e IN in_group FILTER e._to == g._id AND e._from == ${userRef(member)}
          REMOVE e IN in_group`);
  }
}

async function listContacts(userId) {
  const db = await ensureSchema();
  const me = userRef(userId);
  return query(
    db,
    aql`
    FOR e IN contact
      FILTER (e._from == ${me} OR e._to == ${me}) AND e.status == 'accepted'
      LET other = DOCUMENT(e._from == ${me} ? e._to : e._from)
      SORT other.name
      RETURN {
        userId: other._key, name: other.name, username: other.username,
        relation: e.relation, since: e.acceptedAt
      }`,
  );
}

async function listRequests(userId) {
  const db = await ensureSchema();
  const me = userRef(userId);
  const rows = await query(
    db,
    aql`
    FOR e IN contact
      FILTER (e._from == ${me} OR e._to == ${me}) AND e.status == 'pending'
      SORT e.createdAt
      RETURN { e, other: DOCUMENT(e._from == ${me} ? e._to : e._from) }`,
  );
  const incoming = [];
  const outgoing = [];
  for (const { e, other } of rows) {
    const base = { requestId: e._key, relation: e.relation, createdAt: e.createdAt };
    if (e._to === me) {
      incoming.push({ ...base, from: userView(other) });
    } else {
      outgoing.push({ ...base, to: userView(other) });
    }
  }
  return { incoming, outgoing };
}

/* Groups: a user's own lists of contacts, used to invite several at once. */

async function ownGroup(db, ownerId, groupId) {
  const group = await db.collection('groups').document(String(groupId), { graceful: true });
  if (!group) {
    throw notFound('group');
  }
  if (group.owner !== String(ownerId)) {
    throw forbidden('not the owner of this group');
  }
  return group;
}

async function createGroup(ownerId, name) {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) {
    throw badRequest('name is required');
  }
  const db = await ensureSchema();
  const saved = await insertUnique(
    db.collection('groups').save({
      owner: String(ownerId),
      name: trimmed,
      createdAt: new Date().toISOString(),
    }),
    'a group with this name exists',
  );
  return { groupId: saved._key };
}

async function deleteGroup(ownerId, groupId) {
  const db = await ensureSchema();
  const group = await ownGroup(db, ownerId, groupId);
  await db.query(aql`FOR e IN in_group FILTER e._to == ${group._id} REMOVE e IN in_group`);
  await db.collection('groups').remove(group._key);
}

async function addToGroup(ownerId, groupId, userId) {
  const db = await ensureSchema();
  const group = await ownGroup(db, ownerId, groupId);
  if (!(await areContacts(db, ownerId, userId))) {
    throw forbidden('not a contact');
  }
  await insertUnique(
    db.collection('in_group').save({ _from: userRef(userId), _to: group._id }),
    'already in the group',
  );
}

async function removeFromGroup(ownerId, groupId, userId) {
  const db = await ensureSchema();
  const group = await ownGroup(db, ownerId, groupId);
  const [removed] = await query(
    db,
    aql`
    FOR e IN in_group FILTER e._to == ${group._id} AND e._from == ${userRef(userId)}
      REMOVE e IN in_group RETURN 1`,
  );
  if (!removed) {
    throw notFound('group member');
  }
}

async function listGroups(ownerId) {
  const db = await ensureSchema();
  return query(
    db,
    aql`
    FOR g IN groups FILTER g.owner == ${String(ownerId)}
      SORT g.name
      LET members = (FOR e IN in_group FILTER e._to == g._id RETURN PARSE_IDENTIFIER(e._from).key)
      RETURN { groupId: g._key, name: g.name, members: members }`,
  );
}

/* Conversations */

/**
 * The conversation's owner, checked against `actorId`. The vertex and the owner's
 * member edge are created on first share from Mongo ownership.
 */
async function assertConversationOwner(conversationId, actorId) {
  const db = await ensureSchema();
  const id = String(conversationId);
  const existing = await db.collection('conversations').document(id, { graceful: true });
  if (existing) {
    if (existing.owner !== String(actorId)) {
      throw forbidden('not the owner of this conversation');
    }
    return existing.owner;
  }
  const convo = await models().getConvo(String(actorId), id);
  if (!convo) {
    throw notFound('conversation');
  }
  const owner = String(actorId);
  const actor = await models().getUserById(owner);
  if (actor) {
    await upsertUser(db, actor);
  }
  await db.query(aql`
    UPSERT { _key: ${id} } INSERT { _key: ${id}, owner: ${owner} } UPDATE {} IN conversations`);
  await db.query(aql`
    UPSERT { _from: ${userRef(owner)}, _to: ${conversationRef(id)} }
    INSERT { _from: ${userRef(owner)}, _to: ${conversationRef(id)}, role: 'owner',
             addedBy: ${owner}, at: DATE_ISO8601(DATE_NOW()) }
    UPDATE {} IN member_of`);
  return owner;
}

async function insertMember(db, conversationId, actorId, userId) {
  return db.collection('member_of').save({
    _from: userRef(userId),
    _to: conversationRef(conversationId),
    role: 'member',
    addedBy: String(actorId),
    at: new Date().toISOString(),
  });
}

async function addMember(conversationId, actorId, userId) {
  const db = await ensureSchema();
  await assertConversationOwner(conversationId, actorId);
  if (!(await areContacts(db, actorId, userId))) {
    throw forbidden('not a contact');
  }
  await insertUnique(insertMember(db, conversationId, actorId, userId), 'already a member');
}

/** Adds every group member who is still an accepted contact and not yet in. */
async function addGroup(conversationId, actorId, groupId) {
  const db = await ensureSchema();
  await assertConversationOwner(conversationId, actorId);
  const group = await ownGroup(db, actorId, groupId);
  const candidates = await query(
    db,
    aql`
    FOR e IN in_group FILTER e._to == ${group._id}
      LET key = PARSE_IDENTIFIER(e._from).key
      FILTER LENGTH(
        FOR m IN member_of FILTER m._from == e._from AND m._to == ${conversationRef(conversationId)}
          RETURN 1) == 0
      RETURN key`,
  );
  const added = [];
  for (const userId of candidates) {
    if (!(await areContacts(db, actorId, userId))) {
      continue;
    }
    try {
      await insertMember(db, conversationId, actorId, userId);
      added.push(userId);
    } catch (error) {
      if (error?.errorNum !== ERR_UNIQUE_CONSTRAINT) {
        throw error;
      }
    }
  }
  return { added };
}

async function removeMemberEdge(db, conversationId, userId) {
  const [removed] = await query(
    db,
    aql`
    FOR e IN member_of
      FILTER e._from == ${userRef(userId)} AND e._to == ${conversationRef(conversationId)}
        AND e.role == 'member'
      REMOVE e IN member_of RETURN 1`,
  );
  if (!removed) {
    throw notFound('member');
  }
}

async function removeMember(conversationId, actorId, userId) {
  const db = await ensureSchema();
  const owner = await assertConversationOwner(conversationId, actorId);
  if (String(userId) === owner) {
    throw badRequest('the owner cannot be removed');
  }
  await removeMemberEdge(db, conversationId, userId);
}

async function leave(conversationId, userId) {
  const db = await ensureSchema();
  const conversation = await db
    .collection('conversations')
    .document(String(conversationId), { graceful: true });
  if (!conversation) {
    throw notFound('conversation');
  }
  if (conversation.owner === String(userId)) {
    throw badRequest('the owner cannot leave');
  }
  await removeMemberEdge(db, conversationId, userId);
}

/** People (`userId`) and personas (`personaId`, role persona) in a shared conversation. */
async function listMembers(conversationId) {
  if (!isEnabled()) {
    return [];
  }
  const db = await ensureSchema();
  return query(
    db,
    aql`
    FOR e IN member_of FILTER e._to == ${conversationRef(conversationId)}
      LET v = DOCUMENT(e._from)
      LET ref = PARSE_IDENTIFIER(e._from)
      SORT e.role == 'owner' ? 0 : 1, e.at
      RETURN ref.collection == 'personas'
        ? { personaId: ref.key, name: v.name, role: 'persona' }
        : { userId: ref.key, name: v.name, username: v.username, role: e.role }`,
  );
}

/** True for the owner and for people added to it; personas never count. False when off. */
async function isMember(conversationId, userId) {
  if (!isEnabled() || !userId || !conversationId) {
    return false;
  }
  const db = await ensureSchema();
  const [edge] = await query(
    db,
    aql`
    FOR e IN member_of
      FILTER e._from == ${userRef(userId)} AND e._to == ${conversationRef(conversationId)}
      LIMIT 1 RETURN 1`,
  );
  if (edge) {
    return true;
  }
  const known = await db
    .collection('conversations')
    .document(String(conversationId), { graceful: true });
  if (known) {
    return false;
  }
  return Boolean(await models().getConvo(String(userId), String(conversationId)));
}

/** Conversations this user was added to, and the ones they own that have other members. */
async function sharedConversations(userId) {
  if (!isEnabled()) {
    return [];
  }
  const db = await ensureSchema();
  return query(
    db,
    aql`
    FOR e IN member_of
      FILTER e._from == ${userRef(userId)}
      LET c = DOCUMENT(e._to)
      FILTER e.role == 'member' OR LENGTH(
        FOR o IN member_of FILTER o._to == e._to AND o._from != e._from LIMIT 1 RETURN 1) > 0
      SORT e.at DESC
      RETURN { conversationId: c._key, owner: c.owner, addedBy: e.addedBy, at: e.at }`,
  );
}

async function sharedWithMe(userId) {
  return (await sharedConversations(userId))
    .filter((row) => row.owner !== String(userId))
    .map((row) => row.conversationId);
}

module.exports = {
  RELATIONS,
  SocialError,
  isEnabled,
  getDb,
  ensureCollection,
  ensureSchema,
  databaseName,
  resetConnection: reset,
  requestContact,
  respondContact,
  removeContact,
  listContacts,
  listRequests,
  createGroup,
  deleteGroup,
  addToGroup,
  removeFromGroup,
  listGroups,
  assertConversationOwner,
  addMember,
  addGroup,
  removeMember,
  leave,
  listMembers,
  isMember,
  sharedConversations,
  sharedWithMe,
};
