const crypto = require('crypto');
const { EventEmitter } = require('events');
const mongoose = require('mongoose');
const { logger } = require('@librechat/data-schemas');

/**
 * Shared conversations. Membership lives in the Social graph; Mongo keeps one conversation
 * document per participant: the owner's, and a "seat" per member (same conversationId,
 * `collabOwner` = owner id). Messages stay stored under their author's user id, so every
 * user-scoped write path works unchanged and only reads of a shared history are widened.
 */

let socialModule;

function getSocial() {
  if (socialModule === undefined) {
    try {
      socialModule = require('~/server/services/Social');
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') {
        throw error;
      }
      socialModule = null;
    }
  }
  return socialModule;
}

function enabled() {
  const social = getSocial();
  if (social == null) {
    return false;
  }
  if (typeof social.isEnabled === 'function') {
    return social.isEnabled() === true;
  }
  return Boolean(process.env.ARANGO_URL);
}

const Conversation = () => mongoose.models.Conversation;
const Message = () => mongoose.models.Message;
const User = () => mongoose.models.User;
const Agent = () => mongoose.models.Agent;
const Assistant = () => mongoose.models.Assistant;

/** The owner's document is the one without a seat marker, or marked with its own user. */
const MAX_SHARED_JOB_SCAN = 200;

const isOwnerDoc = (doc) => doc != null && (!doc.collabOwner || doc.collabOwner === doc.user);
const isSeat = (doc) => doc != null && !!doc.collabOwner && doc.collabOwner !== doc.user;

/** The graph's member list; null when the feature is off or the graph cannot be read. */
async function listMembers(conversationId) {
  if (!enabled() || !conversationId) {
    return null;
  }
  try {
    return (await getSocial().listMembers(conversationId)) ?? [];
  } catch (error) {
    logger.error('[Collab] member list failed', error);
    return null;
  }
}

/** Owner or member of a conversation that is shared. */
async function isParticipant(conversationId, userId) {
  if (!enabled() || !conversationId || !userId) {
    return false;
  }
  const access = await resolveAccess(conversationId, userId);
  return access.role != null && access.shared;
}

/** Running generations in conversations shared with `userId` that someone else started. */
async function getSharedActiveJobIds(userId) {
  if (!enabled()) {
    return [];
  }
  const mine = await Conversation()
    .find({ user: userId, collabOwner: { $exists: true, $ne: null } }, 'conversationId')
    .limit(MAX_SHARED_JOB_SCAN)
    .lean();
  const ids = [];
  for (const { conversationId } of mine) {
    const job = await getActiveJob(conversationId);
    if (job && job.metadata?.userId !== userId) {
      ids.push(conversationId);
    }
  }
  return ids;
}

/**
 * Who `userId` is in this conversation.
 * @returns {Promise<{ role: 'owner'|'member'|null, ownerId?: string, ownerConvo?: object,
 *   seat?: object, shared: boolean }>}
 */
async function resolveAccess(conversationId, userId) {
  const none = { role: null, shared: false };
  if (!conversationId || !userId) {
    return none;
  }
  const docs = await Conversation().find({ conversationId }, '-messages').lean();
  if (!docs.length) {
    return none;
  }
  const own = docs.find((doc) => doc.user === userId);
  if (own && isOwnerDoc(own)) {
    const shared = own.collabOwner === userId;
    const members = shared ? await listMembers(conversationId) : [];
    const humanCount = shared && members != null ? humanMemberCount(members) : 1;
    return {
      role: 'owner',
      ownerId: userId,
      ownerConvo: own,
      shared,
      humanCount,
    };
  }
  /* Membership comes from the graph's member list, never from Mongo: anyone can hold a
   * document with this conversationId, so the owner is the one the graph names. */
  const members = await listMembers(conversationId);
  /* A member list that cannot be read is not a list without this person in it — but a chat
   * that was never shared has no members to look for, and nobody else is in it. */
  if (members == null) {
    const shared = docs.some((doc) => doc.collabOwner != null);
    return shared ? { ...none, seat: own, unavailable: true } : { ...none, seat: own };
  }
  const graphOwner = members.find((m) => m.role === 'owner')?.userId;
  const ownerConvo =
    graphOwner == null
      ? undefined
      : docs.find((doc) => isOwnerDoc(doc) && String(doc.user) === String(graphOwner));
  if (!ownerConvo) {
    return { ...none, seat: own };
  }
  const member = members.some((m) => m.role === 'member' && String(m.userId) === userId);
  if (!member) {
    return { ...none, ownerId: ownerConvo.user, ownerConvo, seat: own };
  }
  return {
    role: 'member',
    ownerId: ownerConvo.user,
    ownerConvo,
    seat: own,
    shared: true,
    humanCount: humanMemberCount(members),
  };
}

/** A human participant: a persona is a member too, but it is not a person. */
const humanMemberCount = (members = []) =>
  (members ?? []).filter(
    (m) => m && m.role !== 'persona' && (m.role === 'owner' || m.role === 'member'),
  ).length;

