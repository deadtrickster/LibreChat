const { createFloor } = require('./floor');
const { buildReplyPrompt } = require('./context');

const CONVO = '11111111-1111-4111-8111-111111111111';
const HOME_NEO = '22222222-2222-4222-8222-222222222222';
const HOME_TRIN = '33333333-3333-4333-8333-333333333333';

const neo = {
  personaId: 'neo',
  owner: 'owner-1',
  name: 'Neo',
  avatar: '/images/neo.png',
  homeConversationId: HOME_NEO,
  endpoint: 'openAI',
  model: 'gpt-4.1',
  agentId: null,
  instructions: 'You are Neo. You doubt everything.',
};
const trinity = {
  ...neo,
  personaId: 'trinity',
  name: 'Trinity',
  avatar: null,
  homeConversationId: HOME_TRIN,
  instructions: 'You are Trinity. Short sentences.',
};

let seq = 0;
const human = (text, extra = {}) => ({
  messageId: `h-${++seq}`,
  conversationId: CONVO,
  isCreatedByUser: true,
  sender: 'User',
  authorName: 'Morpheus',
  user: 'owner-1',
  text,
  ...extra,
});

function setup({
  settings = {},
  decisions = {},
  personas = [neo, trinity],
  homeMessages = [],
} = {}) {
  const floorDoc = { settings, autonomousTurns: 0, lastSpokeAt: {} };
  const group = [];
  const saved = [];
  const timers = [];
  const service = {
    personasIn: jest.fn(async () => personas),
    getFloor: jest.fn(async () => JSON.parse(JSON.stringify(floorDoc))),
    setFloor: jest.fn(async (_id, patch) => {
      Object.assign(floorDoc, {
        ...patch,
        settings: { ...floorDoc.settings, ...(patch.settings ?? {}) },
        lastSpokeAt: { ...floorDoc.lastSpokeAt, ...(patch.lastSpokeAt ?? {}) },
      });
      return floorDoc;
    }),
    conversationOwner: jest.fn(async () => 'owner-1'),
  };
  const generator = {
    decide: jest.fn(async ({ persona }) =>
      JSON.stringify(decisions[persona.personaId] ?? { speak: false, urgency: 0 }),
    ),
    reply: jest.fn(async ({ persona }) => `${persona.name} speaks`),
  };
  const memory = {
    recallFor: jest.fn(async () => '- Morpheus: likes red pills [f1]'),
    toolsFor: jest.fn(async () => [{ name: 'memory_remember' }]),
  };
  const deps = {
    getMessages: jest.fn(async (filter) =>
      filter.conversationId === CONVO
        ? [...group]
        : homeMessages.filter((m) => m.conversationId === filter.conversationId),
    ),
    saveMessage: jest.fn(async (_ctx, message) => {
      saved.push(message);
      group.push(message);
      return message;
    }),
    getUserById: jest.fn(async (id) => ({ _id: id, role: 'USER' })),
    isBusy: jest.fn(async () => false),
    publish: jest.fn(),
    setTimeout: jest.fn((fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    }),
    clearTimeout: jest.fn((id) => {
      if (timers[id - 1]) {
        timers[id - 1].cleared = true;
      }
    }),
  };
  const floor = createFloor({ service, generator, memory, deps, random: () => 0.5 });
  const post = async (message) => {
    group.push(message);
    return floor.onMessage(message);
  };
  const fire = async () => {
    const timer = timers.find((t) => !t.cleared && !t.fired);
    if (!timer) {
      return null;
    }
    timer.fired = true;
    return timer.fn();
  };
  return { floor, service, generator, memory, deps, group, saved, timers, floorDoc, post, fire };
}

