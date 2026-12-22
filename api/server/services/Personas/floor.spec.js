const { createFloor } = require('./floor');
const { buildReplyPrompt } = require('./context');
const { buildAnswer, buildCard, createCardTools } = require('./cards');

jest.mock('@librechat/agents/langchain/tools', () => ({
  tool: (fn, meta) => ({ ...meta, invoke: fn }),
}));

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
  cards,
  repliesMode = 'always',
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
    personaByHome: jest.fn(async () => null),
  };
  const generator = {
    decide: jest.fn(async ({ persona }) =>
      JSON.stringify(decisions[persona.personaId] ?? { speak: false, urgency: 0 }),
    ),
    reply: jest.fn(async ({ persona }) => `${persona.name} speaks`),
    complete: jest.fn(async () => '{"ops":[]}'),
  };
  const memory = {
    recallFor: jest.fn(async () => '- Morpheus: likes red pills [f1]'),
    toolsFor: jest.fn(async () => [{ name: 'memory_remember' }]),
    observe: jest.fn(async () => null),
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
    publish: jest.fn((_id, event) => deps.listeners.forEach((l) => l(event))),
    listeners: [],
    subscribe: jest.fn((_id, listener) => {
      deps.listeners.push(listener);
      return () => {
        deps.listeners = deps.listeners.filter((l) => l !== listener);
      };
    }),
    acquireFloor: jest.fn(async () => 'token-1'),
    releaseFloor: jest.fn(),
    repliesMode: jest.fn(async () => repliesMode),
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
  const floor = createFloor({ service, generator, memory, cards, deps, random: () => 0.5 });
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
    expect(chosen).toMatchObject({ forced: true, delay: 0, persona: { personaId: 'trinity' } });
    expect((await chosen.turn).sender).toBe('Trinity');
  });

  test('a model reply landing after a mention neither doubles nor drops the forced turn', async () => {
    const t = setup({ settings: { threshold: 1 } });
    const chosen = await t.post(human('@neo explain'));
    const modelReply = {
      messageId: 'ai-1',
      conversationId: CONVO,
      isCreatedByUser: false,
      sender: 'GPT',
      text: 'model answer',
    };
    expect(await t.post(modelReply)).toBeNull();
    expect(t.timers).toHaveLength(0);
    expect((await chosen.turn).sender).toBe('Neo');
    expect(t.saved).toHaveLength(1);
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
    const chosen = await t.post(human('@Neo how are you?'));
    const reply = await chosen.turn;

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
    expect(t.deps.acquireFloor).toHaveBeenCalledWith(
      CONVO,
      { kind: 'persona', id: 'neo', name: 'Neo' },
      expect.any(Function),
    );
    expect(t.deps.publish).toHaveBeenCalledWith(CONVO, { type: 'message', message: reply });
    expect(t.deps.releaseFloor).toHaveBeenCalledWith(CONVO, 'token-1');
  });

  test('the home chat stays out of a reply that someone outside its audience can read', async () => {
    const homeMessages = [
      {
        messageId: 'home-1',
        conversationId: HOME_NEO,
        isCreatedByUser: true,
        sender: 'User',
        text: 'home secret line',
      },
    ];
    const t = setup({ homeMessages, personas: [neo] });
    t.memory.hearsHome = jest.fn(async () => false);
    const chosen = await t.post(human('@Neo how are you?'));
    await chosen.turn;

    expect(t.memory.hearsHome).toHaveBeenCalledWith({ persona: neo, conversationId: CONVO });
    const { instructions } = t.generator.reply.mock.calls[0][0].prompt;
    expect(instructions).not.toContain('home_memory');
    expect(instructions).not.toContain('home secret line');
    expect(instructions).toContain('likes red pills');
  });

  test('the prompt names the owner by their display name, not the stored User sender', async () => {
    const t = setup({ personas: [neo] });
    t.deps.getUserById.mockResolvedValue({ _id: 'owner-1', role: 'USER', name: 'Morpheus' });
    const chosen = await t.post(human('@Neo what is real?', { authorName: undefined }));
    await chosen.turn;

    const call = t.generator.reply.mock.calls[0][0];
    expect(call.prompt.messages[0]).toEqual({
      role: 'user',
      content: 'Morpheus: @Neo what is real?',
    });
    expect(call.prompt.instructions).toContain('with Morpheus');
  });

  test('a human typing drops the queued turn', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    await t.post(human('hello'));
    expect(t.deps.listeners).toHaveLength(1);
    t.deps.listeners[0]({ type: 'typing', actor: { kind: 'user', id: 'u2', name: 'Tank' } });
    expect(t.timers[0].cleared).toBe(true);
    expect(t.deps.listeners).toHaveLength(0);
    expect(await t.timers[0].fn()).toBeNull();
    expect(t.saved).toHaveLength(0);
  });

  test('a taken floor retries later; a human pre-empting the live floor stops the reply', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    await t.post(human('hello'));
    t.deps.acquireFloor.mockResolvedValueOnce(null);
    expect(await t.fire()).toBeNull();
    expect(t.timers).toHaveLength(2);
    expect(t.timers[1].ms).toBe(2000);

    let onPreempt;
    t.deps.acquireFloor.mockImplementationOnce(async (_c, _h, cb) => {
      onPreempt = cb;
      return 'token-2';
    });
    t.generator.reply.mockImplementationOnce(async () => {
      onPreempt();
      return 'interrupted';
    });
    expect(await t.fire()).toBeNull();
    expect(t.saved).toHaveLength(0);
    expect(t.deps.releaseFloor).toHaveBeenCalledWith(CONVO, 'token-2');
  });

  test('every persona present observes each message for its memory', async () => {
    const t = setup();
    const message = human('I moved to Zion last week');
    await t.post(message);
    await new Promise((r) => setImmediate(r));
    expect(t.memory.observe).toHaveBeenCalledTimes(2);
    const call = t.memory.observe.mock.calls[0][0];
    expect(call).toMatchObject({ conversationId: CONVO, message, personas: [neo, trinity] });
    await call.complete('extract this');
    expect(t.generator.complete).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'extract this',
        user: expect.objectContaining({ id: 'owner-1' }),
      }),
    );
  });

  test('a home chat message feeds its persona memory without a floor round', async () => {
    const t = setup({ personas: [] });
    t.service.personaByHome.mockResolvedValue(neo);
    const message = human('remember my name is Thomas', { conversationId: HOME_NEO });
    expect(await t.floor.onMessage(message)).toBeUndefined();
    await new Promise((r) => setImmediate(r));
    expect(t.memory.observe).toHaveBeenCalledWith(
      expect.objectContaining({ persona: neo, conversationId: HOME_NEO, message }),
    );
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(t.timers).toHaveLength(0);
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

describe('direct address', () => {
  test.each([
    ['@trinity what do you see?', 'trinity', 'mention'],
    ['Trinity, what do you see?', 'trinity', 'name'],
    ['Тринити, что ты видишь?', 'trinity', 'name'],
    ['Нео, ты где?', 'neo', 'name'],
    ['Hallo Neo, wie geht es dir?', 'neo', 'name'],
  ])('%s takes the floor at once: no decision call, no delay', async (text, id, reason) => {
    const t = setup({ settings: { threshold: 1 } });
    const chosen = await t.post(human(text));
    expect(chosen).toMatchObject({ addressed: true, reason, delay: 0, persona: { personaId: id } });
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(t.timers).toHaveLength(0);
    const reply = await chosen.turn;
    expect(reply.metadata.personaId).toBe(id);
    expect(t.generator.reply.mock.calls[0][0]).toMatchObject({ addressed: true });
  });

  test('a message naming its persona in metadata.addressedPersonaId takes the floor at once', async () => {
    const t = setup({ settings: { threshold: 1 } });
    const chosen = await t.post(
      human('the blue one', { metadata: { addressedPersonaId: 'trinity' } }),
    );
    expect(chosen).toMatchObject({ addressed: true, reason: 'reply', delay: 0 });
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect((await chosen.turn).sender).toBe('Trinity');
  });

  test('a question is addressed to the only persona present', async () => {
    const t = setup({ personas: [neo] });
    const chosen = await t.post(human('what is the matrix?'));
    expect(chosen).toMatchObject({ addressed: true, reason: 'only', delay: 0 });
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect((await chosen.turn).sender).toBe('Neo');
  });

  test('an unaddressed message still decides and waits a random delay', async () => {
    const t = setup({ decisions: { neo: { speak: true, urgency: 0.9 } } });
    const chosen = await t.post(human('nice weather today'));
    expect(chosen.addressed).toBeUndefined();
    expect(t.generator.decide).toHaveBeenCalledTimes(2);
    expect(t.timers).toHaveLength(1);
    expect(t.timers[0].ms).toBeGreaterThanOrEqual(1500);
    expect(t.timers[0].ms).toBeLessThanOrEqual(6000);
    expect(t.generator.reply).not.toHaveBeenCalled();
  });

  test('a paused floor does not answer even when addressed', async () => {
    const t = setup({ settings: { paused: true } });
    expect(await t.post(human('Neo, hello?'))).toBeNull();
    expect(t.generator.reply).not.toHaveBeenCalled();
  });

  test('the reply prompt carries the language of the message', async () => {
    const t = setup();
    const chosen = await t.post(human('Нео, сколько лап у паука?'));
    await chosen.turn;
    const { prompt } = t.generator.reply.mock.calls[0][0];
    expect(prompt.instructions).toContain('The last message is in Russian. Answer in Russian.');
    expect(prompt.messages.at(-1)).toEqual({
      role: 'user',
      content: '[Neo, it is your turn to speak. Answer in Russian.]',
    });
  });
});

describe('streaming', () => {
  const tokens =
    (parts, text = parts.join('')) =>
    async ({ onToken }) => {
      for (const part of parts) {
        onToken(part);
      }
      return text;
    };

  const participant = (t) => {
    const events = [];
    t.deps.subscribe(CONVO, (event) => events.push(event));
    return events;
  };

  test('deltas reach every participant in order, then the end, then the saved message once', async () => {
    const t = setup();
    const alice = participant(t);
    const bob = participant(t);
    t.generator.reply.mockImplementationOnce(tokens(['Hel', 'lo, ', 'Morpheus']));
    const chosen = await t.post(human('@neo hi'));
    const reply = await chosen.turn;

    for (const events of [alice, bob]) {
      const persona = events.filter((e) => e.type !== 'typing');
      expect(persona.map((e) => [e.type, e.index, e.delta ?? e.status])).toEqual([
        ['persona_delta', 0, 'Hel'],
        ['persona_delta', 3, 'lo, '],
        ['persona_delta', 7, 'Morpheus'],
        ['persona_stream_end', undefined, 'done'],
        ['message', undefined, undefined],
      ]);
      expect(persona[0]).toMatchObject({
        personaId: 'neo',
        messageId: reply.messageId,
        message: { messageId: reply.messageId, sender: 'Neo', iconURL: '/images/neo.png' },
      });
      expect(persona[4].message.text).toBe('Hello, Morpheus');
    }
    expect(t.deps.saveMessage).toHaveBeenCalledTimes(1);
    expect(t.saved[0].text).toBe('Hello, Morpheus');
  });

  test('a human post mid-stream stops it and keeps what was already said', async () => {
    const t = setup();
    const events = participant(t);
    let spoke;
    const speaking = new Promise((r) => (spoke = r));
    t.generator.reply.mockImplementationOnce(
      ({ onToken, signal }) =>
        new Promise((resolve) => {
          onToken('Once upon ');
          onToken('a time');
          signal.addEventListener('abort', () => resolve('Once upon a time there was'));
          spoke();
        }),
    );
    const chosen = await t.post(human('@neo tell a story'));
    await speaking;
    await t.post(human('wait, stop'));
    expect(await chosen.turn).toMatchObject({
      text: 'Once upon a time',
      metadata: { personaId: 'neo', interrupted: true },
    });
    expect(t.deps.saveMessage).toHaveBeenCalledTimes(1);
    expect(events.find((e) => e.type === 'persona_stream_end')).toMatchObject({
      status: 'interrupted',
    });

    t.generator.decide.mockClear();
    await t.floor.onMessage(t.saved[0]);
    expect(t.generator.decide).not.toHaveBeenCalled();
  });

  test('a human typing does not cut a persona that is already speaking', async () => {
    const t = setup();
    let finish;
    t.generator.reply.mockImplementationOnce(
      ({ onToken }) =>
        new Promise((resolve) => {
          onToken('Hi');
          finish = () => resolve('Hi there');
        }),
    );
    const chosen = await t.post(human('@neo hi'));
    await new Promise((r) => setImmediate(r));
    t.floor.onHumanTyping(CONVO);
    finish();
    expect((await chosen.turn).text).toBe('Hi there');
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

describe('question cards on the floor', () => {
  const kid = { id: 'kid-1', name: 'Neo jr' };
  const cardsBridge = () => ({
    toolsFor: jest.fn(async ({ persona }) =>
      createCardTools({ persona, people: [{ id: 'kid-1', kind: 'user', name: 'Neo jr' }] }),
    ),
  });

  test('a card the persona posts is saved as a card part after its text', async () => {
    const cards = cardsBridge();
    const t = setup({ personas: [neo], cards });
    t.generator.reply.mockImplementation(async ({ tools }) => {
      const card = tools.find((x) => x.name === 'question_card');
      await card.invoke({
        prompt: 'Red or blue?',
        choices: ['Red pill', 'Blue pill'],
        for: 'Neo jr',
      });
      return 'Choose.';
    });
    const chosen = await t.post(human('@Neo quiz me'));
    const reply = await chosen.turn;
    const names = t.generator.reply.mock.calls[0][0].tools.map((x) => x.name);
    expect(names).toEqual(['memory_remember', 'question_card']);
    expect(reply.content).toEqual([
      { type: 'text', text: 'Choose.' },
      {
        type: 'card',
        card: expect.objectContaining({
          prompt: 'Red or blue?',
          choices: [{ label: 'Red pill' }, { label: 'Blue pill' }],
          mode: 'single',
          for: { id: 'kid-1', name: 'Neo jr' },
          personaId: 'neo',
        }),
      },
    ]);
    expect(reply.text).toBe(
      'Choose.\n\n[card single for Neo jr] Red or blue?\n1. Red pill\n2. Blue pill',
    );
    expect(t.deps.publish).toHaveBeenCalledWith(CONVO, { type: 'message', message: reply });
  });

  test('a reply that is only a card is still saved', async () => {
    const t = setup({ personas: [neo], cards: cardsBridge() });
    t.generator.reply.mockImplementation(async ({ tools }) => {
      await tools[1].invoke({ prompt: 'Vote', choices: ['a', 'b'], mode: 'poll' });
      return '';
    });
    const chosen = await t.post(human('@Neo poll'));
    const reply = await chosen.turn;
    expect(reply.content.map((p) => p.type)).toEqual(['card']);
  });

  test('a card answer goes to the persona that posted the card, without a decision call', async () => {
    const t = setup({ settings: { threshold: 1 } });
    const card = buildCard(
      { prompt: 'Which pill?', choices: ['Red', 'Blue'] },
      { persona: trinity, people: [] },
    );
    const cardMessage = {
      messageId: 'm-card',
      conversationId: CONVO,
      isCreatedByUser: false,
      sender: 'Trinity',
      metadata: { personaId: 'trinity' },
      content: [{ type: 'card', card }],
    };
    t.group.push(cardMessage);
    const answer = {
      ...buildAnswer({ messages: t.group, cardId: card.id, choices: [1], user: kid }),
      user: 'kid-1',
      authorName: 'Neo jr',
    };
    const chosen = await t.post(answer);
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(chosen).toMatchObject({ forced: true, persona: { personaId: 'trinity' } });
    const reply = await chosen.turn;
    expect(reply.sender).toBe('Trinity');
    const { messages } = t.generator.reply.mock.calls[0][0].prompt;
    expect(messages).toContainEqual({
      role: 'assistant',
      content: expect.stringContaining('Which pill?'),
    });
    expect(messages).toContainEqual({
      role: 'user',
      content: 'Neo jr: picked 2 (Blue) on "Which pill?"',
    });
  });

  test('without addressing, a card answer would only reach the decision call', async () => {
    const t = setup({ settings: { threshold: 1 } });
    await t.post(human('→ Blue', { metadata: { cardAnswer: { choices: [1], labels: ['Blue'] } } }));
    expect(t.generator.decide).toHaveBeenCalled();
  });

  test('a message meant for people is remembered but starts no round', async () => {
    const t = setup();
    await t.post(human('@Alex куку', { metadata: { humanOnly: true } }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(t.memory.observe).toHaveBeenCalled();
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(t.generator.reply).not.toHaveBeenCalled();
    expect(t.timers).toHaveLength(0);
  });
});

describe('persona floor in mentions mode', () => {
  test('a plain message starts no round and makes no decision call, but is remembered', async () => {
    const t = setup({
      repliesMode: 'mentions',
      decisions: { neo: { speak: true, urgency: 0.9 }, trinity: { speak: true, urgency: 0.9 } },
    });
    expect(await t.post(human('nice weather'))).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(t.memory.observe).toHaveBeenCalled();
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(t.timers).toHaveLength(0);
  });

  test('a question to the only persona does not address it in mentions mode', async () => {
    const t = setup({ repliesMode: 'mentions', personas: [neo] });
    expect(await t.post(human('what is a black hole?'))).toBeNull();
    expect(t.generator.reply).not.toHaveBeenCalled();
  });

  test('an @mention or a name answers, and a card answer answers', async () => {
    const t = setup({ repliesMode: 'mentions' });
    const mentioned = await t.post(human('@Neo what is new?'));
    expect(mentioned).toMatchObject({ addressed: true, persona: { personaId: 'neo' } });
    expect(t.generator.decide).not.toHaveBeenCalled();
    const named = await t.post(human('Trinity, hello'));
    expect(named).toMatchObject({ addressed: true, persona: { personaId: 'trinity' } });
    const cardAnswered = await t.post(human('→ Blue', { metadata: { addressedPersonaId: 'neo' } }));
    expect(cardAnswered).toMatchObject({ addressed: true, reason: 'reply' });
    expect(t.generator.decide).not.toHaveBeenCalled();
  });

  test('a settings line in the chat is ignored', async () => {
    const t = setup({ repliesMode: 'always' });
    await t.post(
      human('Alex switched the model to Model B', {
        metadata: { collabSystem: { text: 'Alex switched the model to Model B' } },
      }),
    );
    expect(t.generator.decide).not.toHaveBeenCalled();
    expect(t.memory.observe).not.toHaveBeenCalled();
  });
});
