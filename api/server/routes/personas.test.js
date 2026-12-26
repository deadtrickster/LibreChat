const express = require('express');
const request = require('supertest');

jest.mock('~/server/middleware', () => ({
  requireJwtAuth: (req, _res, next) => {
    req.user = { id: req.headers['x-user'] ?? 'user-1', name: req.headers['x-name'] };
    next();
  },
}));
jest.mock('~/models', () => ({}));
jest.mock('~/server/services/Social', () => ({ isEnabled: () => true }));

const { createPersonasRouter } = require('./personas');
const { PersonaError } = require('~/server/services/Personas');
const { buildCard, cardPart } = require('~/server/services/Personas/cards');

const CONVO = '11111111-1111-4111-8111-111111111111';

function app({ enabled = true, members = ['user-1'], busy = false } = {}) {
  const service = {
    listPersonas: jest.fn(async (owner) => [{ personaId: 'p1', owner, name: 'Neo' }]),
    createPersona: jest.fn(async () => ({ personaId: 'p1', homeConversationId: 'h1' })),
    getOwnedPersona: jest.fn(async () => {
      throw new PersonaError(404, 'Persona not found');
    }),
    updatePersona: jest.fn(async () => ({ personaId: 'p1', name: 'Neo2' })),
    deletePersona: jest.fn(async () => ({ personaId: 'p1' })),
    addPersona: jest.fn(async () => ({ personaId: 'p1', name: 'Neo' })),
    removePersona: jest.fn(async () => ({ personaId: 'p1' })),
    personasIn: jest.fn(async () => [{ personaId: 'p1', name: 'Neo', instructions: 'secret' }]),
    assertConversationOwner: jest.fn(async (_c, actor) => {
      if (actor !== 'user-1') {
        throw new PersonaError(403, 'not the owner');
      }
    }),
  };
  const floor = {
    getSettings: jest.fn(async () => ({ paused: false, budget: 6 })),
    updateSettings: jest.fn(async (_c, patch) => ({ paused: patch.paused, budget: 6 })),
  };
  const saved = [];
  const live = {
    admitHumanTurn: jest.fn(async () =>
      busy
        ? { ok: false, status: 409, body: { type: 'collab_busy', error: 'collab_busy' } }
        : { ok: true },
    ),
    attachAuthors: jest.fn(async (messages) =>
      messages.map((m) => ({ ...m, authorName: 'Alice' })),
    ),
    publish: jest.fn(),
  };
  const messages = {
    saveMessage: jest.fn(async (_ctx, message) => {
      saved.push(message);
      return message;
    }),
    getMessages: jest.fn(async () => [{ messageId: 'm-last', createdAt: '2026-01-01' }]),
  };
  const stored = [];
  const cardStore = {
    getMessages: jest.fn(async () => [...stored]),
    saveMessage: jest.fn(async (userId, message) => {
      const row = { ...message, user: userId, _id: 'oid' };
      stored.push(row);
      return row;
    }),
    publish: jest.fn(),
  };
  const a = express();
  a.use(express.json());
  a.use(
    '/api/social/personas',
    createPersonasRouter({
      service,
      floor,
      isEnabled: () => enabled,
      canRead: async (_c, userId) => members.includes(userId),
      live,
      messages,
      cardStore,
    }),
  );
  return { a, service, floor, live, messages, saved, stored, cardStore };
}

