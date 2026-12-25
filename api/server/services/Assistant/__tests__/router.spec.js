const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const mockSaved = [];
jest.mock('~/models', () => ({
  saveMessage: async (_ctx, message) => {
    /* Saved at the test clock, so the topic rule ("continue within N minutes") sees real ages. */
    const saved = { createdAt: new Date(mockClock.t + mockSaved.length), ...message };
    mockSaved.push(saved);
    return saved;
  },
  getMessages: async (filter) =>
    mockSaved.filter((m) => m.conversationId === filter.conversationId),
  saveConvo: async () => ({}),
}));
jest.mock('~/server/services/Personas', () => ({ isEnabled: () => false }));
jest.mock('~/server/services/Social', () => ({ isEnabled: () => false }));

const family = require('../family');
const logs = require('../logs');
const handoffs = require('../handoff');
const { createReminderService } = require('../service');
const { createRouter } = require('../router');
const { resetHomeTools } = require('../tools');

let mongo;
let ids;
const mockClock = { t: 0 };
const now = () => mockClock.t;

/** A scripted OpenAI-compatible model: each call takes the next reply off the script. */
function scripted(replies) {
  const calls = [];
  const complete = async ({ messages, tools }) => {
    calls.push({
      messages: messages.map((m) => ({ ...m })),
      tools: (tools ?? []).map((t) => t.function.name),
      raw: tools ?? [],
    });
    const next = replies.shift();
    if (!next) {
      throw new Error('script ran out');
    }
    return { message: typeof next === 'function' ? next(messages) : next, ms: 5 };
  };
  return { complete, calls };
}
const toolCall = (name, args, id = `call_${name}`) => ({
  role: 'assistant',
  content: '',
  tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
const say = (content) => ({ role: 'assistant', content });

const pages = {
  'https://simple.wikipedia.org/wiki/Volcano': 'A volcano is a mountain that can erupt.',
  'https://example.test/scary': 'graphic content',
  'https://example.test/fine': 'A page about cats.',
};
const mcpCalls = [];
const mcp = async (_user, server, tool, args) => {
  mcpCalls.push({ server, tool, args });
  if (tool === 'web_fetch') {
    return pages[args.url] ?? 'empty';
  }
  return `results for ${args.query}`;
};
const pushes = [];
const push = () => ({ notifyUser: async (userId, input) => pushes.push({ userId, ...input }) });

/* What each home server answers to tools/list. */
const homeServers = {};
const listed = [];
const listTools = async (_user, server) => {
  listed.push(server);
  return homeServers[server] ?? [];
};
const lightTools = [
  {
    name: 'light_off',
    description: 'Switch a light off.',
    parameters: {
      type: 'object',
      properties: { device: { type: 'string' } },
      required: ['device'],
    },
  },
  { name: 'light_on', description: 'Switch a light on.', parameters: { type: 'object' } },
  { name: 'light_status', description: 'Read lights.', parameters: { type: 'object' } },
];

function router(script) {
  const service = createReminderService({ now });
  return createRouter({ service, now, complete: script.complete, mcp, push, listTools });
}

beforeAll(async () => {
  process.env.ASSISTANT_ENDPOINT = 'Mock';
  process.env.ASSISTANT_MODEL = 'mock-chat';
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await mongoose.connection.db.dropDatabase();
  mockSaved.length = 0;
  mcpCalls.length = 0;
  pushes.length = 0;
  listed.length = 0;
  for (const key of Object.keys(homeServers)) {
    delete homeServers[key];
  }
  resetHomeTools();
  mockClock.t = Date.parse('2026-12-24T17:05:00Z');
  const User =
    mongoose.models.User ??
    mongoose.model('User', new mongoose.Schema({ name: String, username: String, role: String }));
  const mom = await User.create({ name: 'Alex', username: 'alex', role: 'ADULT' });
  const kid = await User.create({ name: 'Kid', username: 'kid', role: 'USER' });
  ids = {
    mom: { id: String(mom._id), name: 'Alex', role: 'ADULT' },
    kid: { id: String(kid._id), name: 'Kid', role: 'USER' },
  };
  await family.setGuardianship({ role: 'ADMIN' }, ids.kid.id, {
    guardians: [ids.mom.id],
    ageBand: 'child8',
  });
});

describe('tier 0', () => {
  it('sets a timer by rule with no model call, and writes both sides into the Assistant chat', async () => {
    const script = scripted([]);
    const out = await router(script).handle({
      user: ids.mom,
      text: 'set a timer for 10 minutes',
      via: 'talk',
      tz: 'Europe/Berlin',
    });
    expect(out.route).toEqual({ tier: 0, rule: 'grammar', decidedBy: 'rule' });
    expect(out.text).toBe('Timer set for 10 min.');
    expect(out.actions[0]).toMatchObject({ type: 'reminder_created', reminder: { kind: 'timer' } });
    expect(script.calls).toHaveLength(0);
    expect(mockSaved.map((m) => [m.isCreatedByUser, m.metadata.assistant.via])).toEqual([
      [true, 'talk'],
      [false, 'talk'],
    ]);
  });

  it('answers the time in the person zone and language', async () => {
    const out = await router(scripted([])).handle({
      user: ids.mom,
      text: 'который час',
      tz: 'Europe/Berlin',
    });
    expect(out.text).toBe('Сейчас 18:05.');
  });

  it('writes a route row with timings and never the words', async () => {
    await router(scripted([])).handle({
      user: ids.mom,
      text: 'what time is it',
      tz: 'Europe/Berlin',
      msStt: 700,
    });
    const rows = await logs.routeModel().find().lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tier: 0,
      rule: 'grammar',
      decidedBy: 'rule',
      msStt: 700,
      kid: false,
    });
    expect(JSON.stringify(rows[0])).not.toMatch(/time is it/);
    expect(rows[0].userKey).not.toBe(ids.mom.id);
  });
});

