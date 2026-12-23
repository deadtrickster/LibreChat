import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { IChatProject, IConversation, IMessage } from '../types';
import { type ConversationMethods, createConversationMethods } from './conversation';
import { NEW_CHAT_BAND_RANK } from '~/utils/importance';
import { createModels } from '../models';

jest.mock('~/config/winston', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const DAY_MS = 24 * 60 * 60_000;
const USER = 'user-1';

let mongoServer: InstanceType<typeof MongoMemoryServer>;
let Conversation: mongoose.Model<IConversation>;
let Message: mongoose.Model<IMessage>;
let ChatProject: mongoose.Model<IChatProject>;
let modelsToCleanup: string[] = [];
let methods: ConversationMethods;

const getMessages = jest.fn().mockResolvedValue([]);
const deleteMessages = jest.fn().mockResolvedValue({ deletedCount: 0 });
const searchMessages = jest.fn().mockResolvedValue({ hits: [] });

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const mongoUri = mongoServer.getUri();
  const models = createModels(mongoose);
  modelsToCleanup = Object.keys(models);
  Object.assign(mongoose.models, models);
  Conversation = mongoose.models.Conversation as mongoose.Model<IConversation>;
  Message = mongoose.models.Message as mongoose.Model<IMessage>;
  ChatProject = mongoose.models.ChatProject as mongoose.Model<IChatProject>;
  methods = createConversationMethods(mongoose, { getMessages, deleteMessages, searchMessages });
  await mongoose.connect(mongoUri);
});

afterAll(async () => {
  for (const collection of Object.values(mongoose.connection.collections)) {
    await collection.deleteMany({});
  }
  for (const modelName of modelsToCleanup) {
    if (mongoose.models[modelName]) {
      delete mongoose.models[modelName];
    }
  }
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await Conversation.deleteMany({});
  await Message.deleteMany({});
  await ChatProject.deleteMany({});
  jest.clearAllMocks();
});

const saveMessage = async (
  fields: Partial<IMessage> & { messageId: string; conversationId: string },
) =>
  Message.create({
    user: USER,
    isCreatedByUser: false,
    text: '',
    ...fields,
  });

const ageConvo = async (conversationId: string, daysAgo: number) => {
  const updatedAt = new Date(Date.now() - daysAgo * DAY_MS);
  await Conversation.updateOne({ conversationId }, { $set: { updatedAt } }, { timestamps: false });
  return updatedAt;
};

/** Moves a row to an exact `updatedAt` without the write stamping a new one over it. */
const stampUpdatedAt = async (conversationId: string, updatedAt: Date) => {
  await Conversation.updateOne({ conversationId }, { $set: { updatedAt } }, { timestamps: false });
  return updatedAt;
};

/** A chat the ranking has placed: three or more user turns, so its rank is its score. */
const scoredRow = (
  conversationId: string,
  importanceScore: number,
  extra: Partial<IConversation> = {},
) => ({
  conversationId,
  user: USER,
  endpoint: 'openAI',
  title: conversationId,
  userTurnCount: 12,
  importanceScore,
  importanceRank: importanceScore,
  ...extra,
});