/** Selection fields shared by every participant of a shared conversation. */
const SETTING_FIELDS = [
  'endpoint',
  'endpointType',
  'model',
  'modelLabel',
  'agent_id',
  'assistant_id',
  'spec',
  'iconURL',
  'promptPrefix',
];

const REPLIES_MODES = new Set(['mentions', 'always']);

/**
 * The update a selection change makes: a field with no value is unset, never stored as null.
 * A null there is a value the client's schema refuses, so the next turn from that page never
 * leaves it.
 */
function selectionUpdate(set) {
  const update = {};
  for (const field of SETTING_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(set, field)) {
      continue;
    }
    const value = set[field];
    if (value == null) {
      update.$unset = { ...update.$unset, [field]: '' };
    } else {
      update.$set = { ...update.$set, [field]: value };
    }
  }
  return update;
}

/** The same change on a document in memory, so what is published carries no nulls either. */
function applySelection(doc, set) {
  const next = { ...doc };
  for (const [field, value] of Object.entries(set)) {
    if (value == null) {
      delete next[field];
    } else {
      next[field] = value;
    }
  }
  return next;
}

/** The model selection a conversation document carries; a field with no value is no field. */
function selectionOf(doc) {
  const selection = {};
  for (const field of SETTING_FIELDS) {
    if (doc?.[field] != null) {
      selection[field] = doc[field];
    }
  }
  return selection;
}

/**
 * Who the AI answers in a shared chat. Two or more people means `mentions` until someone
 * chooses otherwise; a chat with one person keeps `always` (personas speak as before).
 */
function effectiveReplies(doc, humanCount = 0) {
  if (doc?.collabReplies && REPLIES_MODES.has(doc.collabReplies)) {
    return doc.collabReplies;
  }
  return humanCount >= 2 ? 'mentions' : 'always';
}

/** The settings every participant sees for a shared conversation. */
function settingsOf(doc, humanCount = 0) {
  return { replies: effectiveReplies(doc, humanCount), selection: selectionOf(doc) };
}

const SEAT_FIELDS = [
  'title',
  'endpoint',
  'endpointType',
  'model',
  'modelLabel',
  'agent_id',
  'assistant_id',
  'spec',
  'iconURL',
  'promptPrefix',
  'collabReplies',
];

/** Creates the member's seat if missing and marks the owner's document as shared. */
async function ensureSeat(access, userId) {
  const { ownerConvo, ownerId } = access;
  if (!ownerConvo || !ownerId) {
    return null;
  }
  const { conversationId } = ownerConvo;
  if (ownerConvo.collabOwner !== ownerId) {
    await markShared(conversationId, ownerId);
  }
  if (userId === ownerId) {
    return ownerConvo;
  }
  if (!(ownerConvo.collabAuthors ?? []).includes(userId)) {
    await Conversation().updateOne(
      { conversationId, user: ownerId },
      { $addToSet: { collabAuthors: userId } },
      { timestamps: false },
    );
  }
  const seed = { collabOwner: ownerId };
  for (const field of SEAT_FIELDS) {
    if (ownerConvo[field] != null) {
      seed[field] = ownerConvo[field];
    }
  }
  if (ownerConvo.tenantId != null) {
    seed.tenantId = ownerConvo.tenantId;
  }
  await Conversation().updateOne(
    { conversationId, user: userId },
    { $setOnInsert: { conversationId, user: userId, ...seed } },
    { upsert: true },
  );
  return Conversation().findOne({ conversationId, user: userId }, '-messages').lean();
}

/** Marks a conversation shared from its owner's side, e.g. when a persona joins it. */
async function markShared(conversationId, ownerId) {
  await Conversation().updateOne(
    { conversationId, user: ownerId, collabOwner: { $in: [null, ownerId] } },
    { $set: { collabOwner: ownerId } },
    { timestamps: false },
  );
  /* The owner's access marker predates sharing; the next request must see it shared. */
  await require('~/server/middleware/validate/convoAccess').forgetConvoAccess(
    ownerId,
    conversationId,
  );
}

/** Removes a member's seat. Their messages stay: they are part of the shared history. */
async function dropSeat(conversationId, userId) {
  await Conversation().deleteOne({
    conversationId,
    user: userId,
    collabOwner: { $exists: true, $nin: [null, userId] },
  });
}

/** The owner added people: their seats appear in their sidebars right away. */
async function seatAdded(conversationId, ownerId, userIds) {
  const ownerConvo = await Conversation()
    .findOne({ conversationId, user: ownerId }, '-messages')
    .lean();
  if (!ownerConvo) {
    return;
  }
  for (const userId of userIds ?? []) {
    await ensureSeat({ ownerConvo, ownerId }, String(userId));
  }
  if (!userIds?.length) {
    await markShared(conversationId, ownerId);
  }
  await applyDefaultReplies(conversationId, ownerId);
  publish(conversationId, { type: 'members' });
}

/**
 * A chat gains a second person: who the AI answers becomes `mentions` until somebody chooses.
 * Written once, only while nobody has chosen, so an explicit `always` survives an invite.
 */