describe('tier 1', () => {
  it('creates a reminder from a model tool call and states the normalised time', async () => {
    const script = scripted([
      toolCall('reminder_create', {
        text: 'piano',
        rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
        dtstart: '2026-12-24T16:30',
      }),
      (messages) => say(`Done: ${JSON.parse(messages[messages.length - 1].content).when}`),
    ]);
    const out = await router(script).handle({
      user: ids.mom,
      text: 'remind me about piano on weekdays at 4:30 pm',
      tz: 'Europe/Berlin',
    });
    expect(out.route).toEqual({ tier: 1, rule: 'model', decidedBy: 'qwen4' });
    expect(out.text).toBe('Done: weekdays at 16:30, first tomorrow 16:30');
    expect(script.calls[0].tools).toContain('handoff_to_session');
    expect(script.calls[0].messages[script.calls[0].messages.length - 1].content).toMatch(
      /^\[now 2026-12-24 18:05 Thu \(Europe\/Berlin\)\]/,
    );
  });

  it('keeps the fixed prompt first so it caches across calls', async () => {
    const script = scripted([say('one'), say('two')]);
    const r = router(script);
    await r.handle({ user: ids.mom, text: 'tell me a joke', tz: 'Europe/Berlin' });
    mockClock.t += 60_000;
    await r.handle({ user: ids.mom, text: 'another one', tz: 'Europe/Berlin' });
    expect(script.calls[1].messages[0]).toEqual(script.calls[0].messages[0]);
    expect(script.calls[1].messages.slice(1).map((m) => m.content)).toEqual([
      'tell me a joke',
      'one',
      '[now 2026-12-24 18:06 Thu (Europe/Berlin)]\nanother one',
    ]);
  });

  it('queues a handoff the model asks for, as tier 2', async () => {
    const script = scripted([
      toolCall('handoff_to_session', { task: 'compare three backup tools and write it up' }),
      say('Sent to your session.'),
    ]);
    const out = await router(script).handle({
      user: ids.mom,
      text: 'compare three backup tools for me and write it up',
      tz: 'Europe/Berlin',
    });
    expect(out.route.tier).toBe(2);
    const queued = await handoffs.model().find().lean();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ user: ids.mom.id, state: 'queued' });
    expect(mockSaved[mockSaved.length - 1].metadata.assistant.handoff).toMatchObject({
      state: 'queued',
    });
  });

  it('sends a work verb straight to tier 2 without a model call', async () => {
    const script = scripted([]);
    const out = await router(script).handle({
      user: ids.mom,
      text: 'refactor the scheduler module please',
      tz: 'Europe/Berlin',
    });
    expect(out.route).toEqual({ tier: 2, rule: 'work', decidedBy: 'rule' });
    expect(script.calls).toHaveLength(0);
  });

  it('turns a reminder for a kid into a card, not a write', async () => {
    const script = scripted([
      toolCall('reminder_create', { text: 'practice piano', in_minutes: 30, for_person: 'Kid' }),
      say('Confirm it on the card.'),
    ]);
    const out = await router(script).handle({
      user: ids.mom,
      text: 'remind Kid to practice piano in 30 minutes',
      tz: 'Europe/Berlin',
    });
    expect(out.cards).toEqual([
      expect.objectContaining({ type: 'reminder_for_other', forUserId: ids.kid.id }),
    ]);
    expect(await mongoose.models.AssistantReminder.countDocuments()).toBe(0);
  });
});

