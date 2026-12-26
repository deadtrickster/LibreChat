const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { Conversation, Message } = require('~/db/models');
const { listArtifacts, clampLimit } = require('./gallery');

const html = (id, title, body) =>
  `:::artifact{identifier="${id}" type="text/html" title="${title}"}\n\`\`\`html\n${body}\n\`\`\`\n:::`;

describe('artifacts gallery', () => {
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
    await Message.deleteMany({});
  });

  const seed = async () => {
    await Conversation.create([
      { conversationId: 'c1', user: 'u1', title: 'Heat pump research', endpoint: 'agents' },
      { conversationId: 'c2', user: 'u1', title: 'Garden layout', endpoint: 'agents' },
      { conversationId: 'c3', user: 'u2', title: 'Someone else', endpoint: 'agents' },
    ]);
    await Message.create([
      {
        messageId: 'm1',
        conversationId: 'c1',
        user: 'u1',
        isCreatedByUser: false,
        text: `Here:\n${html('calc', 'Radiator calculator', '<input type="number">')}`,
        createdAt: new Date('2026-12-20T10:00:00Z'),
      },
      {
        messageId: 'm2',
        conversationId: 'c2',
        user: 'u1',
        isCreatedByUser: false,
        text: '',
        content: [{ type: 'text', text: html('beds', 'Bed plan', '<svg></svg>') }],
        createdAt: new Date('2026-12-21T10:00:00Z'),
      },
      {
        messageId: 'm3',
        conversationId: 'c1',
        user: 'u1',
        isCreatedByUser: true,
        text: 'a prompt that mentions :::artifact is not one',
        createdAt: new Date('2026-12-22T10:00:00Z'),
      },
      {
        messageId: 'm4',
        conversationId: 'c3',
        user: 'u2',
        isCreatedByUser: false,
        text: html('x', 'Not yours', '<p>'),
        createdAt: new Date('2026-12-22T11:00:00Z'),
      },
      {
        messageId: 'm5',
        conversationId: 'gone',
        user: 'u1',
        isCreatedByUser: false,
        text: html('y', 'Deleted chat', '<p>'),
        createdAt: new Date('2026-12-23T11:00:00Z'),
      },
    ]);
  };

  it("lists the user's artifacts across chats, newest first, with their chat", async () => {
    await seed();
    const page = await listArtifacts('u1', {});
    expect(page.items.map((item) => [item.title, item.conversationTitle])).toEqual([
      ['Bed plan', 'Garden layout'],
      ['Radiator calculator', 'Heat pump research'],
    ]);
    expect(page.items[1]).toMatchObject({
      conversationId: 'c1',
      messageId: 'm1',
      identifier: 'calc',
      type: 'text/html',
      content: '<input type="number">',
      truncated: false,
    });
    expect(page.nextCursor).toBeNull();
  });

  it('pages by message with a cursor', async () => {
    await seed();
    const first = await listArtifacts('u1', { limit: '2' });
    /* The deleted chat's reply takes a slot on the page but lists nothing. */
    expect(first.items.map((item) => item.title)).toEqual(['Bed plan']);
    expect(first.nextCursor).toBe('2026-12-21T10:00:00.000Z');
    const second = await listArtifacts('u1', { limit: '2', before: first.nextCursor });
    expect(second.items.map((item) => item.title)).toEqual(['Radiator calculator']);
  });

  it('bounds the page size', () => {
    expect(clampLimit(undefined)).toBe(20);
    expect(clampLimit('500')).toBe(50);
    expect(clampLimit('-3')).toBe(20);
  });
});
