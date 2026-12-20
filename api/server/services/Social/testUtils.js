/* Shared fixtures for the social graph specs: a scratch database and in-memory Mongo users. */
const crypto = require('crypto');
const { Database } = require('arangojs');

const testUrl = process.env.ARANGO_TEST_URL;

const users = {
  alice: {
    _id: 'a00000000000000000000001',
    name: 'Alice',
    username: 'alice',
    email: 'alice@example.com',
  },
  bob: { _id: 'b00000000000000000000002', name: 'Bob', username: 'bob', email: 'bob@example.com' },
  carol: {
    _id: 'c00000000000000000000003',
    name: 'Carol',
    username: 'carol',
    email: 'carol@example.com',
  },
  dave: {
    _id: 'd00000000000000000000004',
    name: 'Dave',
    username: 'dave',
    email: 'dave@example.com',
  },
};

/** conversationId -> owner id, the Mongo side of conversation ownership */
const conversations = (globalThis.__socialTestConversations ??= new Map());

function findUser(criteria) {
  const match = Object.values(users).find((user) =>
    Object.entries(criteria).every(([key, value]) => String(user[key]) === String(value)),
  );
  return Promise.resolve(match ? { ...match } : null);
}

function getUserById(id) {
  return findUser({ _id: id });
}

function getConvo(user, conversationId) {
  const owner = conversations.get(conversationId);
  if (owner !== user) {
    return Promise.resolve(null);
  }
  return Promise.resolve({ conversationId, user, title: `title of ${conversationId}` });
}

function useScratchDatabase() {
  const name = `social_test_${crypto.randomBytes(4).toString('hex')}`;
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
  users,
  conversations,
  findUser,
  getUserById,
  getConvo,
  useScratchDatabase,
};