describe('home', () => {
  const homeOf = (raw) => raw.find((t) => t.function.name === 'home');

  it('offers the device tools the home server lists, as an enum', async () => {
    homeServers.home = lightTools;
    const script = scripted([
      toolCall('home', { tool: 'light_off', arguments: { device: 'kitchen' } }),
      say('Kitchen light is off.'),
    ]);
    const out = await router(script).handle({
      user: ids.mom,
      text: 'switch off the kitchen light',
      tz: 'Europe/Berlin',
    });
    expect(script.calls[0].tools).toContain('home');
    const home = homeOf(script.calls[0].raw);
    expect(home.function.parameters.properties.tool.enum).toEqual([
      'light_off',
      'light_on',
      'light_status',
    ]);
    expect(home.function.description).toContain('light_off(device*): Switch a light off.');
    expect(mcpCalls).toEqual([{ server: 'home', tool: 'light_off', args: { device: 'kitchen' } }]);
    expect(out.actions).toEqual([{ type: 'home', tool: 'light_off' }]);
  });

  it('refuses a device tool name the server did not list', async () => {
    homeServers.home = lightTools;
    const script = scripted([toolCall('home', { tool: 'set_light' }), say('Sorry.')]);
    await router(script).handle({ user: ids.mom, text: 'lights off', tz: 'Europe/Berlin' });
    const last = script.calls[1].messages[script.calls[1].messages.length - 1];
    expect(JSON.parse(last.content).error).toMatch(/no device tool set_light/);
    expect(mcpCalls).toHaveLength(0);
  });

  it('keeps the confirm rule: a listed switch-on still needs a card', async () => {
    homeServers.home = lightTools;
    const script = scripted([toolCall('home', { tool: 'light_on' }), say('Use the Home chat.')]);
    await router(script).handle({ user: ids.mom, text: 'lights on', tz: 'Europe/Berlin' });
    const last = script.calls[1].messages[script.calls[1].messages.length - 1];
    expect(JSON.parse(last.content).error).toMatch(/needs a confirmation card/);
    expect(mcpCalls).toHaveLength(0);
  });

  it('leaves home out when the server lists nothing, and lists once per few minutes', async () => {
    const script = scripted([say('one'), say('two')]);
    const r = router(script);
    await r.handle({ user: ids.mom, text: 'tell me a joke', tz: 'Europe/Berlin' });
    expect(script.calls[0].tools).not.toContain('home');
    homeServers.home = lightTools;
    mockClock.t += 10_000;
    await r.handle({ user: ids.mom, text: 'another one', tz: 'Europe/Berlin' });
    expect(script.calls[1].tools).not.toContain('home');
    expect(listed).toEqual(['home']);
  });

  it('asks the kids server for a kid, never the full one', async () => {
    homeServers.home = lightTools;
    const script = scripted([say('hi')]);
    await router(script).handle({ user: ids.kid, text: 'hello there', tz: 'Europe/Berlin' });
    expect(listed).toEqual(['home-kids']);
    expect(script.calls[0].tools).not.toContain('home');
  });
});

