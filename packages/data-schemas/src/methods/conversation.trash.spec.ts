import { v4 as uuidv4 } from 'uuid';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { IConversation, IMessage, ISharedLink } from '../types';
import { ConversationMethods, createConversationMethods } from './conversation';
import { createShareMethods } from './share';
import { createModels } from '../models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

let mongoServer: InstanceType<typeof MongoMemoryServer>;
let Conversation: mongoose.Model<IConversation>;
let Message: mongoose.Model<IMessage>;
let SharedLink: mongoose.Model<ISharedLink>;
let methods: ConversationMethods;
let shares: ReturnType<typeof createShareMethods>;
let modelNames: string[] = [];

const user = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const models = createModels(mongoose);
  modelNames = Object.keys(models);
  Object.assign(mongoose.models, models);
  Conversation = mongoose.models.Conversation as mongoose.Model<IConversation>;
  Message = mongoose.models.Message as mongoose.Model<IMessage>;
  SharedLink = mongoose.models.SharedLink as mongoose.Model<ISharedLink>;
  methods = createConversationMethods(mongoose, {
    getMessages: jest.fn().mockResolvedValue([]),
    deleteMessages: jest.fn().mockResolvedValue({ deletedCount: 0 }),
    searchMessages: jest.fn().mockResolvedValue({ hits: [] }),
  } as never);
  shares = createShareMethods(mongoose);
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  for (const name of modelNames) {
    delete mongoose.models[name];
  }
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await Conversation.deleteMany({});
  await Message.deleteMany({});
  await SharedLink.deleteMany({});
});

async function chat(owner: string, extra: Partial<IConversation> = {}) {
  const conversationId = uuidv4();
  await Conversation.create({
    conversationId,
    user: owner,
    title: `chat ${conversationId.slice(0, 4)}`,
    endpoint: 'openAI',
    ...extra,
  });
  return conversationId;
}

const listed = async (owner: string) =>
  (await methods.getConvosByCursor(owner, { limit: 100 })).conversations.map(
    (c) => c.conversationId,
  );

describe('conversation trash', () => {
  it('trashes a chat out of the list and restores it back', async () => {
    const kept = await chat(user);
    const gone = await chat(user);

    const trashed = await methods.trashConvos(user, { conversationIds: [gone] });
    expect(trashed).toEqual({ trashedCount: 1, conversationIds: [gone] });
    expect(await listed(user)).toEqual([kept]);

    const stored = await Conversation.findOne({ conversationId: gone }).lean();
    expect(stored?.trashedAt).toBeInstanceOf(Date);
    expect(await methods.getTrashedConvoIds(user)).toEqual([gone]);
    const rows = await methods.getTrashedConvos(user);
    expect(rows.map((r) => r.conversationId)).toEqual([gone]);
    expect(rows[0].trashedAt).toBeInstanceOf(Date);

    const restored = await methods.restoreConvos(user, [gone]);
    expect(restored).toEqual({ restoredCount: 1, conversationIds: [gone] });
    expect((await listed(user)).sort()).toEqual([kept, gone].sort());
    expect(await methods.getTrashedConvos(user)).toEqual([]);
  });

  it('keeps messages while a chat is in the trash', async () => {
    const id = await chat(user);
    await Message.create({ messageId: uuidv4(), conversationId: id, user, text: 'hi' });
    await methods.trashConvos(user, { conversationIds: [id] });
    expect(await Message.countDocuments({ conversationId: id })).toBe(1);
  });

  it("never trashes or restores another user's chat", async () => {
    const theirs = await chat(other);
    expect(await methods.trashConvos(user, { conversationIds: [theirs] })).toEqual({
      trashedCount: 0,
      conversationIds: [],
    });
    await methods.trashConvos(other, { conversationIds: [theirs] });
    expect(await methods.restoreConvos(user, [theirs])).toEqual({
      restoredCount: 0,
      conversationIds: [],
    });
    expect(await methods.getTrashedConvoIds(other)).toEqual([theirs]);
  });

  it('trashes every chat for delete-all, skipping excluded ids, seats and child threads', async () => {
    const a = await chat(user);
    const b = await chat(user);
    const pinnedAssistant = await chat(user);
    const seat = await chat(user, { collabOwner: other } as Partial<IConversation>);
    const child = await chat(user, {
      subagentThread: {
        parentConversationId: a,
        rootConversationId: a,
        depth: 1,
        subagentKind: 'agent',
        subagentType: 'helper',
        parentToolCallId: 'call-1',
        parentMessageId: 'msg-1',
      },
    } as unknown as Partial<IConversation>);

    const result = await methods.trashConvos(user, { all: true }, { exclude: [pinnedAssistant] });
    expect(result.conversationIds.sort()).toEqual([a, b].sort());
    const left = await listed(user);
    expect(left).toContain(pinnedAssistant);
    expect(left).not.toContain(a);
    expect(left).not.toContain(b);
    const untouched = await Conversation.find({ conversationId: { $in: [seat, child] } }).lean();
    expect(untouched.every((c) => c.trashedAt == null)).toBe(true);
  });

  it('lists expired trash across users by cutoff, oldest first', async () => {
    const old = await chat(user);
    const fresh = await chat(other);
    await methods.trashConvos(user, { conversationIds: [old] }, { now: new Date('2026-01-01') });
    await methods.trashConvos(other, { conversationIds: [fresh] }, { now: new Date('2026-12-20') });

    const expired = await methods.getExpiredTrash(new Date('2026-06-01'));
    expect(expired.map((r) => r.conversationId)).toEqual([old]);
    expect(String(expired[0].user)).toBe(user);
    const all = await methods.getExpiredTrash(new Date('2027-01-01'));
    expect(all.map((r) => r.conversationId)).toEqual([old, fresh]);
  });

  it('hides a trashed chat from search hits', async () => {
    const id = await chat(user, { title: 'findable' });
    await methods.trashConvos(user, { conversationIds: [id] });
    const queried = await methods.getConvosQueried(user, [{ conversationId: id }]);
    expect(queried.conversations).toEqual([]);
  });
});

describe('shared links to trashed chats', () => {
  async function shared() {
    const conversationId = await chat(user);
    const message = await Message.create({
      messageId: uuidv4(),
      conversationId,
      user,
      text: 'shared text',
      isCreatedByUser: true,
    });
    const shareId = uuidv4();
    await SharedLink.create({
      shareId,
      conversationId,
      user,
      title: 'shared',
      messages: [message._id],
    } as Partial<ISharedLink>);
    return { conversationId, shareId };
  }

  it('answers like a missing link while trashed, and again after restore', async () => {
    const { conversationId, shareId } = await shared();
    expect(await shares.findActiveSharedLink(shareId)).not.toBeNull();
    expect(await shares.getSharedMessages(shareId)).not.toBeNull();

    await methods.trashConvos(user, { conversationIds: [conversationId] });
    expect(await shares.findActiveSharedLink(shareId)).toBeNull();
    expect(await shares.getSharedMessages(shareId)).toBeNull();
    const file = await shares.getSharedLinkFile(shareId, 'any');
    expect(file).toEqual({ file: null, hasSnapshots: true, optedOut: false, owner: null });

    await methods.restoreConvos(user, [conversationId]);
    expect(await shares.findActiveSharedLink(shareId)).not.toBeNull();
    expect(await shares.getSharedMessages(shareId)).not.toBeNull();
  });
});