async function applyDefaultReplies(conversationId, ownerId) {
  if (!enabled()) {
    return;
  }
  /* The answer written below names the chat's selection as well, so the fields it names are read
   * here: an answer built from two fields would tell every page the chat has no model.
   */
  const ownerConvo = await Conversation()
    .findOne(
      { conversationId, user: ownerId },
      `collabReplies collabOwner ${SETTING_FIELDS.join(' ')}`,
    )
    .lean();
  if (!ownerConvo || ownerConvo.collabReplies) {
    return;
  }
  const members = await listMembers(conversationId);
  if (humanMemberCount(members) < 2) {
    return;
  }
  await Conversation().updateMany(
    { conversationId },
    { $set: { collabReplies: 'mentions' } },
    { timestamps: false },
  );
  publish(conversationId, {
    type: 'conversation_settings',
    settings: settingsOf({ ...ownerConvo, collabReplies: 'mentions' }, 2),
    changed: ['replies'],
  });
}

/** Who the AI answers in this shared conversation; `always` when it is not shared or unknown. */
async function getRepliesMode(conversationId) {
  if (!enabled() || !conversationId) {
    return 'always';
  }
  try {
    const docs = await Conversation()
      .find({ conversationId }, 'collabReplies collabOwner user')
      .lean();
    const shared = docs.some((doc) => doc.collabOwner != null);
    if (!shared) {
      return 'always';
    }
    const ownerConvo = docs.find(isOwnerDoc) ?? docs[0];
    const humanCount = humanMemberCount(await listMembers(conversationId));
    return effectiveReplies(ownerConvo, humanCount);
  } catch (error) {
    logger.warn('[Collab] replies mode read failed', error?.message);
    return 'always';
  }
}

/** The settings of a shared conversation as every participant sees them. */
async function readSettings(conversationId) {
  const docs = await Conversation()
    .find({ conversationId }, 'collabReplies collabOwner user')
    .lean();
  if (!docs.length) {
    return null;
  }
  const ownerConvo = docs.find(isOwnerDoc) ?? docs[0];
  const humanCount = humanMemberCount(await listMembers(conversationId));
  return settingsOf(ownerConvo, humanCount);
}

const SETTINGS_HEADER = {
  mentions: 'only when mentioned',
  always: 'every message',
};

/** Why a shared chat's model changed: a person switched it, a fallback took over after a provider
 * failure, or the provider is out of balance. */
const SWITCH_REASONS = new Set(['operator', 'fallback', 'out_of_balance']);

const UNSPECIFIED_MODEL = 'another model';

/**
 * What model a selection names, without the ids that only bookkeep it. On the agents endpoint an
 * agent is the model; anywhere else `agent_id` is whatever the last saved turn left there (an
 * ephemeral `Endpoint__model___Endpoint`, or the id of an earlier agents selection), so the endpoint
 * and the model name it, and a spec further names a variant.
 */
function selectionIdentity(selection) {
  const s = selection ?? {};
  if (s.endpoint === 'agents' && s.agent_id) {
    return `agent:${s.agent_id}`;
  }
  if (s.assistant_id) {
    return `assistant:${s.assistant_id}:${s.model ?? ''}`;
  }
  const variant = s.spec && s.spec !== s.model ? `:${s.spec}` : '';
  return `${s.endpointType ?? s.endpoint ?? ''}:${s.endpoint ?? ''}:${s.model ?? ''}${variant}`;
}

/** The label a model spec carries in the endpoint's config, or its name when it carries none. */
function specLabel(spec, endpoint, endpointsConfig) {
  const specs = endpointsConfig?.[endpoint]?.models?.specs;
  const named = Array.isArray(specs) ? specs.find((entry) => entry?.name === spec) : undefined;
  return named?.label || named?.name || spec;
}

/**
 * The name a selection is shown under: an agent's or an assistant's own name, a spec's label,
 * else the model's label or id. `modelName` is what the picker showed the person who chose it.
 */
async function selectionName(selection, { modelName, endpointsConfig } = {}) {
  const s = selection ?? {};
  if (typeof modelName === 'string' && modelName) {
    return modelName;
  }
  try {
    if (s.endpoint === 'agents' && s.agent_id) {
      const agent = await Agent().findOne({ id: s.agent_id }, 'name').lean();
      if (agent?.name) {
        return agent.name;
      }
    } else if (s.assistant_id) {
      const assistant = await Assistant().findOne({ assistant_id: s.assistant_id }, 'name').lean();
      if (assistant?.name) {
        return s.model ? `${assistant.name} (${s.model})` : assistant.name;
      }
    }
  } catch (error) {
    logger.warn('[Collab] model name lookup failed', error?.message);
  }
  if (s.spec && s.endpoint !== 'agents') {
    return specLabel(s.spec, s.endpoint, endpointsConfig) ?? s.model ?? UNSPECIFIED_MODEL;
  }
  /* An endpoint's own label still names a selection that carries no model of its own. */
  const endpointLabel = endpointsConfig?.[s.endpoint]?.modelDisplayLabel || s.endpoint;
  return s.modelLabel || s.model || endpointLabel || UNSPECIFIED_MODEL;
}

