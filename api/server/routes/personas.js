const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { logger } = require('@librechat/data-schemas');
const { requireJwtAuth } = require('~/server/middleware');
const Personas = require('~/server/services/Personas');
const { buildAnswer } = require('~/server/services/Personas/cards');

/** A conversation with a persona is shared: the live layer and author names switch on. */
async function markShared(conversationId, ownerId) {
  try {
    await require('~/server/services/Collab').markShared(conversationId, ownerId);
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') {
      logger.warn('[personas] could not mark the conversation shared', error?.message);
    }
  }
}

const ID_PATTERN = /^[\w-]{1,64}$/;
const TEXT_MAX = 20000;

function createPersonasRouter({
  service,
  floor,
  isEnabled = Personas.isEnabled,
  canRead,
  live,
  messages,
  cardStore,
} = {}) {
  const router = express.Router();
  const collab = () => live ?? require('~/server/services/Collab');
  const db = () => messages ?? require('~/models');
  /** Card answers read the shared history, save as the answering person and go out live. */
  const cardsStore = () =>
    cardStore ?? {
      getMessages: (conversationId) => db().getMessages({ conversationId }),
      saveMessage: (userId, message) =>
        db().saveMessage({ userId }, message, { context: 'Personas.cards.answer' }),
      publish: (conversationId, event) => collab().publish(conversationId, event),
    };
  const svc = () => service ?? Personas.getService();
  const getFloor = () => floor ?? require('~/server/services/Personas/runtime').getFloor();

  const isMember = async (conversationId, userId) => {
    if (canRead) {
      return canRead(conversationId, userId);
    }
    const { getConvo } = require('~/models');
    if (await getConvo(userId, conversationId)) {
      return true;
    }
    try {
      return (await require('~/server/services/Social').isMember(conversationId, userId)) === true;
    } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') {
        throw error;
      }
      return false;
    }
  };

  const handle = (fn) => async (req, res) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) {
        res.json(result);
      }
    } catch (error) {
      const status = error?.status ?? 500;
      if (status >= 500) {
        logger.error('[personas] request failed', error);
      }
      res.status(status).json({ error: status >= 500 ? 'Internal error' : error.message });
    }
  };

  const readable = async (req) => {
    if (!(await isMember(req.params.conversationId, req.user.id))) {
      throw new Personas.PersonaError(404, 'Conversation not found');
    }
  };

  router.get('/enabled', (_req, res) => res.json({ enabled: isEnabled() }));

  router.use((req, res, next) =>
    isEnabled() ? next() : res.status(404).json({ error: 'Not found' }),
  );
  router.use(requireJwtAuth);

  router.get(
    '/conversations/:conversationId/personas',
    handle(async (req) => {
      await readable(req);
      const list = await svc().personasIn(req.params.conversationId);
      return list.map(Personas.publicPersona);
    }),
  );
  router.post(
    '/conversations/:conversationId/personas',
    handle(async (req) => {
      const { conversationId } = req.params;
      const added = await svc().addPersona(conversationId, req.user.id, req.body?.personaId);
      await markShared(conversationId, req.user.id);
      return added;
    }),
  );
  router.delete(
    '/conversations/:conversationId/personas/:personaId',
    handle((req) =>
      svc().removePersona(req.params.conversationId, req.user.id, req.params.personaId),
    ),
  );
  /**
   * A human message to the personas of a conversation: saved under its author with no model
   * turn of its own; the saved-message hook hands it to the floor.
   */
  router.post(
    '/conversations/:conversationId/messages',
    handle(async (req, res) => {
      await readable(req);
      const { conversationId } = req.params;
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text || text.length > TEXT_MAX) {
        throw new Personas.PersonaError(400, 'text is required');
      }
      const admission = await collab().admitHumanTurn({ conversationId, user: req.user });
      if (!admission.ok) {
        res.status(admission.status).json(admission.body);
        return;
      }
      const { messageId, parentMessageId, addressedPersonaId } = req.body;
      let parent = ID_PATTERN.test(parentMessageId ?? '') ? parentMessageId : null;
      if (!parent) {
        const history = await db().getMessages({ conversationId });
        const last = [...history].sort(
          (a, b) => new Date(a.createdAt ?? 0) - new Date(b.createdAt ?? 0),
        )[history.length - 1];
        parent = last?.messageId ?? '00000000-0000-0000-0000-000000000000';
      }
      const message = {
        messageId: ID_PATTERN.test(messageId ?? '') ? messageId : uuidv4(),
        conversationId,
        parentMessageId: parent,
        isCreatedByUser: true,
        sender: 'User',
        text,
        user: req.user.id,
        unfinished: false,
        error: false,
        ...(ID_PATTERN.test(addressedPersonaId ?? '') && { metadata: { addressedPersonaId } }),
      };
      const saved =
        (await db().saveMessage({ userId: req.user.id }, message, {
          context: 'personas.postMessage',
        })) ?? message;
      const plain = typeof saved.toObject === 'function' ? saved.toObject() : saved;
      const [shown] = await collab().attachAuthors([plain]);
      collab().publish(conversationId, { type: 'message', message: shown ?? plain });
      return { message: shown ?? plain };
    }),
  );
  router.get(
    '/conversations/:conversationId/floor',
    handle(async (req) => {
      await readable(req);
      return getFloor().getSettings(req.params.conversationId);
    }),
  );
  router.patch(
    '/conversations/:conversationId/floor',
    handle(async (req) => {
      await svc().assertConversationOwner(req.params.conversationId, req.user.id);
      return getFloor().updateSettings(req.params.conversationId, req.body ?? {});
    }),
  );

  router.post(
    '/conversations/:conversationId/cards/:cardId/answer',
    handle(async (req, res) => {
      await readable(req);
      const { conversationId, cardId } = req.params;
      const store = cardsStore();
      const messages = await store.getMessages(conversationId);
      const message = buildAnswer({
        messages,
        cardId,
        choices: req.body?.choices,
        user: req.user,
      });
      const saved = (await store.saveMessage(String(req.user.id), message)) ?? message;
      const {
        user: _user,
        _id,
        __v,
        ...plain
      } = typeof saved.toObject === 'function' ? saved.toObject() : saved;
      const by = message.metadata.cardAnswer.by;
      const out = { ...plain, author: { id: by.id, kind: 'user', name: by.name } };
      store.publish(conversationId, { type: 'message', message: out, userId: by.id });
      res.status(201).json(out);
    }),
  );

  router.get(
    '/',
    handle((req) => svc().listPersonas(req.user.id)),
  );
  router.post(
    '/',
    handle(async (req, res) => {
      const created = await svc().createPersona(req.user.id, req.body ?? {});
      res.status(201).json(created);
    }),
  );
  router.get(
    '/:personaId',
    handle((req) => svc().getOwnedPersona(req.user.id, req.params.personaId)),
  );
  router.patch(
    '/:personaId',
    handle((req) => svc().updatePersona(req.user.id, req.params.personaId, req.body ?? {})),
  );
  router.delete(
    '/:personaId',
    handle((req) => svc().deletePersona(req.user.id, req.params.personaId)),
  );

  return router;
}

module.exports = createPersonasRouter();
module.exports.createPersonasRouter = createPersonasRouter;
