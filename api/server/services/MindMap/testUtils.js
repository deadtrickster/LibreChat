/* Fixtures for the mind map specs: in-memory conversations, counting summariser and embedder. */
const crypto = require('crypto');
const { Database } = require('arangojs');

const testUrl = process.env.ARANGO_TEST_URL;

/** Vocabulary -> axis; a summary's vector is the sum of its known words' axes, normalised. */
const AXES = ['kubernetes', 'bread', 'guitar', 'taxes'];

function createFixtureStore() {
  const convs = [];
  return {
    convs,
    add(userId, { conversationId, title, topic, day, turns = 4, updatedAt }) {
      const conv = {
        userId,
        conversationId,
        title,
        topic,
        day,
        turns,
        updatedAt: new Date(updatedAt ?? `${day}T12:00:00Z`),
      };
      convs.push(conv);
      return conv;
    },
    async listConversations(userId, start, end) {
      return convs
        .filter((c) => c.userId === userId)
        .filter(
          (c) => new Date(`${c.day}T12:00:00Z`) >= start && new Date(`${c.day}T12:00:00Z`) < end,
        )
        .map((c) => ({
          conversationId: c.conversationId,
          title: c.title,
          updatedAt: c.updatedAt,
          periodTurns: c.turns,
        }));
    },
    async getMessages(userId, conversationId) {
      const c = convs.find((x) => x.userId === userId && x.conversationId === conversationId);
      return Array.from({ length: c.turns }, (_, i) => ({
        isCreatedByUser: i % 2 === 0,
        sender: i % 2 === 0 ? 'User' : 'Assistant',
        text: `${c.topic} message ${i}`,
      }));
    },
  };
}

function createCountingSummariser() {
  const calls = { summarise: [], nameTopics: [] };
  return {
    id: 'mock',
    calls,
    async summarise({ conversation, messages }) {
      calls.summarise.push(conversation.conversationId);
      const topic = messages[0].text.split(' ')[0];
      return { summary: `about ${topic}`, keyPoints: [`${topic} point`] };
    },
    async nameTopics({ clusters }) {
      calls.nameTopics.push(clusters.length);
      return clusters.map((c) => ({
        name: `Topic of ${c.conversations.map((x) => x.title).join(' + ')}`,
        summary: c.conversations.map((x) => x.summary).join('; '),
      }));
    },
  };
}

function createCountingEmbedder() {
  const calls = [];
  return {
    id: 'mock-axes',
    threshold: 0.8,
    relatedThreshold: 0.2,
    calls,
    async embed(texts) {
      calls.push(texts.length);
      return texts.map((text) => {
        const v = AXES.map((word) => (text.includes(word) ? 1 : 0));
        const n = Math.hypot(...v) || 1;
        return v.map((x) => x / n);
      });
    },
  };
}

function useScratchDatabase() {
  const name = `mindmap_test_${crypto.randomBytes(4).toString('hex')}`;
  process.env.ARANGO_URL = testUrl;
  process.env.ARANGO_DB = name;
  return async () => {
    const system = new Database({ url: testUrl });
    await system.dropDatabase(name).catch(() => {});
    system.close();
  };
}

module.exports = {
  testUrl,
  createFixtureStore,
  createCountingSummariser,
  createCountingEmbedder,
  useScratchDatabase,
};