/**
 * The line a model change leaves, in the shape letibot's own limit notice uses: from, to, why.
 * `Alex switched the model: Model A → Model B`; a fallback reads `Model A is out - now on Model B`,
 * a provider out of balance `Model A is out of balance - now on Model B`.
 */
function switchLineText({ reason, by, from, to }) {
  const known = (name) => (name && name !== UNSPECIFIED_MODEL ? name : null);
  const source = known(from) ?? UNSPECIFIED_MODEL;
  /* A side nothing names is left out rather than written as "another model". */
  if (reason !== 'out_of_balance' && reason !== 'fallback' && known(to) == null) {
    return known(from) ? `${by} switched the model from ${source}` : `${by} switched the model`;
  }
  if (reason === 'out_of_balance') {
    return `${source} is out of balance - now on ${to}`;
  }
  if (reason === 'fallback') {
    return `${source} is out - now on ${to}`;
  }
  if (known(from) == null) {
    return `${by} switched the model to ${to}`;
  }
  return `${by} switched the model: ${source} → ${to}`;
}

/** The line a settings change leaves in the chat: who changed what. */
function systemLineText(name, { repliesBefore, repliesAfter, modelSwitch }) {
  const lines = [];
  if (repliesAfter !== repliesBefore) {
    lines.push(`${name} set AI replies to: ${SETTINGS_HEADER[repliesAfter]}`);
  }
  if (modelSwitch) {
    lines.push(switchLineText({ ...modelSwitch, by: name }));
  }
  return lines.join('\n');
}

/**
 * A participant changes the chat's shared model or who the AI answers: the owner's document
 * (the source of truth) and every seat get the change, a live event reaches every open page,
 * and one system line records it in the chat.
 */
async function updateSettings({
  conversationId,
  user,
  patch = {},
  context = 'Collab.updateSettings',
  endpointsConfig,
}) {
  const actorId = String(user?.id ?? user?._id ?? '');
  const access = await resolveAccess(conversationId, actorId);
  if (access.role == null) {
    return { ok: false, status: 404, code: 'collab_not_found', message: 'Conversation not found' };
  }
  if (!access.shared) {
    return {
      ok: false,
      status: 409,
      code: 'collab_not_shared',
      message: 'Settings are shared only in a shared conversation.',
    };
  }
  const set = {};
  for (const field of SETTING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(patch, field)) {
      set[field] = patch[field] ?? null;
    }
  }
  if (patch.replies !== undefined) {
    if (!REPLIES_MODES.has(patch.replies)) {
      return { ok: false, status: 400, code: 'bad_replies', message: 'Unknown AI replies mode' };
    }
    set.collabReplies = patch.replies;
  }
  const { ownerConvo, ownerId } = access;
  const humanCount = access.humanCount ?? humanMemberCount(await listMembers(conversationId));
  const before = settingsOf(ownerConvo, humanCount);
  const nextDoc = applySelection(ownerConvo, set);
  const after = settingsOf(nextDoc, humanCount);

  const repliesChanged = after.replies !== before.replies;
  const fieldsChanged = Object.keys(set).some(
    (field) => field !== 'collabReplies' && !isSameSetting(ownerConvo?.[field], set[field]),
  );
  /* Only a change of model is announced. A saved turn rewrites `agent_id` on the sender's copy
   * (the ephemeral id of a custom endpoint), which is bookkeeping: every page would echo it back
   * as a second "switched the model" line. */
  const modelChanged =
    fieldsChanged && selectionIdentity(before.selection) !== selectionIdentity(after.selection);
  if (!repliesChanged && !fieldsChanged) {
    return { ok: true, settings: before, unchanged: true, message: null };
  }

  const update = selectionUpdate(set);
  if (repliesChanged) {
    update.$set = { ...update.$set, collabReplies: after.replies };
  }
  await Conversation().updateOne({ conversationId, user: ownerId }, update, { timestamps: false });
  await Conversation().updateMany(
    { conversationId, user: { $ne: ownerId }, collabOwner: ownerId },
    update,
    { timestamps: false },
  );

  const name = user?.name || user?.username || 'Someone';
  const modelSwitch = modelChanged
    ? {
        reason: 'operator',
        from: await selectionName(before.selection, { endpointsConfig }),
        to: await selectionName(after.selection, {
          modelName: patch.modelName,
          endpointsConfig,
        }),
      }
    : null;
  const text = systemLineText(name, {
    repliesBefore: before.replies,
    repliesAfter: after.replies,
    modelSwitch,
  });
  const message = text
    ? await saveSystemLine({
        conversationId,
        actorId,
        name,
        text,
        modelSwitch,
      })
    : null;
  publish(conversationId, {
    type: 'conversation_settings',
    settings: after,
    changed: [repliesChanged ? 'replies' : null, modelChanged ? 'model' : null].filter(Boolean),
    by: { id: actorId, kind: 'user', name },
    systemLine: text || undefined,
    message: message ?? undefined,
  });
  logger.debug(`[Collab] ${context}: ${text || 'unchanged'}`);
  return { ok: true, settings: after, message };
}