describe('kids', () => {
  it('get no handoff tool and no work route', async () => {
    const script = scripted([say('I can only help with small things.')]);
    const out = await router(script).handle({
      user: ids.kid,
      text: 'refactor the scheduler module please',
      tz: 'Europe/Berlin',
    });
    expect(out.route.tier).toBe(1);
    expect(script.calls[0].tools).not.toContain('handoff_to_session');
    expect(script.calls[0].tools).toEqual(
      expect.arrayContaining(['web_search', 'web_fetch', 'reminder_create']),
    );
    expect(script.calls[0].messages[1].content).toMatch(/talking with a child/);
  });

  it('refuses a model call for a tool outside the kid set', async () => {
    const script = scripted([toolCall('handoff_to_session', { task: 'x' }), say('ok')]);
    await router(script).handle({ user: ids.kid, text: 'do my homework', tz: 'Europe/Berlin' });
    expect(
      JSON.parse(script.calls[1].messages[script.calls[1].messages.length - 1].content),
    ).toEqual({ error: 'handoff_to_session is not available here' });
    expect(await handoffs.model().countDocuments()).toBe(0);
  });

  it('are refused outside allowed hours without a model call', async () => {
    await family.setKidSettings(ids.mom, ids.kid.id, {
      allowedHours: [{ days: [1, 2, 3, 4, 5], from: '07:00', to: '17:00' }],
    });
    const script = scripted([]);
    const out = await router(script).handle({
      user: ids.kid,
      text: 'what is a volcano',
      tz: 'Europe/Berlin',
    });
    expect(out.route.rule).toBe('hours');
    expect(script.calls).toHaveLength(0);
  });

  it('stop at the daily budget', async () => {
    await family.setKidSettings(ids.mom, ids.kid.id, { dailyBudget: 1 });
    const r = router(scripted([]));
    await r.handle({ user: ids.kid, text: 'what time is it', tz: 'Europe/Berlin' });
    const out = await r.handle({ user: ids.kid, text: 'what time is it', tz: 'Europe/Berlin' });
    expect(out.route.rule).toBe('budget');
  });

  describe.each([
    ['strict', 'https://example.test/fine', 'blocked', 'not on the allow-list', 0],
    ['strict', 'https://simple.wikipedia.org/wiki/Volcano', 'allowed', undefined, 0],
    ['standard', 'https://example.test/scary', 'blocked', 'graphic violence', 1],
    ['standard', 'https://example.test/fine', 'allowed', 'a page about cats', 1],
    ['relaxed', 'https://example.test/scary', 'allowed', undefined, 0],
  ])('at %s, fetching %s', (level, url, result, reason, checks) => {
    it(`is ${result} and logged for the guardian`, async () => {
      await family.setKidSettings(ids.mom, ids.kid.id, { level });
      const verdicts = {
        'https://example.test/scary': '{"ok": false, "reason": "graphic violence"}',
        'https://example.test/fine': '{"ok": true, "reason": "a page about cats"}',
      };
      const script = scripted([
        toolCall('web_search', { query: 'volcano for kids' }),
        toolCall('web_fetch', { url }),
        ...(checks ? [say(verdicts[url])] : []),
        say('Here is what I found.'),
      ]);
      await router(script).handle({
        user: ids.kid,
        text: 'tell me about volcanoes',
        tz: 'Europe/Berlin',
      });
      const log = await logs.kidLog(ids.kid.id);
      const fetchRow = log.find((row) => row.tool === 'web_fetch');
      expect(fetchRow).toMatchObject({ url, level, result, ...(reason && { reason }) });
      expect(log.find((row) => row.tool === 'web_search')).toMatchObject({
        query: 'volcano for kids',
        result: 'allowed',
      });
      const fetched = mcpCalls.filter((c) => c.tool === 'web_fetch').length;
      expect(fetched).toBe(level === 'strict' && result === 'blocked' ? 0 : 1);
      const toolResult = script.calls[script.calls.length - 1].messages
        .filter((m) => m.role === 'tool')
        .pop().content;
      if (result === 'blocked') {
        expect(JSON.parse(toolResult)).toMatchObject({ blocked: true });
      } else {
        expect(toolResult).toBe(pages[url]);
      }
      const guardianPushes = pushes.filter((p) => p.userId === ids.mom.id);
      expect(guardianPushes.length > 0).toBe(level === 'strict');
    });
  });

  describe('safe search on web_search', () => {
    const searchArgs = () => mcpCalls.find((c) => c.tool === 'web_search').args;
    const search = (user) =>
      router(scripted([toolCall('web_search', { query: 'volcano' }), say('ok')])).handle({
        user,
        text: 'search volcanoes',
        tz: 'Europe/Berlin',
      });

    beforeEach(() => {
      process.env.ASSISTANT_WEB_SAFESEARCH_ARG = 'safesearch';
    });
    afterEach(() => {
      delete process.env.ASSISTANT_WEB_SAFESEARCH_ARG;
    });

    it.each(['strict', 'standard', 'relaxed'])('is strict for a kid at %s', async (level) => {
      await family.setKidSettings(ids.mom, ids.kid.id, { level });
      await search(ids.kid);
      expect(searchArgs()).toEqual({ query: 'volcano', max_results: 5, safesearch: 'strict' });
    });

    it.each([
      ['strict', 'strict'],
      ['standard', 'moderate'],
      ['relaxed', 'off'],
    ])('follows an adult level %s as %s', async (level, want) => {
      await mongoose.models.AssistantFamily.updateOne(
        { user: ids.mom.id },
        { $set: { 'safety.level': level } },
        { upsert: true },
      );
      await search(ids.mom);
      expect(searchArgs().safesearch).toBe(want);
    });

    it('is moderate for an adult with no level', async () => {
      await search(ids.mom);
      expect(searchArgs().safesearch).toBe('moderate');
    });

    it('is strict for a USER account even with a stored override', async () => {
      await mongoose.models.AssistantFamily.updateOne(
        { user: ids.kid.id },
        { $set: { 'safety.level': 'relaxed', 'safety.overrides.safeSearch': 'off' } },
      );
      await search(ids.kid);
      expect(searchArgs().safesearch).toBe('strict');
    });

    it('is strict for a USER account an admin marked adult', async () => {
      await mongoose.models.AssistantFamily.updateOne(
        { user: ids.kid.id },
        { $set: { ageBand: 'adult', 'safety.level': 'relaxed' } },
      );
      expect(family.roleFrom(ids.kid, { ageBand: 'adult' })).toBe('adult');
      await search(ids.kid);
      expect(searchArgs().safesearch).toBe('strict');
    });

    it('sends no argument while the env names none', async () => {
      delete process.env.ASSISTANT_WEB_SAFESEARCH_ARG;
      await search(ids.kid);
      expect(searchArgs()).toEqual({ query: 'volcano', max_results: 5 });
    });
  });

  it('blocks a strict search for a mature topic and logs it', async () => {
    await family.setKidSettings(ids.mom, ids.kid.id, { level: 'strict' });
    const script = scripted([
      toolCall('web_search', { query: 'casino games' }),
      say('Ask a parent.'),
    ]);
    await router(script).handle({ user: ids.kid, text: 'find casino games', tz: 'Europe/Berlin' });
    expect(mcpCalls).toHaveLength(0);
    expect((await logs.kidLog(ids.kid.id))[0]).toMatchObject({
      tool: 'web_search',
      result: 'blocked',
    });
  });

  it('never has a page check fail open', async () => {
    const script = scripted([
      toolCall('web_fetch', { url: 'https://example.test/fine' }),
      say('not json'),
      say('ok'),
    ]);
    await router(script).handle({ user: ids.kid, text: 'read this', tz: 'Europe/Berlin' });
    expect((await logs.kidLog(ids.kid.id))[0]).toMatchObject({
      result: 'blocked',
      reason: 'the check gave no verdict',
    });
  });
});

