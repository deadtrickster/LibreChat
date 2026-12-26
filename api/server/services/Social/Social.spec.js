const fixtures = require('./testUtils');

jest.mock('~/models', () => {
  const f = jest.requireActual('./testUtils');
  return { findUser: f.findUser, getUserById: f.getUserById, getConvo: f.getConvo };
});

const Social = require('./index');
const { users, conversations } = fixtures;

const A = users.alice._id;
const B = users.bob._id;
const C = users.carol._id;
const D = users.dave._id;

const describeArango = fixtures.testUrl ? describe : describe.skip;

describe('Social graph switched off', () => {
  test('membership reads are empty and writes refuse', async () => {
    const saved = process.env.ARANGO_URL;
    delete process.env.ARANGO_URL;
    Social.resetConnection();
    try {
      expect(Social.isEnabled()).toBe(false);
      expect(await Social.isMember('convo-1', A)).toBe(false);
      expect(await Social.sharedWithMe(A)).toEqual([]);
      expect(await Social.listMembers('convo-1')).toEqual([]);
      await expect(Social.listContacts(A)).rejects.toThrow('ARANGO_URL is not set');
    } finally {
      if (saved !== undefined) {
        process.env.ARANGO_URL = saved;
      }
    }
  });
});

async function befriend(from, to, relation = 'friend') {
  const target = Object.values(users).find((user) => user._id === to);
  const { requestId } = await Social.requestContact(from, target.email, relation);
  await Social.respondContact(requestId, to, true);
}

async function expectStatus(promise, status) {
  await expect(promise).rejects.toMatchObject({ status });
}