describe('/api/social/personas', () => {
  test('404 while the feature is off, /enabled still answers', async () => {
    const { a } = app({ enabled: false });
    expect((await request(a).get('/api/social/personas')).status).toBe(404);
    expect((await request(a).get('/api/social/personas/enabled')).body).toEqual({ enabled: false });
  });

  test('CRUD runs as the session user', async () => {
    const { a, service } = app();
    const created = await request(a)
      .post('/api/social/personas')
      .send({ name: 'Neo', endpoint: 'openAI', model: 'gpt-4.1' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ personaId: 'p1', homeConversationId: 'h1' });
    expect(service.createPersona).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ name: 'Neo' }),
    );
    expect((await request(a).get('/api/social/personas')).body[0].owner).toBe('user-1');
    expect(
      (await request(a).patch('/api/social/personas/p1').send({ name: 'Neo2' })).body.name,
    ).toBe('Neo2');
    expect((await request(a).delete('/api/social/personas/p1')).status).toBe(200);
    expect((await request(a).get('/api/social/personas/p1')).status).toBe(404);
  });

  test('conversation personas: members read without instructions, outsiders get 404', async () => {
    const { a } = app({ members: ['user-1', 'user-2'] });
    const res = await request(a)
      .get(`/api/social/personas/conversations/${CONVO}/personas`)
      .set('x-user', 'user-2');
    expect(res.body).toEqual([{ personaId: 'p1', name: 'Neo' }]);
    const outsider = await request(a)
      .get(`/api/social/personas/conversations/${CONVO}/personas`)
      .set('x-user', 'user-3');
    expect(outsider.status).toBe(404);
  });

  test('add and remove go through the service with the actor', async () => {
    const { a, service } = app();
    await request(a)
      .post(`/api/social/personas/conversations/${CONVO}/personas`)
      .send({ personaId: 'p1' });
    expect(service.addPersona).toHaveBeenCalledWith(CONVO, 'user-1', 'p1');
    await request(a).delete(`/api/social/personas/conversations/${CONVO}/personas/p1`);
    expect(service.removePersona).toHaveBeenCalledWith(CONVO, 'user-1', 'p1');
  });

  test('floor settings: members read, only the owner changes them', async () => {
    const { a, floor } = app({ members: ['user-1', 'user-2'] });
    expect(
      (
        await request(a)
          .get(`/api/social/personas/conversations/${CONVO}/floor`)
          .set('x-user', 'user-2')
      ).body,
    ).toMatchObject({ budget: 6 });
    const denied = await request(a)
      .patch(`/api/social/personas/conversations/${CONVO}/floor`)
      .set('x-user', 'user-2')
      .send({ paused: true });
    expect(denied.status).toBe(403);
    const ok = await request(a)
      .patch(`/api/social/personas/conversations/${CONVO}/floor`)
      .send({ paused: true });
    expect(ok.body.paused).toBe(true);
    expect(floor.updateSettings).toHaveBeenCalledWith(CONVO, { paused: true });
  });

  test('posting to the personas saves the human message once, with no model turn', async () => {
    const { a, live, messages, saved } = app({ members: ['user-1', 'user-2'] });
    const res = await request(a)
      .post(`/api/social/personas/conversations/${CONVO}/messages`)
      .set('x-user', 'user-2')
      .send({
        text: 'Neo, hi',
        messageId: 'msg-1',
        parentMessageId: 'm-9',
        addressedPersonaId: 'p1',
      });
    expect(res.status).toBe(200);
    expect(live.admitHumanTurn).toHaveBeenCalledWith({
      conversationId: CONVO,
      user: expect.objectContaining({ id: 'user-2' }),
    });
    expect(messages.saveMessage).toHaveBeenCalledTimes(1);
    expect(messages.saveMessage.mock.calls[0][0]).toEqual({ userId: 'user-2' });
    expect(saved[0]).toMatchObject({
      messageId: 'msg-1',
      parentMessageId: 'm-9',
      conversationId: CONVO,
      isCreatedByUser: true,
      text: 'Neo, hi',
      user: 'user-2',
      metadata: { addressedPersonaId: 'p1' },
    });
    expect(live.publish).toHaveBeenCalledWith(CONVO, {
      type: 'message',
      message: expect.objectContaining({ messageId: 'msg-1', authorName: 'Alice' }),
    });
    expect(res.body.message.messageId).toBe('msg-1');
  });

  test('posting: the parent defaults to the last message; busy, empty and outsiders refused', async () => {
    const { a, saved } = app();
    await request(a)
      .post(`/api/social/personas/conversations/${CONVO}/messages`)
      .send({ text: 'hi there' });
    expect(saved[0].parentMessageId).toBe('m-last');
    expect(saved[0].messageId).toMatch(/^[\w-]{8,}$/);
    const empty = await request(a)
      .post(`/api/social/personas/conversations/${CONVO}/messages`)
      .send({ text: '  ' });
    expect(empty.status).toBe(400);
    const outsider = await request(a)
      .post(`/api/social/personas/conversations/${CONVO}/messages`)
      .set('x-user', 'user-3')
      .send({ text: 'hi' });
    expect(outsider.status).toBe(404);
    const busy = app({ busy: true });
    const refused = await request(busy.a)
      .post(`/api/social/personas/conversations/${CONVO}/messages`)
      .send({ text: 'hi' });
    expect(refused.status).toBe(409);
    expect(busy.saved).toHaveLength(0);
  });

  test('card answers post as the tapping person, addressed to the card persona', async () => {
    const { a, stored, cardStore } = app({ members: ['user-1', 'kid-1', 'user-3'] });
    const card = buildCard(
      { prompt: 'Robot snack?', choices: ['Pizza', 'Robot battery'], for: 'kid-1' },
      { persona: { personaId: 'p1', name: 'Oracle' }, people: [{ id: 'kid-1', name: 'Neo' }] },
    );
    stored.push({
      messageId: 'm-card',
      conversationId: CONVO,
      isCreatedByUser: false,
      metadata: { personaId: 'p1' },
      content: [cardPart(card)],
    });
    const url = `/api/social/personas/conversations/${CONVO}/cards/${card.id}/answer`;

    const notFor = await request(a)
      .post(url)
      .set('x-user', 'user-1')
      .send({ choices: [1] });
    expect(notFor.status).toBe(403);
    expect(notFor.body.error).toBe('this card is for Neo');
    const outsider = await request(a)
      .post(url)
      .set('x-user', 'user-9')
      .send({ choices: [1] });
    expect(outsider.status).toBe(404);

    const res = await request(a)
      .post(url)
      .set('x-user', 'kid-1')
      .set('x-name', 'Neo')
      .send({ choices: [1] });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      isCreatedByUser: true,
      text: '→ Robot battery',
      parentMessageId: 'm-card',
      author: { id: 'kid-1', kind: 'user', name: 'Neo' },
      metadata: {
        addressedPersonaId: 'p1',
        cardAnswer: { cardId: card.id, choices: [1], by: { id: 'kid-1', name: 'Neo' } },
      },
    });
    expect(res.body.user).toBeUndefined();
    expect(cardStore.saveMessage).toHaveBeenCalledWith('kid-1', expect.any(Object));
    expect(cardStore.publish).toHaveBeenCalledWith(CONVO, {
      type: 'message',
      message: res.body,
      userId: 'kid-1',
    });

    const twice = await request(a)
      .post(url)
      .set('x-user', 'kid-1')
      .send({ choices: [0] });
    expect(twice.status).toBe(409);
    const missing = await request(a)
      .post(`/api/social/personas/conversations/${CONVO}/cards/card_nope/answer`)
      .set('x-user', 'kid-1')
      .send({ choices: [0] });
    expect(missing.status).toBe(404);
  });
});