describe('persona floor', () => {
  test('speak decision is a tool-less call with the persona, the transcript and a JSON contract', async () => {
    const t = setup({ settings: { decider: { endpoint: 'cheap', model: 'mini' } } });
    await t.post(human('what is real?'));
    expect(t.generator.decide).toHaveBeenCalledTimes(2);
    const call = t.generator.decide.mock.calls.find(([arg]) => arg.persona.personaId === 'neo')[0];
    expect(call.decider).toEqual({ endpoint: 'cheap', model: 'mini' });
    expect(call.tools).toBeUndefined();
    expect(call.prompt.instructions).toContain('You are Neo. You doubt everything.');
    expect(call.prompt.instructions).toMatch(/"speak": true\|false, "urgency": 0\.\.1/);
    expect(call.prompt.messages).toEqual([{ role: 'user', content: 'Morpheus: what is real?' }]);
    expect(call.user).toMatchObject({ id: 'owner-1' });
  });

  test('the most urgent persona over the threshold gets the floor', async () => {
    const t = setup({
      settings: { threshold: 0.5 },
      decisions: { neo: { speak: true, urgency: 0.6 }, trinity: { speak: true, urgency: 0.9 } },
    });
    const chosen = await t.post(human('anyone?'));
    expect(chosen.persona.personaId).toBe('trinity');
    expect(chosen.delay).toBeGreaterThan(0);
    const reply = await t.fire();
    expect(reply.sender).toBe('Trinity');
  });

  test('nobody speaks when every urgency is under the threshold', async () => {
    const t = setup({
      settings: { threshold: 0.95 },
      decisions: { neo: { speak: true, urgency: 0.6 }, trinity: { speak: true, urgency: 0.9 } },
    });
    expect(await t.post(human('anyone?'))).toBeNull();
    expect(t.timers).toHaveLength(0);
  });

  test('the autonomous-turn budget stops a persona-only loop', async () => {
    const t = setup({
      settings: { budget: 3, cooldownMs: 0 },
      decisions: { neo: { speak: true, urgency: 0.9 }, trinity: { speak: true, urgency: 0.8 } },
    });
    await t.post(human('talk among yourselves'));
    for (let i = 0; i < 10; i++) {
      const reply = await t.fire();
      if (!reply) {
        break;
      }
      await t.floor.onMessage(reply);
    }
    expect(t.saved).toHaveLength(3);
    expect(t.floorDoc.autonomousTurns).toBe(3);
    expect(t.saved.map((m) => m.sender)).toEqual(['Neo', 'Trinity', 'Neo']);
  });

  test('a human post pre-empts a queued persona turn and resets the budget', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    await t.post(human('first'));
    expect(t.timers).toHaveLength(1);
    t.floorDoc.autonomousTurns = 4;
    await t.post(human('wait, me first'));
    expect(t.timers[0].cleared).toBe(true);
    expect(t.floorDoc.autonomousTurns).toBe(0);
    expect(await t.timers[0].fn()).toBeNull();
    expect(t.saved).toHaveLength(0);
  });

  test('a human post discards a reply that was already generating', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    await t.post(human('first'));
    let release;
    t.generator.reply.mockImplementationOnce(
      ({ signal }) =>
        new Promise((resolve) => {
          release = resolve;
          signal.addEventListener('abort', () => resolve('too late'));
        }),
    );
    const turn = t.fire();
    await new Promise((r) => setImmediate(r));
    await t.post(human('interrupting'));
    release?.('too late');
    expect(await turn).toBeNull();
    expect(t.saved.find((m) => m.text === 'too late')).toBeUndefined();
  });

  test('pause stops the floor and drops a queued turn', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    await t.post(human('hello'));
    await t.floor.updateSettings(CONVO, { paused: true });
    expect(t.timers[0].cleared).toBe(true);
    expect(await t.post(human('still there?'))).toBeNull();
    expect(t.generator.decide).toHaveBeenCalledTimes(2);
    expect(await t.floor.getSettings(CONVO)).toMatchObject({ paused: true });
  });

  test('an @mention forces that persona without a decision call', async () => {
    const t = setup({ settings: { threshold: 1 } });
    const chosen = await t.post(human('@trinity what do you see?'));
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(chosen).toMatchObject({ forced: true, persona: { personaId: 'trinity' } });
    expect((await t.fire()).sender).toBe('Trinity');
  });

  test('a model reply landing after a mention neither doubles nor drops the forced turn', async () => {
    const t = setup({ settings: { threshold: 1 } });
    await t.post(human('@neo explain'));
    const modelReply = {
      messageId: 'ai-1',
      conversationId: CONVO,
      isCreatedByUser: false,
      sender: 'GPT',
      text: 'model answer',
    };
    expect(await t.post(modelReply)).toBeNull();
    expect(t.timers).toHaveLength(1);
    expect((await t.fire()).sender).toBe('Neo');
  });

  test('cooldown keeps a persona that just spoke out of the next decision', async () => {
    const t = setup({
      settings: { cooldownMs: 60000 },
      decisions: { neo: { speak: true, urgency: 0.9 }, trinity: { speak: true, urgency: 0.7 } },
    });
    await t.post(human('go'));
    const first = await t.fire();
    expect(first.sender).toBe('Neo');
    t.generator.decide.mockClear();
    await t.floor.onMessage(first);
    expect(t.generator.decide.mock.calls.map(([a]) => a.persona.personaId)).toEqual(['trinity']);
  });

  test('a reply uses its instructions, bounded home history, recall and memory tools', async () => {
    const homeMessages = Array.from({ length: 30 }, (_, i) => ({
      messageId: `home-${i}`,
      conversationId: HOME_NEO,
      isCreatedByUser: i % 2 === 0,
      sender: i % 2 === 0 ? 'User' : 'Neo',
      text: `home line ${i}`,
    }));
    homeMessages[5].summary = 'Neo learned kung fu.';
    const t = setup({ homeMessages, personas: [neo] });
    await t.post(human('@Neo how are you?'));
    const reply = await t.fire();

    const call = t.generator.reply.mock.calls[0][0];
    expect(call.persona.personaId).toBe('neo');
    expect(call.prompt.instructions).toContain('You are Neo. You doubt everything.');
    expect(call.prompt.instructions).toContain('Neo learned kung fu.');
    expect(call.prompt.instructions).toContain('home line 29');
    expect(call.prompt.instructions).not.toContain('home line 9\n');
    expect(call.prompt.instructions).toContain('likes red pills');
    expect(call.tools).toEqual([{ name: 'memory_remember' }]);
    expect(call.prompt.messages[0]).toEqual({
      role: 'user',
      content: 'Morpheus: @Neo how are you?',
    });
    expect(t.memory.toolsFor).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: CONVO, messageId: reply.messageId }),
    );

    expect(reply).toMatchObject({
      conversationId: CONVO,
      sender: 'Neo',
      iconURL: '/images/neo.png',
      isCreatedByUser: false,
      metadata: { personaId: 'neo' },
    });
    expect(t.deps.saveMessage).toHaveBeenCalledTimes(1);
    expect(t.deps.saveMessage.mock.calls[0][0]).toEqual({ userId: 'owner-1' });
    expect(t.deps.saveMessage.mock.calls.some(([, m]) => m.conversationId === HOME_NEO)).toBe(
      false,
    );
    expect(t.deps.publish).toHaveBeenCalledWith(
      CONVO,
      expect.objectContaining({ type: 'persona_typing' }),
    );
  });

  test('waits for a running generation before deciding', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    let busy = 2;
    t.deps.isBusy.mockImplementation(async () => busy-- > 0);
    t.deps.setTimeout.mockImplementation((fn, ms) => {
      if (ms === 500) {
        fn();
        return 0;
      }
      t.timers.push({ fn, ms });
      return t.timers.length;
    });
    const chosen = await t.post(human('hi'));
    expect(t.deps.isBusy).toHaveBeenCalledTimes(3);
    expect(chosen.persona.personaId).toBe('neo');
  });
});

describe('reply prompt', () => {
  test('own earlier messages are assistant turns, others are named user turns', () => {
    const { messages } = buildReplyPrompt({
      persona: neo,
      groupMessages: [
        human('hi'),
        {
          messageId: 'p',
          isCreatedByUser: false,
          sender: 'Neo',
          text: 'yo',
          metadata: { personaId: 'neo' },
        },
        {
          messageId: 'q',
          isCreatedByUser: false,
          sender: 'Trinity',
          text: 'hey',
          metadata: { personaId: 'trinity' },
        },
      ],
    });
    expect(messages).toEqual([
      { role: 'user', content: 'Morpheus: hi' },
      { role: 'assistant', content: 'yo' },
      { role: 'user', content: 'Trinity: hey' },
      { role: 'user', content: '[Neo, it is your turn to speak.]' },
    ]);
  });
});
