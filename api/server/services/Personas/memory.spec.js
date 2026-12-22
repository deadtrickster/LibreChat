const { createMemoryBridge } = require('./memory');

const persona = { personaId: 'neo', name: 'Neo', homeConversationId: 'home-neo' };
const groupMessages = [
  { messageId: 'm1', isCreatedByUser: true, user: 'u1', authorName: 'Morpheus', text: 'hi' },
  {
    messageId: 'm2',
    isCreatedByUser: false,
    sender: 'Trinity',
    text: 'I like trains',
    metadata: { personaId: 'trinity' },
    createdAt: '2026-12-20T10:00:00.000Z',
  },
];
const personas = [persona, { personaId: 'trinity', name: 'Trinity' }];

describe('persona memory bridge', () => {
  test('recall gets the people present and the last message as query', async () => {
    const memory = { buildMemoryContext: jest.fn(async () => 'facts') };
    const bridge = createMemoryBridge(memory);
    expect(await bridge.recallFor({ persona, groupMessages, personas })).toBe('facts');
    expect(memory.buildMemoryContext).toHaveBeenCalledWith(
      'neo',
      [
        { id: 'u1', kind: 'user', name: 'Morpheus' },
        { id: 'neo', kind: 'persona', name: 'Neo' },
        { id: 'trinity', kind: 'persona', name: 'Trinity' },
      ],
      { query: 'I like trains' },
    );
  });

  test('recall names the conversation of the turn as its audience', async () => {
    const memory = { buildMemoryContext: jest.fn(async () => 'facts') };
    await createMemoryBridge(memory).recallFor({
      persona,
      conversationId: 'c9',
      groupMessages,
      personas,
    });
    expect(memory.buildMemoryContext).toHaveBeenCalledWith('neo', expect.any(Array), {
      query: 'I like trains',
      conversationId: 'c9',
    });
  });

  test('the home chat is heard only by an audience inside its own', async () => {
    const { withinAudience } = require('../PersonaMemory/store');
    const audienceOf = jest.fn(async (_personaId, conversationId) => ({
      conversationId,
      humans: conversationId === persona.homeConversationId ? ['u1'] : ['u1', 'u2'],
    }));
    const bridge = createMemoryBridge({ audienceOf, withinAudience });
    expect(await bridge.hearsHome({ persona, conversationId: 'c1' })).toBe(false);
    expect(audienceOf).toHaveBeenCalledWith('neo', persona.homeConversationId);

    audienceOf.mockResolvedValue({ conversationId: 'c1', humans: ['u1'] });
    expect(await bridge.hearsHome({ persona, conversationId: 'c1' })).toBe(true);
    expect(
      await createMemoryBridge({ audienceOf }).hearsHome({ persona, conversationId: 'c1' }),
    ).toBe(true);

    audienceOf.mockRejectedValue(new Error('graph down'));
    expect(await bridge.hearsHome({ persona, conversationId: 'c1' })).toBe(false);
    expect(await createMemoryBridge(null).hearsHome({ persona, conversationId: 'c1' })).toBe(true);
  });

  test('tools are bound to the persona, the turn and the last speaker', async () => {
    const memory = { memoryTools: jest.fn(() => ['t']) };
    const bridge = createMemoryBridge(memory);
    const tools = await bridge.toolsFor({
      persona,
      conversationId: 'c1',
      messageId: 'new',
      groupMessages,
      personas,
    });
    expect(tools).toEqual(['t']);
    expect(memory.memoryTools).toHaveBeenCalledWith(
      'neo',
      expect.objectContaining({
        conversationId: 'c1',
        messageId: 'new',
        speaker: { id: 'trinity', kind: 'persona', name: 'Trinity' },
      }),
    );
  });

  test('observe hands the message to the extractor queue', async () => {
    const memory = { scheduleExtraction: jest.fn(async () => null) };
    const complete = jest.fn();
    await createMemoryBridge(memory).observe({
      persona,
      conversationId: 'c1',
      message: groupMessages[1],
      groupMessages,
      personas,
      complete,
    });
    expect(memory.scheduleExtraction).toHaveBeenCalledWith(
      'neo',
      expect.objectContaining({
        conversationId: 'c1',
        personaName: 'Neo',
        newMessages: [
          {
            messageId: 'm2',
            speaker: { id: 'trinity', kind: 'persona', name: 'Trinity' },
            text: 'I like trains',
            at: '2026-12-20T10:00:00.000Z',
          },
        ],
        recent: [expect.objectContaining({ messageId: 'm1', text: 'hi' })],
      }),
      { complete },
    );
  });

  test('without the memory module everything is a no-op', async () => {
    const bridge = createMemoryBridge(null);
    expect(await bridge.recallFor({ persona, groupMessages, personas })).toBe('');
    expect(await bridge.toolsFor({ persona, groupMessages, personas })).toEqual([]);
    expect(await bridge.observe({ persona, message: groupMessages[0], groupMessages })).toBeNull();
  });
});