const isSameSetting = (a, b) => (a ?? null) === (b ?? null);

/**
 * The same event row for a model change nobody in the chat made: a fallback after a provider
 * failure, or a provider out of balance. `by` is who reports it, a daemon or a service.
 */
async function recordModelSwitch(conversationId, { reason, from, to, by } = {}) {
  /* Stored under a participant: a shared history reads only its authors' rows. */
  if (!SWITCH_REASONS.has(reason) || reason === 'operator' || !to || !by?.id) {
    return null;
  }
  const actorId = String(by.id);
  const text = switchLineText({ reason, from, to });
  return saveSystemLine({
    conversationId,
    actorId,
    name: by.name ?? 'System',
    text,
    modelSwitch: { reason, from: from ?? null, to },
  });
}

/**
 * The chat moves onto the deployment's fallback model because the one it ran is out. The change
 * lands the way an operator's switch does — the owner's document and every seat — but the line it
 * leaves names the provider, and exactly one row is written.
 */
async function switchToFallback({ conversationId, user, fallback, endpointsConfig }) {
  const actorId = String(user?.id ?? user?._id ?? '');
  const access = await resolveAccess(conversationId, actorId);
  if (access.role == null) {
    return { ok: false, status: 404, code: 'collab_not_found', message: 'Conversation not found' };
  }

  const before = selectionOf(access.ownerConvo ?? access.seat);
  /* Everything a selection names is set, so nothing of the old one survives beside the new: a
   * chat that ran a spec leaves it, and an agent or assistant id is dropped for a plain model. */
  const selection = {
    endpoint: fallback?.endpoint,
    endpointType: fallback?.endpointType ?? null,
    model: fallback?.model,
    spec: fallback?.spec ?? null,
    modelLabel: fallback?.label ?? fallback?.model,
    agent_id: null,
    assistant_id: null,
  };
  if (selectionIdentity(before) === selectionIdentity({ ...before, ...selection })) {
    return { ok: true, unchanged: true, selection: before, message: null };
  }

  const set = {};
  for (const field of SETTING_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(selection, field)) {
      set[field] = selection[field] ?? null;
    }
  }
  if (access.shared) {
    const { ownerId } = access;
    await Conversation().updateOne({ conversationId, user: ownerId }, selectionUpdate(set), {
      timestamps: false,
    });
    await Conversation().updateMany(
      { conversationId, user: { $ne: ownerId }, collabOwner: ownerId },
      selectionUpdate(set),
      { timestamps: false },
    );
  } else {
    await Conversation().updateOne({ conversationId, user: actorId }, selectionUpdate(set), {
      timestamps: false,
    });
  }

  const name = user?.name || user?.username || 'System';
  const message = await recordModelSwitch(conversationId, {
    reason: 'fallback',
    from: await selectionName(before, { endpointsConfig }),
    to: await selectionName(selection, {
      modelName: selection.modelLabel,
      endpointsConfig,
    }),
    by: { id: actorId, name },
  });
  const settings = settingsOf(applySelection(access.ownerConvo ?? {}, set), access.humanCount ?? 1);
  publish(conversationId, {
    type: 'conversation_settings',
    settings,
    changed: ['model'],
    by: { id: actorId, kind: 'service', name },
    systemLine: message?.text,
    message: message ?? undefined,
  });
  /* The selection the chat now has: a field it no longer carries is absent, never null, so a
   * page that spreads it onto its own conversation stays a conversation the client can send. */
  return { ok: true, selection: settings.selection, message };
}

/**
 * One small line in the chat for a settings change or a refused turn: a user-side row the model
 * never reads (metadata.collabSystem), saved once and announced on the live bus.
 */
async function saveSystemLine({ conversationId, actorId, by, name, text, modelSwitch, kind }) {
  const latest = await Message()
    .findOne({ conversationId }, 'messageId')
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  const metadata = {
    collabSystem: {
      kind: kind ?? (modelSwitch ? 'model' : 'replies'),
      text,
      by: by ?? { id: actorId, name },
      at: Date.now(),
      ...(modelSwitch ? { switch: modelSwitch } : {}),
    },
    humanOnly: true,
  };
  const doc = {
    messageId: crypto.randomUUID(),
    conversationId,
    parentMessageId: latest?.messageId ?? '00000000-0000-4000-8000-000000000000',
    isCreatedByUser: true,
    isUserSubmitted: false,
    sender: 'System',
    text,
    user: actorId,
    metadata,
    unfinished: false,
    error: false,
  };
  const saved = await Message().create(doc);
  const plain = typeof saved?.toObject === 'function' ? saved.toObject() : saved;
  const [shown] = await attachAuthors([plain]);
  return shown ?? plain;
}

