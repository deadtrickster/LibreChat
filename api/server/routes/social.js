/**
 * Social graph REST API: contacts, groups and conversation membership.
 * Every route needs a session; all but /enabled answer 404 while ARANGO_URL is unset.
 */
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { logger } = require('@librechat/data-schemas');
const { buildMessageFiles } = require('@librechat/api');
const {
  roleCan,
  RoleCapability,
  addressedPersona,
  resolveMentions,
} = require('librechat-data-provider');
const { requireJwtAuth } = require('~/server/middleware');
const { getConvo, getFiles, getMessages, saveMessage } = require('~/models');
const Social = require('~/server/services/Social');
const Collab = require('~/server/services/Collab');

const router = express.Router();
router.use(requireJwtAuth);

const userIdOf = (req) => req.user?.id ?? req.user?._id?.toString();

router.get('/enabled', (_req, res) => res.json({ enabled: Social.isEnabled() }));

router.use((_req, res, next) => {
  if (!Social.isEnabled()) {
    return res.status(404).json({ error: 'social graph is not enabled' });
  }
  next();
});

/** Wraps a handler: SocialError maps to its status, anything else is a 500. */
const handle = (fn) => async (req, res) => {
  try {
    const result = await fn(req, userIdOf(req));
    if (!res.headersSent) {
      res.json(result === undefined ? { ok: true } : result);
    }
  } catch (error) {
    if (error instanceof Social.SocialError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error('[social] request failed', error);
    res.status(500).json({ error: 'social graph request failed' });
  }
};

const badRequest = (message) => new Social.SocialError(400, message);
const TEXT_MAX = 20000;
const ID_PATTERN = /^[\w-]{1,64}$/;
const NO_PARENT = '00000000-0000-4000-8000-000000000000';
const MEMBERS_UNAVAILABLE = 'This chat’s member list could not be read. Try again in a moment.';

/** The file ids a posted message references; the client's extra fields are never trusted. */
function requestedFileIds(body) {
  if (!Array.isArray(body?.files)) {
    return [];
  }
  return body.files
    .map((file) => file?.file_id)
    .filter((fileId) => typeof fileId === 'string' && fileId.length > 0 && fileId.length <= 128);
}

/**
 * The files a post carries: uploaded first through the files API, then named here by id.
 * Only the sender's own records are attached - another user's id is dropped, as a turn does.
 */
async function postedFiles(fileIds, user, userId) {
  if (fileIds.length === 0) {
    return [];
  }
  const records =
    (await getFiles({
      file_id: { $in: [...new Set(fileIds)] },
      user: userId,
      ...(user?.tenantId != null && { tenantId: user.tenantId }),
    })) ?? [];
  /** Ownership is checked here too: the claim on a file is its record, not its id in a body. */
  const mine = records.filter((file) => file?.user != null && String(file.user) === String(userId));
  return buildMessageFiles(
    fileIds.map((file_id) => ({ file_id })),
    mine,
  );
}

router.get(
  '/contacts',
  handle((_req, me) => Social.listContacts(me)),
);
const family = () => require('~/server/services/Assistant/family');
const canContact = (req) => roleCan(req.user?.role, RoleCapability.contacts);
const notOffered = () => new Social.SocialError(403, 'Not available for this account');

/**
 * A child's role neither sends nor answers contact requests: what reaches it is listed to its
 * guardians instead, each row naming the child (`forKid`), and a guardian answers for it.
 */
router.get(
  '/contacts/requests',
  handle(async (req, me) => {
    if (!canContact(req)) {
      return { incoming: [], outgoing: [] };
    }
    const own = await Social.listRequests(me);
    for (const kidId of await family().kidsOf(me)) {
      const { incoming } = await Social.listRequests(kidId);
      own.incoming.push(...incoming.map((row) => ({ ...row, forKid: String(kidId) })));
    }
    return own;
  }),
);
router.post(
  '/contacts/requests',
  handle((req, me) => {
    if (!canContact(req)) {
      throw notOffered();
    }
    const { to, relation } = req.body ?? {};
    if (typeof to !== 'string' || !to.trim()) {
      throw badRequest('to is required');
    }
    return Social.requestContact(me, to, relation ?? 'other');
  }),
);
router.post(
  '/contacts/requests/:id',
  handle(async (req, me) => {
    if (typeof req.body?.accept !== 'boolean') {
      throw badRequest('accept must be a boolean');
    }
    const forKid = req.body?.forKid;
    if (typeof forKid === 'string' && forKid !== '') {
      if (!canContact(req) || !(await family().isGuardianOf(me, forKid))) {
        throw notOffered();
      }
      await Social.respondContact(req.params.id, forKid, req.body.accept);
      return;
    }
    if (!canContact(req)) {
      throw notOffered();
    }
    await Social.respondContact(req.params.id, me, req.body.accept);
  }),
);
router.delete(
  '/contacts/:userId',
  handle(async (req, me) => {
    await Social.removeContact(me, req.params.userId);
  }),
);

router.get(
  '/groups',
  handle((_req, me) => Social.listGroups(me)),
);
router.post(
  '/groups',
  handle((req, me) => Social.createGroup(me, req.body?.name)),
);
router.delete(
  '/groups/:id',
  handle(async (req, me) => {
    await Social.deleteGroup(me, req.params.id);
  }),
);
router.post(
  '/groups/:id/members',
  handle(async (req, me) => {
    if (typeof req.body?.userId !== 'string') {
      throw badRequest('userId is required');
    }
    await Social.addToGroup(me, req.params.id, req.body.userId);
  }),
);
router.delete(
  '/groups/:id/members/:userId',
  handle(async (req, me) => {
    await Social.removeFromGroup(me, req.params.id, req.params.userId);
  }),
);

router.get(
  '/conversations/shared',
  handle(async (_req, me) => {
    const rows = await Social.sharedConversations(me);
    return Promise.all(
      rows.map(async ({ conversationId, owner }) => {
        const convo = await getConvo(owner, conversationId).catch(() => null);
        return {
          conversationId,
          owner,
          title: convo?.title ?? null,
          updatedAt: convo?.updatedAt ?? null,
        };
      }),
    );
  }),
);
router.get(
  '/conversations/:id/members',
  handle(async (req, me) => {
    if (!(await Social.isMember(req.params.id, me))) {
      throw new Social.SocialError(403, 'not a member of this conversation');
    }
    const members = await Social.listMembers(req.params.id);
    if (members.length > 0) {
      return members;
    }
    // Not shared yet: the caller owns it, named as the dialog would name any member.
    return [{ userId: me, name: req.user?.name, username: req.user?.username, role: 'owner' }];
  }),
);
router.post(
  '/conversations/:id/members',
  handle(async (req, me) => {
    const { userId, groupId } = req.body ?? {};
    let added;
    if (typeof groupId === 'string' && groupId) {
      added = await Social.addGroup(req.params.id, me, groupId);
    } else if (typeof userId === 'string' && userId) {
      await Social.addMember(req.params.id, me, userId);
      added = { added: [userId] };
    } else {
      throw badRequest('userId or groupId is required');
    }
    await Collab.seatAdded(req.params.id, me, added?.added ?? []);
    return added;
  }),
);
router.delete(
  '/conversations/:id/members/:userId',
  handle(async (req, me) => {
    await Social.removeMember(req.params.id, me, req.params.userId);
    await Collab.seatRemoved(req.params.id, req.params.userId);
  }),
);
router.post(
  '/conversations/:id/leave',
  handle(async (req, me) => {
    await Social.leave(req.params.id, me);
    await Collab.seatRemoved(req.params.id, me);
  }),
);

/**
 * A human message for the people of a conversation: saved under its author once and sent
 * to every participant, with no model turn and no persona round. Every typed `@name` is
 * resolved against the people here, the sender's accepted contacts and the personas; a
 * contact who is not in the chat yet is invited by the owner, and a member who names one
 * gets a note instead.
 */
router.post(
  '/conversations/:id/messages',
  handle(async (req, me) => {
    const conversationId = req.params.id;
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const fileIds = requestedFileIds(req.body);
    if (text.length > TEXT_MAX) {
      throw badRequest('text is too long');
    }
    if (!text && fileIds.length === 0) {
      throw badRequest('text is required');
    }
    const access = await Collab.resolveAccess(conversationId, me);
    /* A member list that cannot be read is not a list without this person in it. */
    if (access.unavailable) {
      throw new Social.SocialError(503, MEMBERS_UNAVAILABLE);
    }
    if (access.role == null) {
      await Collab.refuseTurn({ conversationId, user: req.user, type: 'not_member', status: 404 });
      throw new Social.SocialError(404, 'Conversation not found');
    }
    const members = await Collab.listMembers(conversationId);
    if (members == null) {
      throw new Social.SocialError(503, MEMBERS_UNAVAILABLE);
    }
    const files = await postedFiles(fileIds, req.user, me);
    if (!text && files.length === 0) {
      throw badRequest('text is required');
    }
    const admission = await Collab.admitHumanTurn({ conversationId, user: req.user });
    if (!admission.ok) {
      req.res.status(admission.status).json(admission.body);
      return;
    }

    const peopleInChat = members
      .filter((m) => m.role !== 'persona' && m.userId)
      .map((m) => ({ userId: String(m.userId), name: m.name, username: m.username }));
    const personaMembers = members
      .filter((m) => m.role === 'persona' && m.personaId)
      .map((m) => ({ personaId: m.personaId, name: m.name ?? '' }));
    const contacts = await Social.listContacts(me);
    const candidates = new Map();
    for (const person of [...peopleInChat, ...contacts]) {
      const userId = String(person.userId ?? '');
      if (userId && !candidates.has(userId)) {
        candidates.set(userId, { userId, name: person.name, username: person.username });
      }
    }
    const resolved = resolveMentions(text, {
      people: [...candidates.values()],
      personas: personaMembers,
    });

    const memberIds = new Set(peopleInChat.map((p) => p.userId));
    const invited = [];
    const notices = [];
    for (const person of resolved.people) {
      if (memberIds.has(person.userId)) {
        continue;
      }
      const name = person.name || person.username || '';
      if (access.role !== 'owner') {
        notices.push({ code: 'only_owner_can_invite', userId: person.userId, name });
        continue;
      }
      try {
        await Social.addMember(conversationId, me, person.userId);
        invited.push(person.userId);
        memberIds.add(person.userId);
      } catch (error) {
        if (error instanceof Social.SocialError && error.status === 409) {
          memberIds.add(person.userId);
          continue;
        }
        logger.warn('[social] typed mention invite failed', error?.message);
        notices.push({ code: 'invite_failed', userId: person.userId, name });
      }
    }
    if (invited.length > 0) {
      await Collab.seatAdded(conversationId, me, invited);
    }

    const { messageId, parentMessageId } = req.body ?? {};
    let parent = ID_PATTERN.test(parentMessageId ?? '') ? parentMessageId : null;
    if (!parent) {
      const history = await getMessages({ conversationId });
      const last = [...history].sort(
        (a, b) => new Date(a.createdAt ?? 0) - new Date(b.createdAt ?? 0),
      )[history.length - 1];
      parent = last?.messageId ?? NO_PARENT;
    }
    /** Only an explicit `@name` or name keeps the persona floor in play: a question mark in a
     * message to people is still a message to people. */
    const personaHit = personaMembers.length > 0 ? addressedPersona(text, personaMembers) : null;
    const addressed = personaHit?.reason === 'mention' || personaHit?.reason === 'name';
    const message = {
      messageId: ID_PATTERN.test(messageId ?? '') ? messageId : uuidv4(),
      conversationId,
      parentMessageId: parent,
      isCreatedByUser: true,
      sender: 'User',
      text,
      ...(files.length > 0 && { files }),
      user: me,
      unfinished: false,
      error: false,
      ...(!addressed && { metadata: { humanOnly: true } }),
    };
    const saved =
      (await saveMessage({ userId: me }, message, { context: 'social.postMessage' })) ?? message;
    const plain = typeof saved.toObject === 'function' ? saved.toObject() : saved;
    const [shown] = await Collab.attachAuthors([plain]);
    Collab.publish(conversationId, { type: 'message', message: shown ?? plain });
    return { message: shown ?? plain, invited, notices };
  }),
);

module.exports = router;
