/**
 * Social graph REST API: contacts, groups and conversation membership.
 * Every route needs a session; all but /enabled answer 404 while ARANGO_URL is unset.
 */
const express = require('express');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const { getConvo } = require('~/models');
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
    res.json(result === undefined ? { ok: true } : result);
  } catch (error) {
    if (error instanceof Social.SocialError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error('[social] request failed', error);
    res.status(500).json({ error: 'social graph request failed' });
  }
};

const badRequest = (message) => new Social.SocialError(400, message);

router.get(
  '/contacts',
  handle((_req, me) => Social.listContacts(me)),
);
router.get(
  '/contacts/requests',
  handle((_req, me) => Social.listRequests(me)),
);
router.post(
  '/contacts/requests',
  handle((req, me) => {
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
    return members.length > 0 ? members : [{ userId: me, role: 'owner' }];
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

module.exports = router;