const history = (call) => call.messages.filter((m) => m.role !== 'system').slice(0, -1);

describe('topics', () => {
  const contexts = () => mockSaved.map((m) => m.metadata.assistant.context);

  it('starts a new topic with no history after N minutes, and continues within N', async () => {
    const script = scripted([say('Paris'), say('about 2 million'), say('a fish')]);
    const r = router(script);
    await r.handle({ user: ids.mom, text: 'capital of France?', tz: 'Europe/Berlin' });
    mockClock.t += 2 * 60_000;
    await r.handle({ user: ids.mom, text: 'how many people live there?', tz: 'Europe/Berlin' });
    expect(history(script.calls[1]).map((m) => m.content)).toEqual(['capital of France?', 'Paris']);
    mockClock.t += 11 * 60_000;
    const out = await r.handle({ user: ids.mom, text: 'what is a carp?', tz: 'Europe/Berlin' });
    expect(history(script.calls[2])).toEqual([]);
    expect(out.context).toMatchObject({ mode: 'new', by: 'default', label: 'what is a carp?' });
    const [first, , second] = contexts();
    expect(second.id).toBe(first.id);
    expect(out.context.id).not.toBe(first.id);
  });

  it('honours the shown choice: a tapped "new" sends nothing, a default continue joins the shown topic', async () => {
    const script = scripted([say('one'), say('two'), say('three')]);
    const r = router(script);
    const a = await r.handle({ user: ids.mom, text: 'tell me about owls', tz: 'Europe/Berlin' });
    await r.handle({
      user: ids.mom,
      text: 'and about bats',
      context: 'new',
      contextBy: 'tap',
      tz: 'Europe/Berlin',
    });
    expect(history(script.calls[1])).toEqual([]);
    mockClock.t += 60 * 60_000;
    const out = await r.handle({
      user: ids.mom,
      text: 'how long do they live?',
      context: 'continue',
      contextId: a.context.id,
      tz: 'Europe/Berlin',
    });
    expect(history(script.calls[2]).map((m) => m.content)).toEqual(['tell me about owls', 'one']);
    expect(out.context).toMatchObject({ id: a.context.id, label: 'tell me about owls' });
  });

  it('treats a reminder as single shot: no history, and the old topic stays current', async () => {
    const script = scripted([
      say('Bats sleep upside down.'),
      toolCall('reminder_create', { text: 'call mum', in_minutes: 30 }),
      say('Reminder set.'),
      say('About 20 years.'),
    ]);
    const r = router(script);
    const a = await r.handle({ user: ids.mom, text: 'tell me about bats', tz: 'Europe/Berlin' });
    const rem = await r.handle({
      user: ids.mom,
      text: 'remind me to call mum in 30 minutes',
      tz: 'Europe/Berlin',
    });
    expect(history(script.calls[1])).toEqual([]);
    expect(rem.context).toMatchObject({ singleShot: true, mode: 'new' });
    expect(rem.next).toMatchObject({ id: a.context.id });
    const timer = await r.handle({ user: ids.mom, text: 'timer 5 minutes', tz: 'Europe/Berlin' });
    expect(timer.context.singleShot).toBe(true);
    const out = await r.handle({
      user: ids.mom,
      text: 'how long do they live?',
      tz: 'Europe/Berlin',
    });
    expect(out.context.id).toBe(a.context.id);
    expect(history(script.calls[3]).map((m) => m.content)).toEqual([
      'tell me about bats',
      'Bats sleep upside down.',
    ]);
  });

  it('lets an explicit continue pull the topic into a reminder', async () => {
    const script = scripted([
      say('The match starts at 20:00.'),
      toolCall('reminder_create', { text: 'match', in_minutes: 60 }),
      say('Set.'),
    ]);
    const r = router(script);
    const a = await r.handle({ user: ids.mom, text: 'when is the match?', tz: 'Europe/Berlin' });
    const out = await r.handle({
      user: ids.mom,
      text: 'remind me an hour before it',
      context: 'continue',
      contextId: a.context.id,
      contextBy: 'tap',
      tz: 'Europe/Berlin',
    });
    expect(out.context).toMatchObject({ id: a.context.id, by: 'tap' });
    expect(out.context.singleShot).toBeUndefined();
    expect(history(script.calls[1]).map((m) => m.content)).toEqual([
      'when is the match?',
      'The match starts at 20:00.',
    ]);
  });

  it.each([
    ['new topic', 'New topic.'],
    ['новая тема', 'Новая тема.'],
    ['neues Thema', 'Neues Thema.'],
  ])('routes "%s" as a tier 0 rule with no model call', async (text, reply) => {
    const script = scripted([]);
    const out = await router(script).handle({ user: ids.mom, text, tz: 'Europe/Berlin' });
    expect(out.route).toEqual({ tier: 0, rule: 'context', decidedBy: 'rule' });
    expect(out.text).toBe(reply);
    expect(out.context).toMatchObject({ mode: 'new', by: 'voice' });
    expect(script.calls).toHaveLength(0);
  });

  it('says which topic "continue" joins, and routes what follows a command under it', async () => {
    const script = scripted([say('Tuesday.'), say('Rust.')]);
    const r = router(script);
    const a = await r.handle({ user: ids.mom, text: 'when is piano?', tz: 'Europe/Berlin' });
    mockClock.t += 30 * 60_000;
    const cont = await r.handle({ user: ids.mom, text: 'продолжай', tz: 'Europe/Berlin' });
    expect(cont.text).toBe('Продолжаем: when is piano.');
    expect(cont.context).toMatchObject({ id: a.context.id, by: 'voice' });
    const fresh = await r.handle({
      user: ids.mom,
      text: 'New topic, what language is the fastest?',
      tz: 'Europe/Berlin',
    });
    expect(fresh.context).toMatchObject({
      mode: 'new',
      by: 'voice',
      label: 'what language is the fastest?',
    });
    expect(history(script.calls[1])).toEqual([]);
    expect(script.calls[1].messages.at(-1).content).toMatch(/\nwhat language is the fastest\?$/);
  });

  it('names a topic opened by a bare "new topic" from the first words said into it', async () => {
    const script = scripted([say('Rome.')]);
    const r = router(script);
    const cmd = await r.handle({ user: ids.mom, text: 'new topic', tz: 'Europe/Berlin' });
    const out = await r.handle({ user: ids.mom, text: 'capital of Italy?', tz: 'Europe/Berlin' });
    expect(out.context).toMatchObject({
      id: cmd.context.id,
      mode: 'new',
      label: 'capital of Italy?',
    });
    expect(out.next).toEqual({ id: cmd.context.id, label: 'capital of Italy?' });
  });

  it('labels every turn in the transcript a guardian reads', async () => {
    const r = router(scripted([say('hi')]));
    await r.handle({ user: ids.kid, text: 'hello there', tz: 'Europe/Berlin' });
    const { profile } = await require('../profile').ensureProfile(ids.kid.id);
    const rows = await require('../chat').transcript(profile);
    expect(rows.map((m) => m.context?.label)).toEqual(['hello there', 'hello there']);
  });
});

