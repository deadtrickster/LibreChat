const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels } = require('@librechat/data-schemas');

const mockMembers = new Map();
const mockLeave = jest.fn();
const mockRemoveMember = jest.fn();

jest.mock('~/server/services/Social', () => ({
  isEnabled: () => true,
  listMembers: async (conversationId) => mockMembers.get(conversationId) ?? [],
  leave: (...args) => mockLeave(...args),
  removeMember: (...args) => mockRemoveMember(...args),
}));

createModels(mongoose);
const { GenerationJobManager } = require('@librechat/api');
const Collab = require('./index');

const owner = new mongoose.Types.ObjectId().toString();
const member = new mongoose.Types.ObjectId().toString();
const outsider = new mongoose.Types.ObjectId().toString();
const shared = 'shared-convo';
const other = 'owner-other-convo';

function setMembers(conversationId, ids) {
  mockMembers.set(conversationId, [
    { userId: owner, role: 'owner' },
    ...ids.map((userId) => ({ userId, role: 'member' })),
  ]);
}

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  mockMembers.clear();
  mockLeave.mockReset();
  mockRemoveMember.mockReset();
  jest.restoreAllMocks();
  const { User, Conversation, Message } = mongoose.models;
  await User.create([
    { _id: owner, name: 'Dad', username: 'dad', email: 'dad@example.com', avatar: '/a/dad.png' },
    { _id: member, name: 'Son', username: 'son', email: 'son@example.com' },
    { _id: outsider, name: 'Eve', username: 'eve', email: 'eve@example.com' },
  ]);
  await Conversation.create([
    { conversationId: shared, user: owner, title: 'Homework', endpoint: 'agents' },
    { conversationId: other, user: owner, title: 'Private', endpoint: 'agents' },
  ]);
  await Message.create([
    { messageId: 'm1', conversationId: shared, user: owner, isCreatedByUser: true, text: 'hi' },
    { messageId: 'm2', conversationId: other, user: owner, isCreatedByUser: true, text: 'secret' },
  ]);
  setMembers(shared, [member]);
});

describe('membership and access', () => {
  it('names the owner by their own document and a member by the graph', async () => {
    const asOwner = await Collab.resolveAccess(shared, owner);
    expect(asOwner.role).toBe('owner');
    const asMember = await Collab.resolveAccess(shared, member);
    expect(asMember).toMatchObject({ role: 'member', ownerId: owner, shared: true });
  });

  it('gives a member nothing on the owner’s other conversations', async () => {
    expect((await Collab.resolveAccess(other, member)).role).toBeNull();
    expect(await Collab.isParticipant(other, member)).toBe(false);
  });

  it('refuses people the graph does not list', async () => {
    expect((await Collab.resolveAccess(shared, outsider)).role).toBeNull();
  });

  it('does not let a self-made document with the same id vouch for membership', async () => {
    await mongoose.models.Conversation.create({
      conversationId: shared,
      user: outsider,
      endpoint: 'agents',
    });
    const access = await Collab.resolveAccess(shared, outsider);
    expect(access.role).toBe('owner');
    expect(access.shared).toBe(false);
    expect(await Collab.isParticipant(shared, outsider)).toBe(false);
  });

  it('ignores a graph whose owner is not the owner of the Mongo document', async () => {
    mockMembers.set(shared, [
      { userId: outsider, role: 'owner' },
      { userId: member, role: 'member' },
    ]);
    expect((await Collab.resolveAccess(shared, member)).role).toBeNull();
  });

  it('creates a seat on first access and marks the owner side shared', async () => {
    const access = await Collab.resolveAccess(shared, member);
    const seat = await Collab.ensureSeat(access, member);
    expect(seat).toMatchObject({ user: member, collabOwner: owner, title: 'Homework' });
    const ownerDoc = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: owner,
    });
    expect(ownerDoc.collabOwner).toBe(owner);
    expect(await Collab.isParticipant(shared, owner)).toBe(true);
  });

  it('removing a member cuts access even with a seat left behind', async () => {
    await Collab.ensureSeat(await Collab.resolveAccess(shared, member), member);
    setMembers(shared, []);
    const access = await Collab.resolveAccess(shared, member);
    expect(access.role).toBeNull();
    expect(Collab.isSeat(access.seat)).toBe(true);
    expect(await Collab.isParticipant(shared, member)).toBe(false);
  });

  it('leaving keeps the member’s messages in the shared history', async () => {
    await Collab.ensureSeat(await Collab.resolveAccess(shared, member), member);
    await mongoose.models.Message.create({
      messageId: 'm3',
      conversationId: shared,
      user: member,
      isCreatedByUser: true,
      text: 'from son',
    });
    await Collab.leave(shared, member);
    expect(mockLeave).toHaveBeenCalledWith(shared, member);
    expect(
      await mongoose.models.Conversation.exists({ conversationId: shared, user: member }),
    ).toBeNull();
    expect(await mongoose.models.Message.exists({ messageId: 'm3' })).not.toBeNull();
  });

  it('dissolving removes the other participants’ rows, seats and memberships', async () => {
    await Collab.ensureSeat(await Collab.resolveAccess(shared, member), member);
    await mongoose.models.Message.create({
      messageId: 'm3',
      conversationId: shared,
      user: member,
      isCreatedByUser: true,
      text: 'from son',
    });
    await Collab.dissolve(shared, owner);
    expect(await mongoose.models.Message.exists({ messageId: 'm3' })).toBeNull();
    expect(
      await mongoose.models.Conversation.exists({ conversationId: shared, user: member }),
    ).toBeNull();
    expect(mockRemoveMember).toHaveBeenCalledWith(shared, owner, member);
  });
});