/** What the history says about a turn this chat refused: one line both sides can read. */
const REFUSAL_TEXTS = {
  collab_busy: (name) => `${name}’s message was not sent: another turn was still generating.`,
  collab_not_addressed: (name) =>
    `${name}’s message was not sent: this chat answers only when the bot is mentioned.`,
  collab_foreign_turn: (name) =>
    `${name} tried to change a turn someone else started; nothing was changed.`,
  convo_access: (name) => `${name}’s message was not sent: they are not part of this chat.`,
  not_member: (name) => `${name} is not part of this chat; their message was not sent.`,
};

/**
 * A turn this chat refused: one warning an operator can find, and one small line in the history
 * every participant reads. A refusal nobody can see afterwards is the same as no refusal at all.
 */
async function refuseTurn({ conversationId, user, type, status }) {
  const userId = String(user?.id ?? user?._id ?? '');
  const name = user?.name || user?.username || 'A participant';
  logger.warn(`[Collab] refused a turn: ${type}`, {
    conversationId,
    userId,
    type,
    status,
  });
  const text = REFUSAL_TEXTS[type]?.(name);
  if (!text || !conversationId) {
    return null;
  }
  try {
    const access = await resolveAccess(conversationId, userId);
    const ownerConvo = access.ownerConvo;
    if (!ownerConvo) {
      return null;
    }
    /* A shared history reads only its participants' rows: a participant writes their own,
     * anyone else is stored under the owner so the chat they wrote to still shows it. */
    const actorId = getAuthorIds(ownerConvo).includes(userId) ? userId : String(ownerConvo.user);
    const message = await saveSystemLine({
      conversationId,
      actorId,
      by: { id: userId, name },
      name,
      text,
      kind: 'refused',
    });
    publish(conversationId, { type: 'message', message });
    return message;
  } catch (error) {
    logger.error('[Collab] could not record a refused turn', error);
    return null;
  }
}

/** The owner removed someone: their seat goes and their live stream is closed. */
async function seatRemoved(conversationId, userId) {
  await dropSeat(conversationId, String(userId));
  publish(conversationId, { type: 'member_removed', userId: String(userId) });
}

/** A member leaves: their membership and seat go, their messages stay in the history. */
async function leave(conversationId, userId) {
  if (enabled()) {
    await getSocial().leave(conversationId, String(userId));
  }
  await dropSeat(conversationId, userId);
  publish(conversationId, { type: 'members' });
}

/** Leaves every conversation shared with this user, keeping their messages in each history. */
async function leaveAll(userId) {
  const seats = await Conversation()
    .find({ user: userId, collabOwner: { $exists: true, $nin: [null, userId] } }, 'conversationId')
    .lean();
  for (const seat of seats) {
    await leave(seat.conversationId, userId);
  }
}

/**
 * The owner deleted a shared conversation: the other participants' rows and seats go too,
 * and so does the membership, so nobody keeps half a conversation.
 */
async function dissolve(conversationId, ownerId) {
  const others = { conversationId, user: { $ne: ownerId } };
  await mongoose.models.Message.deleteMany(others);
  await Conversation().deleteMany({ ...others, collabOwner: ownerId });
  if (enabled()) {
    const members = await getSocial().listMembers(conversationId);
    for (const member of members ?? []) {
      if (member.role === 'member') {
        await getSocial().removeMember(conversationId, String(ownerId), String(member.userId));
      }
    }
  }
  publish(conversationId, { type: 'deleted' });
}

/**
 * Fork, duplicate and public share links copy one user's rows, which would cut a shared
 * history apart; they answer 409 for shared conversations. True when the response was sent.
 */
async function rejectIfShared(req, res, conversationId) {
  if (!enabled() || typeof conversationId !== 'string' || !conversationId) {
    return false;
  }
  const own = await Conversation()
    .findOne({ conversationId, user: req.user.id }, 'collabOwner')
    .lean();
  if (!own?.collabOwner) {
    return false;
  }
  res.status(409).json({
    type: 'collab_unsupported',
    message: 'Not available for shared conversations.',
  });
  return true;
}

/**
 * Everyone whose rows belong to the shared history: the owner and every member ever admitted.
 * Rows other users wrote under this conversationId (a refused request, say) stay out.
 */
function getAuthorIds(ownerConvo) {
  if (!ownerConvo) {
    return [];
  }
  return [...new Set([String(ownerConvo.user), ...(ownerConvo.collabAuthors ?? []).map(String)])];
}

/** History of a shared conversation: every author's rows, not only the caller's. */
function sharedHistoryFilter(filter, authorIds) {
  return { ...filter, user: { $in: authorIds } };
}

/** Display identity of each author id; persona members are resolved by the Social graph. */
async function getAuthors(userIds) {
  const ids = [...new Set(userIds.filter(Boolean).map(String))];
  const authors = new Map();
  const objectIds = ids.filter((id) => mongoose.isValidObjectId(id));
  if (objectIds.length === 0) {
    return authors;
  }
  const users = await User()
    .find({ _id: { $in: objectIds } }, 'name username avatar')
    .lean();
  for (const user of users) {
    const id = String(user._id);
    authors.set(id, {
      id,
      kind: 'user',
      name: user.name || user.username || 'User',
      ...(user.avatar ? { avatar: user.avatar } : {}),
    });
  }
  return authors;
}