describe('locked phone', () => {
  it('sets a timer without unlocking', async () => {
    const out = await router(scripted([])).handle({
      user: ids.mom,
      text: 'timer 10 minutes',
      locked: true,
      tz: 'Europe/Berlin',
    });
    expect(out.text).toBe('Timer set for 10 min.');
  });

  it('refuses a question and a reminder list without a model call', async () => {
    const script = scripted([]);
    const r = router(script);
    for (const text of ['what do you remember about me?', 'what are my reminders']) {
      const out = await r.handle({ user: ids.mom, text, locked: true, tz: 'Europe/Berlin' });
      expect(out.route.rule).toBe('locked');
      expect(out.actions).toEqual([{ type: 'unlock' }]);
    }
    expect(script.calls).toHaveLength(0);
  });

  it('creates a reminder with only the reminder tool, no history and no recall', async () => {
    const recalled = [];
    const script = scripted([
      say('earlier'),
      toolCall('reminder_create', { text: 'bins', in_minutes: 60 }),
      say('Set.'),
    ]);
    const service = createReminderService({ now });
    const r = createRouter({
      service,
      now,
      complete: script.complete,
      mcp,
      push,
      listTools,
      recallFor: async () => {
        recalled.push(1);
        return 'secret fact';
      },
    });
    const a = await r.handle({ user: ids.mom, text: 'tell me a joke', tz: 'Europe/Berlin' });
    await r.handle({
      user: ids.mom,
      text: 'remind me about the bins in an hour',
      locked: true,
      context: 'continue',
      contextId: a.context.id,
      contextBy: 'tap',
      tz: 'Europe/Berlin',
    });
    expect(script.calls[1].tools).toEqual(['reminder_create']);
    expect(history(script.calls[1])).toEqual([]);
    expect(JSON.stringify(script.calls[1].messages)).not.toMatch(/secret fact/);
    expect(recalled).toHaveLength(1);
  });
});