describeArango('Social graph', () => {
  let dropDatabase;

  beforeEach(() => {
    Social.resetConnection();
    dropDatabase = fixtures.useScratchDatabase();
    conversations.clear();
  });

  afterEach(async () => {
    Social.resetConnection();
    await dropDatabase();
  });

  test('collection setup is idempotent', async () => {
    await Social.ensureSchema();
    Social.resetConnection();
    await Social.ensureSchema();
    const db = await Social.getDb();
    const names = (await db.listCollections()).map((c) => c.name).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        'contact',
        'conversations',
        'groups',
        'in_group',
        'member_of',
        'users',
      ]),
    );
    const indexes = await db.collection('contact').indexes();
    expect(indexes.filter((index) => index.unique && index.fields.includes('pair'))).toHaveLength(
      1,
    );
  });

  test('ensureCollection creates a collection other services can use', async () => {
    const personas = await Social.ensureCollection('personas', {
      indexes: [{ fields: ['owner'] }],
    });
    expect(await personas.exists()).toBe(true);
    await Social.ensureCollection('personas', { indexes: [{ fields: ['owner'] }] });
  });

  test('contact request by email or username, then accept', async () => {
    const { requestId } = await Social.requestContact(A, 'bob', 'family');
    expect(await Social.listRequests(A)).toMatchObject({
      incoming: [],
      outgoing: [{ requestId, to: { userId: B, name: 'Bob' }, relation: 'family' }],
    });
    expect(await Social.listRequests(B)).toMatchObject({
      incoming: [{ requestId, from: { userId: A, username: 'alice' }, relation: 'family' }],
      outgoing: [],
    });
    expect(await Social.listContacts(A)).toEqual([]);

    await Social.respondContact(requestId, B, true);
    expect(await Social.listContacts(A)).toEqual([
      expect.objectContaining({ userId: B, name: 'Bob', username: 'bob', relation: 'family' }),
    ]);
    expect(await Social.listContacts(B)).toEqual([expect.objectContaining({ userId: A })]);
    expect((await Social.listRequests(B)).incoming).toEqual([]);
  });

  test('contact request rules: unknown user, self, duplicate, wrong responder', async () => {
    await expectStatus(Social.requestContact(A, 'nobody@example.com'), 404);
    await expectStatus(Social.requestContact(A, 'alice@example.com'), 400);
    const { requestId } = await Social.requestContact(A, 'bob@example.com');
    await expectStatus(Social.requestContact(A, 'bob'), 409);
    await expectStatus(Social.requestContact(B, 'alice'), 409);
    await expectStatus(Social.respondContact(requestId, A, true), 404);
    await expectStatus(Social.respondContact(requestId, C, true), 404);
    await expectStatus(Social.requestContact(A, 'carol', 'enemy'), 400);
    expect(await Social.listContacts(A)).toEqual([]);
  });

  test('declining a request removes it', async () => {
    const { requestId } = await Social.requestContact(A, 'bob');
    await Social.respondContact(requestId, B, false);
    expect(await Social.listRequests(A)).toEqual({ incoming: [], outgoing: [] });
    expect(await Social.listContacts(B)).toEqual([]);
    await Social.requestContact(A, 'bob');
  });

  test('removing a contact works from either side', async () => {
    await befriend(A, B);
    await Social.removeContact(B, A);
    expect(await Social.listContacts(A)).toEqual([]);
    await expectStatus(Social.removeContact(A, B), 404);
  });

  test('only accepted contacts can be grouped', async () => {
    await befriend(A, B);
    await Social.requestContact(A, 'carol');
    const { groupId } = await Social.createGroup(A, 'Family');
    await Social.addToGroup(A, groupId, B);
    await expectStatus(Social.addToGroup(A, groupId, C), 403);
    await expectStatus(Social.addToGroup(A, groupId, B), 409);
    expect(await Social.listGroups(A)).toEqual([{ groupId, name: 'Family', members: [B] }]);
  });

  test('groups are owner-only', async () => {
    await befriend(A, B);
    await befriend(C, B);
    const { groupId } = await Social.createGroup(A, 'Family');
    await expectStatus(Social.createGroup(A, 'Family'), 409);
    await expectStatus(Social.createGroup(A, '  '), 400);
    await expectStatus(Social.addToGroup(C, groupId, B), 403);
    await Social.addToGroup(A, groupId, B);
    await expectStatus(Social.removeFromGroup(C, groupId, B), 403);
    await expectStatus(Social.deleteGroup(C, groupId), 403);
    expect(await Social.listGroups(C)).toEqual([]);
    await Social.removeFromGroup(A, groupId, B);
    await expectStatus(Social.removeFromGroup(A, groupId, B), 404);
    await Social.deleteGroup(A, groupId);
    expect(await Social.listGroups(A)).toEqual([]);
    await expectStatus(Social.deleteGroup(A, groupId), 404);
  });

  test('only accepted contacts can be added to a conversation, by its owner', async () => {
    conversations.set('convo-1', A);
    await befriend(A, B);
    await Social.requestContact(A, 'carol');
    await befriend(D, C);

    await Social.addMember('convo-1', A, B);
    await expectStatus(Social.addMember('convo-1', A, C), 403);
    await expectStatus(Social.addMember('convo-1', A, B), 409);
    await expectStatus(Social.addMember('convo-1', B, A), 403);
    await expectStatus(Social.addMember('convo-1', D, C), 403);
    await expectStatus(Social.addMember('convo-missing', A, B), 404);

    expect(await Social.listMembers('convo-1')).toEqual(
      expect.arrayContaining([
        { userId: A, name: 'Alice', username: 'alice', role: 'owner' },
        { userId: B, name: 'Bob', username: 'bob', role: 'member' },
      ]),
    );
    expect(await Social.listMembers('convo-1')).toHaveLength(2);
  });

  test('group invite adds every member', async () => {
    conversations.set('convo-1', A);
    await befriend(A, B);
    await befriend(A, C);
    await befriend(A, D);
    const { groupId } = await Social.createGroup(A, 'Team');
    await Social.addToGroup(A, groupId, B);
    await Social.addToGroup(A, groupId, C);
    await Social.addMember('convo-1', A, B);

    const { added } = await Social.addGroup('convo-1', A, groupId);
    expect(added).toEqual([C]);
    const members = (await Social.listMembers('convo-1')).map((m) => m.userId).sort();
    expect(members).toEqual([A, B, C].sort());

    const other = await Social.createGroup(B, 'Bobs');
    await expectStatus(Social.addGroup('convo-1', A, other.groupId), 403);
    await expectStatus(Social.addGroup('convo-1', A, 'missing'), 404);
  });

  test('owner-only removal, and members can leave', async () => {
    conversations.set('convo-1', A);
    await befriend(A, B);
    await befriend(A, C);
    await Social.addMember('convo-1', A, B);
    await Social.addMember('convo-1', A, C);

    await expectStatus(Social.removeMember('convo-1', B, C), 403);
    await expectStatus(Social.removeMember('convo-1', A, A), 400);
    await Social.removeMember('convo-1', A, C);
    expect(await Social.isMember('convo-1', C)).toBe(false);
    await expectStatus(Social.removeMember('convo-1', A, C), 404);

    await Social.leave('convo-1', B);
    expect(await Social.isMember('convo-1', B)).toBe(false);
    await expectStatus(Social.leave('convo-1', B), 404);
    await expectStatus(Social.leave('convo-1', A), 400);
  });

  test('isMember counts the owner, with or without a graph vertex', async () => {
    conversations.set('convo-1', A);
    conversations.set('convo-2', A);
    await befriend(A, B);
    await Social.addMember('convo-1', A, B);

    expect(await Social.isMember('convo-1', A)).toBe(true);
    expect(await Social.isMember('convo-1', B)).toBe(true);
    expect(await Social.isMember('convo-1', C)).toBe(false);
    expect(await Social.isMember('convo-2', A)).toBe(true);
    expect(await Social.isMember('convo-2', B)).toBe(false);
    expect(await Social.isMember('convo-3', A)).toBe(false);
  });

  test('personas are listed as members but are never isMember', async () => {
    conversations.set('convo-1', A);
    await befriend(A, B);
    await Social.addMember('convo-1', A, B);
    const db = await Social.getDb();
    const personas = await Social.ensureCollection('personas');
    await personas.save({ _key: 'p1', owner: A, name: 'Tutor' });
    await db.collection('member_of').save({
      _from: 'personas/p1',
      _to: 'conversations/convo-1',
      role: 'persona',
      addedBy: A,
      at: new Date().toISOString(),
    });

    expect(await Social.listMembers('convo-1')).toEqual(
      expect.arrayContaining([{ personaId: 'p1', name: 'Tutor', role: 'persona' }]),
    );
    expect(await Social.isMember('convo-1', 'p1')).toBe(false);
  });

  test('removing a contact keeps existing conversation membership', async () => {
    conversations.set('convo-1', A);
    await befriend(A, B);
    const { groupId } = await Social.createGroup(A, 'Family');
    await Social.addToGroup(A, groupId, B);
    await Social.addMember('convo-1', A, B);

    await Social.removeContact(A, B);
    expect(await Social.isMember('convo-1', B)).toBe(true);
    expect(await Social.sharedWithMe(B)).toEqual(['convo-1']);
    expect((await Social.listGroups(A))[0].members).toEqual([]);
    conversations.set('convo-2', A);
    await expectStatus(Social.addMember('convo-2', A, B), 403);
  });

  test('sharedWithMe lists conversations others shared, not my own', async () => {
    conversations.set('convo-1', A);
    conversations.set('convo-2', C);
    conversations.set('convo-3', A);
    await befriend(A, B);
    await befriend(C, B);
    await Social.addMember('convo-1', A, B);
    await Social.addMember('convo-2', C, B);

    expect((await Social.sharedWithMe(B)).sort()).toEqual(['convo-1', 'convo-2']);
    expect(await Social.sharedWithMe(A)).toEqual([]);
    expect(await Social.sharedConversations(B)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ conversationId: 'convo-1', owner: A }),
        expect.objectContaining({ conversationId: 'convo-2', owner: C }),
      ]),
    );
    expect(await Social.sharedConversations(A)).toEqual([
      expect.objectContaining({ conversationId: 'convo-1', owner: A }),
    ]);
  });
});