describe('conversation counters on save', () => {
  it('counts a user turn, its characters and its attachments', async () => {
    const message = await saveMessage({
      messageId: 'm-user-1',
      conversationId: 'convo-1',
      isCreatedByUser: true,
      text: 'hello there',
      files: [{ file_id: 'f1' } as never],
    });

    const saved = (await methods.saveConvo(
      { userId: USER },
      { conversationId: 'convo-1', title: 'First' },
      { appendMessageIds: [message._id] },
    )) as IConversation;

    expect(saved.userTurnCount).toBe(1);
    expect(saved.totalCharCount).toBe('hello there'.length);
    expect(saved.attachmentCount).toBe(1);
    expect(saved.importanceScore).toBeGreaterThan(0);
    /* One question is not a ranking yet: the row carries the band, not the score. */
    expect(saved.importanceRank).toBe(NEW_CHAT_BAND_RANK);
    expect(saved.importanceScoredAt).toBeInstanceOf(Date);
  });

  it('does not count a regenerated assistant reply as a user turn', async () => {
    const userMessage = await saveMessage({
      messageId: 'm-user-1',
      conversationId: 'convo-1',
      isCreatedByUser: true,
      text: 'hello',
    });
    await methods.saveConvo(
      { userId: USER },
      { conversationId: 'convo-1' },
      { appendMessageIds: [userMessage._id] },
    );

    const assistantMessage = await saveMessage({
      messageId: 'm-assistant-1',
      conversationId: 'convo-1',
      text: 'a reasonably long answer',
    });
    const saved = (await methods.saveConvo(
      { userId: USER },
      { conversationId: 'convo-1' },
      { appendMessageIds: [assistantMessage._id] },
    )) as IConversation;

    expect(saved.userTurnCount).toBe(1);
    expect(saved.totalCharCount).toBe('hello'.length + 'a reasonably long answer'.length);
  });

  it('counts a second user message as a second turn', async () => {
    for (const index of [1, 2]) {
      const message = await saveMessage({
        messageId: `m-user-${index}`,
        conversationId: 'convo-1',
        isCreatedByUser: true,
        text: 'turn',
      });
      await methods.saveConvo(
        { userId: USER },
        { conversationId: 'convo-1' },
        { appendMessageIds: [message._id] },
      );
    }
    const saved = await methods.getConvo(USER, 'convo-1');
    expect(saved?.userTurnCount).toBe(2);
  });

  it('ignores a client-supplied counter or score', async () => {
    const saved = (await methods.saveConvo(
      { userId: USER },
      {
        conversationId: 'convo-1',
        userTurnCount: 99,
        importanceScore: 999,
        importanceRank: 999,
        importanceScoredAt: new Date(0),
      },
      {},
    )) as IConversation;

    expect(saved.userTurnCount).toBeUndefined();
    expect(saved.importanceScore).toBeUndefined();
    expect(saved.importanceRank).toBeUndefined();
  });

  it('hands the chat its rank as its third turn ends the band', async () => {
    for (const index of [1, 2, 3]) {
      const message = await saveMessage({
        messageId: `m-user-${index}`,
        conversationId: 'convo-1',
        isCreatedByUser: true,
        text: 'a turn with some length to it',
      });
      await methods.saveConvo(
        { userId: USER },
        { conversationId: 'convo-1' },
        { appendMessageIds: [message._id] },
      );
    }

    const saved = await methods.getConvo(USER, 'convo-1');
    expect(saved?.userTurnCount).toBe(3);
    expect(saved?.importanceRank).toBe(saved?.importanceScore);
    expect(saved?.importanceRank).toBeLessThan(NEW_CHAT_BAND_RANK);
  });
});

