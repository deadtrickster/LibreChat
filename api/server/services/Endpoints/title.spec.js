const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockTitles = new Map();
jest.mock('~/cache/getLogStores', () => () => ({
  get: async (key) => mockTitles.get(key),
  set: async (key, value) => mockTitles.set(key, value),
  delete: async (key) => mockTitles.delete(key),
}));

const { Conversation, Message } = require('~/db/models');
const addAgentTitle = require('./agents/title');

describe('generated title reply provenance', () => {
  let mongo;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
  });
  beforeEach(async () => {
    await Conversation.deleteMany({});
    mockTitles.clear();
  });

  it('preserves reply activity through an automatic agent title without loading history', async () => {
    const conversationId = 'automatic-title';
    const replyAt = new Date('2026-08-16T10:00:00.000Z');
    await Conversation.create({
      conversationId,
      user: 'title-user',
      endpoint: 'agents',
      title: 'New Chat',
      createdAt: replyAt,
      updatedAt: replyAt,
      lastResponseAt: replyAt,
    });
    const req = { user: { id: 'title-user' }, body: {}, config: {} };
    const history = jest.spyOn(Message, 'find');
    try {
      await addAgentTitle(req, {
        text: 'Automatic title',
        conversationId,
        client: {
          options: { titleConvo: true },
          titleConvo: async () => 'Automatic title',
        },
      });
      const create = jest.fn();
      if (mode === 'assistant fallback') {
        create.mockRejectedValue(new Error('title service unavailable'));
      } else {
        create.mockResolvedValue({ choices: [{ message: { content: 'Automatic title' } }] });
      }
      mockInitializeClient.mockResolvedValue({ openai: { chat: { completions: { create } } } });
      const req = { user: { id: 'title-user' }, body: {}, config: {} };
      const history = jest.spyOn(Message, 'find');
      try {
        if (mode === 'agent') {
          await addAgentTitle(req, {
            text: 'Automatic title',
            response: { conversationId },
            client: {
              options: { titleConvo: true },
              titleConvo: async () => 'Automatic title',
            },
          });
        } else {
          await addAssistantTitle(req, {
            text: 'Automatic title',
            responseText: 'Assistant reply',
            conversationId,
          });
        }
        expect(history).not.toHaveBeenCalled();
        const saved = await Conversation.findOne({ conversationId }).lean();
        expect(saved.title).toBe('Automatic title');
        expect(saved.lastResponseAt).toEqual(replyAt);
        expect(saved.updatedAt).toEqual(replyAt);
      } finally {
        history.mockRestore();
      }
    },
  );

  it.each([
    ['the endpoint has model titles off', { titleConvo: false }, async () => 'unused'],
    ['the title model returns nothing', { titleConvo: true }, async () => undefined],
  ])('names an agent chat by its first prompt when %s', async (_case, options, titleConvo) => {
    const conversationId = `fallback-${options.titleConvo}`;
    await Conversation.create({
      conversationId,
      user: 'title-user',
      endpoint: 'agents',
      title: 'New Chat',
    });
    const req = { user: { id: 'title-user' }, body: {}, config: {} };
    await addAgentTitle(req, {
      text: '  What time does the school bus\n come on Monday and on Tuesday too?  ',
      response: { conversationId },
      client: { options, titleConvo },
    });
    const saved = await Conversation.findOne({ conversationId }).lean();
    expect(saved.title).toBe('What time does the school bus come on...');
  });

  it('keeps the default title when the first prompt is empty', () => {
    expect(addAgentTitle.fallbackTitleFromText('   ')).toBe('');
    expect(addAgentTitle.fallbackTitleFromText('Short one')).toBe('Short one');
  });
});
