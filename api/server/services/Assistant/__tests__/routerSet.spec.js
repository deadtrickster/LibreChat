/**
 * The labelled router set (config/assistant-router-set.json) through the router with an oracle
 * model that calls the labelled tool. Rules must land every tier 0 and work row on their own;
 * every model row must reach the model with its tool on offer and end on its tier.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockSaved = [];
jest.mock('~/models', () => ({
  saveMessage: async (_ctx, message) => {
    const saved = { createdAt: new Date(1e12 + mockSaved.length * 1000), ...message };
    mockSaved.push(saved);
    return saved;
  },
  getMessages: async (filter) =>
    mockSaved.filter((m) => m.conversationId === filter.conversationId),
  saveConvo: async () => ({}),
}));
jest.mock('~/server/services/Personas', () => ({ isEnabled: () => false }));
jest.mock('~/server/services/Social', () => ({ isEnabled: () => false }));

const SET = require('../../../../../config/assistant-router-set.json');
const family = require('../family');
const { matchTier0 } = require('../grammar');
const { createReminderService } = require('../service');
const { createRouter } = require('../router');
const { resetHomeTools } = require('../tools');

const HOME_TOOLS = ['light_off', 'light_on', 'light_status', 'fan_off', 'sensor_read'].map(
  (name) => ({ name, description: name, parameters: { type: 'object' } }),
);

let mongo;
let users;
const clock = Date.parse('2026-12-24T09:05:00Z');

/** Answers like a model that always picks the labelled tool, if the router offers it. */
function oracle(row, seen) {
  let round = 0;
  return async ({ tools }) => {
    round += 1;
    const offered = (tools ?? []).map((t) => t.function.name);
    if (round === 1) {
      seen.offered = offered;
    }
    if (round === 1 && row.tool && offered.includes(row.tool)) {
      return {
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: row.tool, arguments: '{}' } },
          ],
        },
        ms: 1,
      };
    }
    return { message: { role: 'assistant', content: 'ok' }, ms: 1 };
  };
}

beforeAll(async () => {
  process.env.ASSISTANT_ENDPOINT = 'Mock';
  process.env.ASSISTANT_MODEL = 'mock-chat';
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const User =
    mongoose.models.User ??
    mongoose.model('User', new mongoose.Schema({ name: String, username: String, role: String }));
  const adult = await User.create({ name: 'Alex', username: 'alex', role: 'ADULT' });
  const kid = await User.create({ name: 'Kid', username: 'kid', role: 'USER' });
  users = {
    adult: { id: String(adult._id), name: 'Alex', role: 'ADULT' },
    kid: { id: String(kid._id), name: 'Kid', role: 'USER' },
  };
  await family.setGuardianship({ role: 'ADMIN' }, users.kid.id, {
    guardians: [users.adult.id],
    ageBand: 'child8',
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe('the labelled router set', () => {
  it('covers tiers 0-2, reminders and timers, en and de, kids and adults', () => {
    expect(SET.length).toBeGreaterThanOrEqual(150);
    for (const lang of ['en', 'de']) {
      const rows = SET.filter((r) => r.lang === lang);
      expect(new Set(rows.map((r) => r.tier))).toEqual(new Set([0, 1, 2]));
      expect(rows.some((r) => r.intent === 'timer_set')).toBe(true);
      expect(rows.some((r) => r.tool === 'reminder_create')).toBe(true);
      expect(rows.some((r) => r.who === 'kid')).toBe(true);
    }
    expect(SET.filter((r) => r.who === 'kid' && r.tier === 2)).toEqual([]);
  });

  it('routes every row to its labelled tier and tool on the mock model', async () => {
    const wrong = [];
    for (const row of SET) {
      resetHomeTools();
      const seen = {};
      let calls = 0;
      const model = oracle(row, seen);
      const router = createRouter({
        service: createReminderService({ now: () => clock }),
        now: () => clock,
        complete: (input) => {
          calls += 1;
          return model(input);
        },
        mcp: async () => 'result',
        push: () => ({ notifyUser: async () => null }),
        listTools: async () => HOME_TOOLS,
      });
      const out = await router.handle({
        user: users[row.who],
        text: row.text,
        tz: 'Europe/Berlin',
        lang: row.lang,
      });
      const byRule = row.tier === 0 || row.rule === 'work';
      const problems = [];
      if (out.route.tier !== row.tier) {
        problems.push(`tier ${out.route.tier}`);
      }
      if (row.tier === 0 && matchTier0(row.text)?.intent !== row.intent) {
        problems.push(`intent ${matchTier0(row.text)?.intent}`);
      }
      if (byRule && calls > 0) {
        problems.push('called the model');
      }
      if (!byRule && calls === 0) {
        problems.push(`decided by rule ${out.route.rule}`);
      }
      if (!byRule && row.tool && !seen.offered?.includes(row.tool)) {
        problems.push(`${row.tool} not offered`);
      }
      if (row.who === 'kid' && seen.offered?.includes('handoff_to_session')) {
        problems.push('handoff offered to a kid');
      }
      if (problems.length) {
        wrong.push(`${row.who} "${row.text}": ${problems.join(', ')}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