describe('attribution', () => {
  it('attaches each human message’s author and drops the raw user id', async () => {
    const [attributed] = await Collab.attachAuthors([
      { messageId: 'x', isCreatedByUser: true, user: owner, text: 'hi' },
    ]);
    expect(attributed.user).toBeUndefined();
    expect(attributed.author).toEqual({
      id: owner,
      kind: 'user',
      name: 'Dad',
      avatar: '/a/dad.png',
    });
  });

  it('prefixes the author name on string and part content', () => {
    expect(Collab.prependAuthor({ role: 'user', content: 'hello' }, 'Son').content).toBe(
      'Son: hello',
    );
    const parts = Collab.prependAuthor(
      { role: 'user', content: [{ type: 'image_url' }, { type: 'text', text: 'look' }] },
      'Son',
    );
    expect(parts.content[1].text).toBe('Son: look');
  });

  it('widens a history filter to the recorded authors only', async () => {
    await Collab.ensureSeat(await Collab.resolveAccess(shared, member), member);
    const ownerConvo = await mongoose.models.Conversation.findOne({
      conversationId: shared,
      user: owner,
    }).lean();
    const authorIds = Collab.getAuthorIds(ownerConvo);
    expect(authorIds.sort()).toEqual([owner, member].sort());
    expect(Collab.sharedHistoryFilter({ conversationId: shared, user: member }, authorIds)).toEqual(
      { conversationId: shared, user: { $in: authorIds } },
    );
  });
});

describe('floor and concurrency', () => {
  const running = (userId) => ({ status: 'running', metadata: { userId } });

  it('rejects a human turn while another participant’s turn generates', async () => {
    jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue(running(owner));
    const result = await Collab.admitHumanTurn({
      conversationId: shared,
      user: { id: member, name: 'Son' },
    });
    expect(result.ok).toBe(false);
    expect(result.status).toBe(409);
    expect(result.body.type).toBe('collab_busy');
    expect(result.body.message).toContain('Dad');
  });

  it('lets the same participant through so their own steer path applies', async () => {
    jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue(running(member));
    expect((await Collab.admitHumanTurn({ conversationId: shared, user: { id: member } })).ok).toBe(
      true,
    );
  });

  it('gives a persona the floor only while nobody generates, and a human pre-empts it', async () => {
    const getJob = jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue(running(owner));
    expect(await Collab.tryAcquireFloor(shared, { kind: 'persona', id: 'p1' })).toBeNull();

    getJob.mockResolvedValue(undefined);
    const onPreempt = jest.fn();
    const token = await Collab.tryAcquireFloor(
      shared,
      { kind: 'persona', id: 'p1' },
      { onPreempt },
    );
    expect(token).toEqual(expect.any(String));
    expect(await Collab.tryAcquireFloor(shared, { kind: 'persona', id: 'p2' })).toBeNull();

    const events = [];
    const unsubscribe = Collab.subscribe(shared, (event) => events.push(event));
    expect((await Collab.admitHumanTurn({ conversationId: shared, user: { id: member } })).ok).toBe(
      true,
    );
    unsubscribe();
    expect(onPreempt).toHaveBeenCalledTimes(1);
    expect(Collab.getFloor(shared)).toBeNull();
    expect(events.map((e) => e.type)).toContain('human_turn');
  });

  it('delivers an event to every subscriber of the conversation only', () => {
    const a = jest.fn();
    const b = jest.fn();
    const offA = Collab.subscribe(shared, a);
    const offB = Collab.subscribe(other, b);
    Collab.publish(shared, { type: 'typing', actor: { kind: 'user', id: member } });
    offA();
    offB();
    expect(a).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'typing', conversationId: shared }),
    );
    expect(b).not.toHaveBeenCalled();
  });

  it('lists running turns of shared conversations started by someone else', async () => {
    await Collab.ensureSeat(await Collab.resolveAccess(shared, member), member);
    jest
      .spyOn(GenerationJobManager, 'getJob')
      .mockImplementation(async (id) => (id === shared ? running(owner) : undefined));
    expect(await Collab.getSharedActiveJobIds(member)).toEqual([shared]);
    expect(await Collab.getSharedActiveJobIds(owner)).toEqual([]);
  });
});