/** Adds `author` to each human message so every participant sees who wrote it. */
async function attachAuthors(messages) {
  const humanIds = messages.filter((m) => m.isCreatedByUser && m.user).map((m) => m.user);
  const authors = await getAuthors(humanIds);
  return messages.map((message) => {
    const { user, ...rest } = message;
    const author = message.isCreatedByUser ? authors.get(String(user)) : undefined;
    return author ? { ...rest, author } : rest;
  });
}

/** Prefixes `Name: ` so the model can tell participants apart; any provider accepts it. */
function prependAuthor(formattedMessage, name) {
  if (!name || formattedMessage == null) {
    return formattedMessage;
  }
  const prefix = `${name}: `;
  const { content } = formattedMessage;
  if (typeof content === 'string') {
    formattedMessage.content = prefix + content;
    return formattedMessage;
  }
  if (Array.isArray(content)) {
    const first = content.findIndex(
      (part) => part?.type === 'text' && typeof part.text === 'string',
    );
    if (first >= 0) {
      content[first] = { ...content[first], text: prefix + content[first].text };
    } else {
      content.unshift({ type: 'text', text: prefix.trim() });
    }
  }
  return formattedMessage;
}

const MAX_SHARED_FILE_MESSAGES = 20;

/**
 * A file attached to a message of a shared conversation the viewer takes part in. Files live
 * under their author's own user id (an image path, an upload path, a record), so a message
 * that attaches one is the only claim another participant has to it. `ownerId` pins whose
 * path or record it is, so nobody reaches a file by naming it in a message of their own.
 * @returns {Promise<{ conversationId: string, authorId: string } | null>}
 */
async function sharedFileAccess({ userId, ownerId, fileId, filepaths } = {}) {
  if (!enabled() || !userId) {
    return null;
  }
  const Message = mongoose.models?.Message;
  if (!Message) {
    return null;
  }
  const paths = [...new Set((filepaths ?? []).filter((p) => typeof p === 'string' && p))];
  const alternatives = [];
  if (fileId) {
    alternatives.push({ 'attachments.file_id': fileId }, { 'files.file_id': fileId });
  }
  for (const p of paths) {
    alternatives.push({ 'attachments.filepath': p }, { 'files.filepath': p });
  }
  if (alternatives.length === 0) {
    return null;
  }
  const filter = { $or: alternatives };
  if (ownerId != null) {
    filter.user = String(ownerId);
  }
  const rows = await Message.find(filter, 'conversationId user')
    .limit(MAX_SHARED_FILE_MESSAGES)
    .lean();
  for (const row of rows) {
    const access = await resolveAccess(row.conversationId, userId);
    if (access.role == null || !access.shared) {
      continue;
    }
    const authorId = String(row.user);
    if (!getAuthorIds(access.ownerConvo).includes(authorId)) {
      continue;
    }
    if (ownerId != null && authorId !== String(ownerId)) {
      continue;
    }
    return { conversationId: row.conversationId, authorId };
  }
  return null;
}

/* Live events. In-process: every subscriber of a conversation hears every event published on
 * this server instance. Deployments with several API replicas need a shared bus here. */
const bus = new EventEmitter();
bus.setMaxListeners(0);

function publish(conversationId, event) {
  if (!conversationId || bus.listenerCount(conversationId) === 0) {
    return;
  }
  bus.emit(conversationId, { ...event, conversationId, at: Date.now() });
}

function subscribe(conversationId, listener) {
  installSettledHook();
  bus.on(conversationId, listener);
  return () => bus.off(conversationId, listener);
}

/* Floor: one generation per shared conversation. Human turns run as generation jobs (one per
 * conversation, keyed by its id); persona turns take the floor here and yield to humans. */
const floors = new Map();

const ACTIVE_JOB_STATUSES = new Set(['running', 'requires_action']);

function getJobManager() {
  return require('@librechat/api').GenerationJobManager;
}

async function getActiveJob(conversationId) {
  const job = await getJobManager().getJob(conversationId);
  return job && ACTIVE_JOB_STATUSES.has(job.status) ? job : null;
}

/**
 * Takes the floor for a non-request speaker (a persona). Null when anyone is generating.
 * `onPreempt` is called when a human posts; the holder must stop and release.
 */
async function tryAcquireFloor(conversationId, holder, { onPreempt } = {}) {
  if (floors.has(conversationId) || (await getActiveJob(conversationId))) {
    return null;
  }
  if (floors.has(conversationId)) {
    return null;
  }
  const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  floors.set(conversationId, { token, holder, onPreempt });
  publish(conversationId, { type: 'floor', holder });
  return token;
}

function releaseFloor(conversationId, token) {
  const floor = floors.get(conversationId);
  if (floor && floor.token === token) {
    floors.delete(conversationId);
    publish(conversationId, { type: 'floor_released', holder: floor.holder });
  }
}