describe('getConvosByCursor ordered by importance', () => {
  beforeEach(async () => {
    await Conversation.create([
      scoredRow('low', 2, { userTurnCount: 5, totalCharCount: 40 }),
      scoredRow('high', 30),
      scoredRow('mid', 10),
    ]);
  });

  it('returns rows in score order with the counters exposed', async () => {
    const page = await methods.getConvosByCursor(USER, { sortBy: 'importance', limit: 10 });

    expect(page.conversations.map((convo) => convo.conversationId)).toEqual(['high', 'mid', 'low']);
    expect(page.conversations[0].importanceScore).toBe(30);
    expect(page.conversations[2].userTurnCount).toBe(5);
    expect(page.conversations[2].totalCharCount).toBe(40);
  });

  it('pages across a rank boundary and puts a row the server has not ranked last', async () => {
    await Conversation.create({
      conversationId: 'unscored',
      user: USER,
      endpoint: 'openAI',
      title: 'Unscored',
    });

    const first = await methods.getConvosByCursor(USER, { sortBy: 'importance', limit: 2 });
    expect(first.conversations.map((convo) => convo.conversationId)).toEqual(['high', 'mid']);
    expect(first.nextCursor).not.toBeNull();

    const second = await methods.getConvosByCursor(USER, {
      sortBy: 'importance',
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.conversations.map((convo) => convo.conversationId)).toEqual(['low', 'unscored']);
    expect(second.nextCursor).toBeNull();

    const third = await methods.getConvosByCursor(USER, {
      sortBy: 'importance',
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(third.conversations.map((convo) => convo.conversationId)).toEqual(['low']);
  });

  it('still orders by updatedAt when asked', async () => {
    const page = await methods.getConvosByCursor(USER, { sortBy: 'updatedAt', limit: 10 });
    expect(page.conversations).toHaveLength(3);
  });
});

describe('getConvosByCursor with the new-chat band', () => {
  const HOUR_MS = 60 * 60_000;
  const started = new Date();

  /** A chat in the band: fewer than three user turns, so it carries the band key. */
  const bandRow = (conversationId: string, extra: Partial<IConversation> = {}) => ({
    conversationId,
    user: USER,
    endpoint: 'openAI',
    title: conversationId,
    userTurnCount: 1,
    totalCharCount: 60,
    importanceScore: 12,
    importanceRank: NEW_CHAT_BAND_RANK,
    ...extra,
  });

  beforeEach(async () => {
    await Conversation.create([
      bandRow('new-old', { updatedAt: new Date(started.getTime() - HOUR_MS) }),
      bandRow('new-fresh', { userTurnCount: 2, updatedAt: started }),
      scoredRow('long-a', 120, { userTurnCount: 40, updatedAt: started }),
      scoredRow('long-b', 60, { userTurnCount: 20, updatedAt: started }),
    ]);
    for (const conversationId of ['new-old', 'new-fresh', 'long-a', 'long-b']) {
      /* `create` stamps the write time, so the order under test has to be written in after it. */
      const updatedAt =
        conversationId === 'new-old'
          ? new Date(started.getTime() - HOUR_MS)
          : new Date(started.getTime());
      await stampUpdatedAt(conversationId, updatedAt);
    }
  });

  it('pages the band above every scored chat and orders the band by activity', async () => {
    const page = await methods.getConvosByCursor(USER, { sortBy: 'importance', limit: 10 });

    expect(page.conversations.map((convo) => convo.conversationId)).toEqual([
      'new-fresh',
      'new-old',
      'long-a',
      'long-b',
    ]);
  });

  it('holds the first turn at the top of the band while a long chat waits below it', async () => {
    /* The chat the user is typing in: one question, so its score is the smallest in the list.
       It still pages first, which is the whole point of the band. */
    await Conversation.create(bandRow('typing', { importanceScore: 3 }));
    await stampUpdatedAt('typing', new Date(started.getTime() + HOUR_MS));

    const page = await methods.getConvosByCursor(USER, { sortBy: 'importance', limit: 10 });

    expect(page.conversations[0].conversationId).toBe('typing');
    expect(page.conversations[0].importanceScore).toBe(3);
  });

  it('loses no row when a chat crosses out of the band mid-scroll', async () => {
    const first = await methods.getConvosByCursor(USER, { sortBy: 'importance', limit: 2 });
    expect(first.conversations.map((convo) => convo.conversationId)).toEqual([
      'new-fresh',
      'new-old',
    ]);

    /* The user's third question in `new-old`: its rank becomes its score, and that score falls
       between two rows the user has not reached yet. */
    await Conversation.updateOne(
      { conversationId: 'new-old' },
      { $set: { userTurnCount: 3, importanceScore: 80, importanceRank: 80 } },
      { timestamps: false },
    );

    const second = await methods.getConvosByCursor(USER, {
      sortBy: 'importance',
      limit: 2,
      cursor: first.nextCursor,
    });
    const third = await methods.getConvosByCursor(USER, {
      sortBy: 'importance',
      limit: 2,
      cursor: second.nextCursor,
    });

    const served = [...first.conversations, ...second.conversations, ...third.conversations].map(
      (convo) => convo.conversationId,
    );
    /* Nothing the user had not seen is skipped: the rest of the scored band pages on. The
       crossing row is offered again because its key moved below the boundary — the client keeps
       the copy it already holds, which is what it does for every other row whose key drifts. */
    expect(served.filter((id) => id === 'long-a')).toHaveLength(1);
    expect(served.filter((id) => id === 'long-b')).toHaveLength(1);
    expect(served.filter((id) => id === 'new-old')).toHaveLength(2);
    /* The crossing row comes back at its scored place, between the two rows the user has not
       reached; the copy the sidebar already holds is the one it keeps. */
    expect(second.conversations.map((convo) => convo.conversationId)).toEqual([
      'long-a',
      'new-old',
    ]);
    expect(third.conversations.map((convo) => convo.conversationId)).toEqual(['long-b']);
  });

  it('pages a chat that crosses while the boundary is still inside the band', async () => {
    const first = await methods.getConvosByCursor(USER, { sortBy: 'importance', limit: 1 });
    expect(first.conversations.map((convo) => convo.conversationId)).toEqual(['new-fresh']);

    await Conversation.updateOne(
      { conversationId: 'new-old' },
      { $set: { userTurnCount: 3, importanceScore: 5, importanceRank: 5 } },
      { timestamps: false },
    );

    const second = await methods.getConvosByCursor(USER, {
      sortBy: 'importance',
      limit: 10,
      cursor: first.nextCursor,
    });
    /* The boundary was a band row, so the crossing chat falls to the scored tail of the same
       page rather than disappearing until the next full refetch. */
    expect(second.conversations.map((convo) => convo.conversationId)).toEqual([
      'long-a',
      'long-b',
      'new-old',
    ]);
  });
});

describe('refreshConvoImportanceScores', () => {
  it('backfills counters from messages for a conversation that never had them', async () => {
    await Conversation.create({
      conversationId: 'legacy',
      user: USER,
      endpoint: 'openAI',
      title: 'Legacy',
    });
    await saveMessage({
      messageId: 'm1',
      conversationId: 'legacy',
      isCreatedByUser: true,
      text: 'question',
    });
    await saveMessage({
      messageId: 'm2',
      conversationId: 'legacy',
      text: 'answer',
    });

    const result = await methods.refreshConvoImportanceScores(USER);

    expect(result.backfilled).toBe(1);
    const refreshed = await methods.getConvo(USER, 'legacy');
    expect(refreshed?.userTurnCount).toBe(1);
    expect(refreshed?.totalCharCount).toBe('question'.length + 'answer'.length);
    expect(refreshed?.importanceScore).toBeGreaterThan(0);
    /* One question counted from its messages: still in the band. */
    expect(refreshed?.importanceRank).toBe(NEW_CHAT_BAND_RANK);
    expect(refreshed?.importanceScoredAt).toBeInstanceOf(Date);
  });

  it('stamps the rank on a row that has a score but no rank', async () => {
    const scoredAt = new Date(Date.now() - 30 * DAY_MS);
    await Conversation.create({
      conversationId: 'before-rank',
      user: USER,
      endpoint: 'openAI',
      userTurnCount: 9,
      totalCharCount: 900,
      importanceScore: 42,
      importanceScoredAt: scoredAt,
    });
    await Conversation.create({
      conversationId: 'before-rank-new',
      user: USER,
      endpoint: 'openAI',
      userTurnCount: 1,
      totalCharCount: 40,
      importanceScore: 6,
      importanceScoredAt: scoredAt,
    });

    /* A row the old code scored is fresh by the score's own clock, so without this the migration
       would never reach it and a two-question chat would stay below the long ones forever. */
    const result = await methods.refreshConvoImportanceScores(USER, { now: scoredAt });

    expect(result.refreshed).toBe(2);
    const scored = await methods.getConvo(USER, 'before-rank');
    expect(scored?.importanceRank).toBe(scored?.importanceScore);
    const fresh = await methods.getConvo(USER, 'before-rank-new');
    expect(fresh?.importanceRank).toBe(NEW_CHAT_BAND_RANK);
  });

  it('leaves a freshly scored conversation untouched', async () => {
    const scoredAt = new Date();
    await Conversation.create({
      conversationId: 'fresh',
      user: USER,
      endpoint: 'openAI',
      userTurnCount: 1,
      totalCharCount: 10,
      importanceScore: 5,
      importanceRank: NEW_CHAT_BAND_RANK,
      importanceScoredAt: scoredAt,
    });

    const result = await methods.refreshConvoImportanceScores(USER, { now: scoredAt });

    expect(result.refreshed).toBe(0);
  });

  it('recomputes a stale score with decay applied', async () => {
    const conversation = await Conversation.create({
      conversationId: 'stale',
      user: USER,
      endpoint: 'openAI',
      userTurnCount: 4,
      totalCharCount: 2000,
      attachmentCount: 0,
      importanceScore: 100,
      importanceScoredAt: new Date(Date.now() - 30 * DAY_MS),
    });
    await ageConvo('stale', 21);

    const result = await methods.refreshConvoImportanceScores(USER);

    expect(result.refreshed).toBe(1);
    const refreshed = await methods.getConvo(USER, 'stale');
    expect(refreshed?.importanceScore).toBeLessThan(100);
    expect(refreshed?.importanceScore).toBeLessThan(conversation.importanceScore ?? 0);
    /* Four turns: the rank follows the decayed score down, as the band promises. */
    expect(refreshed?.importanceRank).toBe(refreshed?.importanceScore);
  });

  it('raises the score for bookmarks and a pin', async () => {
    await Conversation.create([
      {
        conversationId: 'plain',
        user: USER,
        endpoint: 'openAI',
        userTurnCount: 1,
        totalCharCount: 100,
      },
      {
        conversationId: 'curated',
        user: USER,
        endpoint: 'openAI',
        userTurnCount: 1,
        totalCharCount: 100,
        pinned: true,
        tags: ['keep'],
      },
    ]);

    await methods.refreshConvoImportanceScores(USER);

    const plain = await methods.getConvo(USER, 'plain');
    const curated = await methods.getConvo(USER, 'curated');
    expect(curated?.importanceScore).toBeGreaterThan(plain?.importanceScore ?? 0);
  });

  it('bounds how many rows one call refreshes', async () => {
    await Conversation.create([
      { conversationId: 'a', user: USER, endpoint: 'openAI', userTurnCount: 1, totalCharCount: 10 },
      { conversationId: 'b', user: USER, endpoint: 'openAI', userTurnCount: 1, totalCharCount: 10 },
      { conversationId: 'c', user: USER, endpoint: 'openAI', userTurnCount: 1, totalCharCount: 10 },
    ]);

    const result = await methods.refreshConvoImportanceScores(USER, { limit: 2 });

    expect(result.refreshed).toBe(2);
  });
});

describe('archiveQuietConvos', () => {
  const createConvo = (conversationId: string, fields: Partial<IConversation> = {}) =>
    Conversation.create({
      conversationId,
      user: USER,
      endpoint: 'openAI',
      title: conversationId,
      userTurnCount: 1,
      totalCharCount: 20,
      ...fields,
    });

  it('does nothing when the window is zero', async () => {
    await createConvo('old');
    await ageConvo('old', 30);

    const result = await methods.archiveQuietConvos(USER, 0);

    expect(result.archivedCount).toBe(0);
    const stored = await methods.getConvo(USER, 'old');
    expect(stored?.isArchived).not.toBe(true);
  });

  it('archives a one-question chat older than the window and keeps its updatedAt', async () => {
    await createConvo('old');
    const updatedAt = await ageConvo('old', 10);

    const result = await methods.archiveQuietConvos(USER, 7);

    expect(result.archivedCount).toBe(1);
    const stored = await methods.getConvo(USER, 'old');
    expect(stored?.isArchived).toBe(true);
    expect(stored?.archivedAt).toBeInstanceOf(Date);
    expect(new Date(stored?.updatedAt ?? 0).toISOString()).toBe(updatedAt.toISOString());
  });

  it('leaves a fresh quiet chat in the active list', async () => {
    await createConvo('fresh');
    await ageConvo('fresh', 2);

    const result = await methods.archiveQuietConvos(USER, 7);

    expect(result.archivedCount).toBe(0);
    const stored = await methods.getConvo(USER, 'fresh');
    expect(stored?.isArchived).not.toBe(true);
  });

  it('leaves a two-turn conversation alone however old', async () => {
    await createConvo('two-turns', { userTurnCount: 2 });
    await ageConvo('two-turns', 60);

    const result = await methods.archiveQuietConvos(USER, 7);

    expect(result.archivedCount).toBe(0);
  });

  it('leaves pinned, tagged and project-filed chats alone', async () => {
    const project = await ChatProject.create({
      name: 'Project',
      user: USER,
    });
    await createConvo('pinned', { pinned: true });
    await createConvo('tagged', { tags: ['keep'] });
    await createConvo('filed', { chatProjectId: String(project._id) });
    for (const conversationId of ['pinned', 'tagged', 'filed']) {
      await ageConvo(conversationId, 30);
    }

    const result = await methods.archiveQuietConvos(USER, 7);

    expect(result.archivedCount).toBe(0);
  });

  it('does not re-stamp a chat that is already archived', async () => {
    const archivedAt = new Date(Date.now() - 40 * DAY_MS);
    await createConvo('archived', { isArchived: true, archivedAt });
    await ageConvo('archived', 30);

    const result = await methods.archiveQuietConvos(USER, 7);

    expect(result.archivedCount).toBe(0);
    const stored = await methods.getConvo(USER, 'archived');
    expect(new Date(stored?.archivedAt ?? 0).toISOString()).toBe(archivedAt.toISOString());
  });

  it('makes the archived quiet chat reachable in the archive list', async () => {
    await createConvo('old');
    await ageConvo('old', 10);
    await methods.archiveQuietConvos(USER, 7);

    const active = await methods.getConvosByCursor(USER, { sortBy: 'importance' });
    expect(active.conversations.map((convo) => convo.conversationId)).toEqual([]);

    const archived = await methods.getConvosByCursor(USER, { isArchived: true });
    expect(archived.conversations.map((convo) => convo.conversationId)).toEqual(['old']);
  });
});