function getFloor(conversationId) {
  return floors.get(conversationId)?.holder ?? null;
}

const humanActivityListeners = new Set();

/** Persona schedulers register here to hold back while a human types or posts. */
function onHumanActivity(listener) {
  humanActivityListeners.add(listener);
  return () => humanActivityListeners.delete(listener);
}

function notifyHumanActivity(conversationId, actor) {
  for (const listener of humanActivityListeners) {
    try {
      listener(conversationId, actor);
    } catch (error) {
      logger.error('[Collab] human activity listener failed', error);
    }
  }
}

/** A human is typing: personas hold back, the others see an indicator. */
function humanTyping(conversationId, actor) {
  notifyHumanActivity(conversationId, actor);
  publish(conversationId, { type: 'typing', actor });
}

/** A human is about to speak: stop the persona holding the floor and tell the scheduler. */
function preemptFloor(conversationId, actor) {
  notifyHumanActivity(conversationId, actor);
  const floor = floors.get(conversationId);
  if (floor) {
    floors.delete(conversationId);
    try {
      floor.onPreempt?.();
    } catch (error) {
      logger.error('[Collab] floor preempt handler failed', error);
    }
  }
  publish(conversationId, { type: 'human_turn', actor });
}

/**
 * Admission for a human turn in a shared conversation: another human's generation in progress
 * is rejected with 409, a persona turn in progress is pre-empted.
 * @returns {Promise<{ ok: true } | { ok: false, status: number, body: object }>}
 */
async function admitHumanTurn({ conversationId, user }) {
  const job = await getActiveJob(conversationId);
  if (job && job.metadata?.userId !== user.id) {
    const authors = await getAuthors([job.metadata?.userId]);
    const name = authors.get(String(job.metadata?.userId))?.name ?? 'Another participant';
    await refuseTurn({ conversationId, user, type: 'collab_busy', status: 409 });
    return {
      ok: false,
      status: 409,
      body: {
        type: 'collab_busy',
        error: 'collab_busy',
        message: `${name}'s turn is still generating. Send again when it finishes.`,
      },
    };
  }
  preemptFloor(conversationId, { kind: 'user', id: user.id, name: user.name || user.username });
  return { ok: true };
}

let settledHookInstalled = false;

/** One saved row on the live bus, shaped as the history read shapes it (author, no user). */
async function publishSavedMessage(conversationId, message) {
  const plain = typeof message?.toObject === 'function' ? message.toObject() : message;
  const [shown] = await attachAuthors([plain]);
  publish(conversationId, { type: 'message', message: shown ?? plain });
}

/**
 * Announces every saved message of a conversation somebody is listening to. Only a shared
 * conversation has subscribers on the bus, so an owner-only chat costs one listener check.
 * Runs off the save path: a slow read never slows or fails a chat turn.
 */
function installCollabHooks(methods) {
  if (!methods || typeof methods.saveMessage !== 'function' || methods.saveMessage.__collabHook) {
    return methods;
  }
  const saveMessage = methods.saveMessage;
  const wrapped = async function (ctx, params, metadata) {
    const saved = await saveMessage.call(this, ctx, params, metadata);
    const conversationId = saved?.conversationId ?? params?.conversationId;
    if (saved && conversationId && bus.listenerCount(conversationId) > 0) {
      setImmediate(() => {
        publishSavedMessage(conversationId, saved).catch((error) =>
          logger.warn('[Collab] live message publish failed', error?.message),
        );
      });
    }
    return saved;
  };
  wrapped.__collabHook = true;
  methods.saveMessage = wrapped;
  return methods;
}

/** Tells participants when any generation in a conversation ends. */
function installSettledHook() {
  if (settledHookInstalled) {
    return;
  }
  settledHookInstalled = true;
  getJobManager().onGenerationSettled((event) => {
    publish(event.conversationId, {
      type: 'generation_done',
      userId: event.userId,
      status: event.status,
    });
  });
}

module.exports = {
  enabled,
  getSocial,
  listMembers,
  isParticipant,
  getSharedActiveJobIds,
  isSeat,
  isOwnerDoc,
  resolveAccess,
  selectionOf,
  selectionIdentity,
  SETTING_FIELDS,
  effectiveReplies,
  settingsOf,
  readSettings,
  getRepliesMode,
  updateSettings,
  switchToFallback,
  recordModelSwitch,
  refuseTurn,
  applyDefaultReplies,
  ensureSeat,
  markShared,
  dropSeat,
  leave,
  seatAdded,
  seatRemoved,
  leaveAll,
  dissolve,
  sharedHistoryFilter,
  getAuthorIds,
  rejectIfShared,
  getAuthors,
  attachAuthors,
  prependAuthor,
  publish,
  subscribe,
  tryAcquireFloor,
  releaseFloor,
  getFloor,
  preemptFloor,
  onHumanActivity,
  humanTyping,
  admitHumanTurn,
  getActiveJob,
  installSettledHook,
  sharedFileAccess,
  installCollabHooks,
};
