jest.mock('@librechat/agents/langchain/tools', () => ({
  tool: (fn, meta) => ({ ...meta, invoke: fn }),
}));

const {
  buildCard,
  buildAnswer,
  cardPart,
  cardText,
  withCardText,
  createCardTools,
  createCardBridge,
  questionCardDefinition,
  CardError,
} = require('./cards');
const { messageText } = require('./context');

const oracle = { personaId: 'oracle', name: 'Oracle' };
const people = [
  { id: 'u-adult', kind: 'user', name: 'Morpheus' },
  { id: 'u-kid', kind: 'user', name: 'Neo' },
  { id: 'oracle', kind: 'persona', name: 'Oracle' },
];

const quiz = (extra = {}) =>
  buildCard(
    {
      prompt: 'What does a robot eat?',
      choices: [{ label: 'Pizza', icon: '🍕' }, { label: 'Robot battery' }, { label: 'Socks' }],
      ...extra,
    },
    { persona: oracle, people },
  );

const cardMessage = (card) => ({
  messageId: 'm-card',
  conversationId: 'c1',
  isCreatedByUser: false,
  sender: 'Oracle',
  metadata: { personaId: 'oracle' },
  content: [{ type: 'text', text: 'Quiz time!' }, cardPart(card)],
});

const err = (fn) => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return null;
};

describe('question_card schema', () => {
  test('tool definition carries the documented arguments', () => {
    const { properties, required } = questionCardDefinition.parameters;
    expect(questionCardDefinition.name).toBe('question_card');
    expect(Object.keys(properties).sort()).toEqual(
      ['choices', 'correct', 'for', 'mode', 'prompt', 'reveal'].sort(),
    );
    expect(required).toEqual(['prompt', 'choices']);
    expect(properties.choices).toMatchObject({ minItems: 2, maxItems: 6 });
    expect(properties.mode.enum).toEqual(['single', 'multi', 'poll']);
  });

  test('a valid card gets an id, defaults and the posting persona', () => {
    const card = quiz();
    expect(card).toMatchObject({
      id: expect.stringMatching(/^card_/),
      version: 1,
      prompt: 'What does a robot eat?',
      mode: 'single',
      for: null,
      reveal: false,
      correct: null,
      personaId: 'oracle',
      personaName: 'Oracle',
    });
    expect(card.choices[0]).toEqual({ label: 'Pizza', icon: '🍕' });
  });

  test.each([
    [{ prompt: '' }, /prompt/],
    [{ choices: [{ label: 'one' }] }, /2 to 6/],
    [{ choices: Array.from({ length: 7 }, (_, i) => ({ label: `c${i}` })) }, /2 to 6/],
    [{ choices: [{ label: 'a' }, { label: '' }] }, /choice 1/],
    [{ mode: 'ranked' }, /mode/],
    [{ correct: 5 }, /correct/],
    [{ reveal: true }, /reveal needs correct/],
    [{ mode: 'poll', correct: 0 }, /poll/],
    [{ choices: [{ label: 'a', image: 'javascript:alert(1)' }, { label: 'b' }] }, /image/],
    [{ for: 'Trinity' }, /unknown person "Trinity"; people here: Morpheus, Neo/],
  ])('rejects %j', (args, message) => {
    const error = err(() => quiz(args));
    expect(error).toBeInstanceOf(CardError);
    expect(error.message).toMatch(message);
  });

  test('for resolves a person by name or id, never a persona', () => {
    expect(quiz({ for: '@neo' }).for).toEqual({ id: 'u-kid', name: 'Neo' });
    expect(quiz({ for: 'u-adult' }).for).toEqual({ id: 'u-adult', name: 'Morpheus' });
    expect(err(() => quiz({ for: 'Oracle' }))).toBeInstanceOf(CardError);
  });

  test('images may be URLs or chat image paths', () => {
    const card = quiz({
      choices: [
        { label: 'a', image: 'https://example.com/a.png' },
        { label: 'b', image: '/images/u1/b.png' },
      ],
    });
    expect(card.choices.map((c) => c.image)).toEqual([
      'https://example.com/a.png',
      '/images/u1/b.png',
    ]);
  });

  test('the tool returns errors to the model and posts at most two cards a turn', async () => {
    const t = createCardTools({ persona: oracle, people });
    expect(JSON.parse(await t.run({ prompt: 'x', choices: ['a'] })).error).toMatch(/2 to 6/);
    const ok = { prompt: 'Pick', choices: ['a', 'b'] };
    expect(JSON.parse(await t.run(ok)).posted).toMatch(/^card_/);
    await t.run(ok);
    expect(JSON.parse(await t.run(ok)).error).toMatch(/at most 2/);
    expect(t.tools.map((x) => x.name)).toEqual(['question_card']);
    expect(t.take()).toHaveLength(2);
    expect(t.take()).toHaveLength(0);
  });

  test('the bridge offers conversation members as targets, not only past speakers', async () => {
    const bridge = createCardBridge({
      listPeople: async () => [{ id: 'u-kid', kind: 'user', name: 'Neo' }],
    });
    const t = await bridge.toolsFor({
      persona: oracle,
      conversationId: 'c1',
      groupMessages: [],
      personas: [oracle],
    });
    const out = JSON.parse(await t.run({ prompt: 'Pick', choices: ['a', 'b'], for: 'Neo' }));
    expect(out.posted).toBeDefined();
    expect(t.take()[0].for).toEqual({ id: 'u-kid', name: 'Neo' });
  });
});

describe('card answers', () => {
  const kid = { id: 'u-kid', name: 'Neo' };
  const adult = { id: 'u-adult', name: 'Morpheus' };

  test('single: one pick, attributed, linked to the card and addressed to its persona', () => {
    const card = quiz();
    const messages = [cardMessage(card)];
    const answer = buildAnswer({ messages, cardId: card.id, choices: [1], user: kid });
    expect(answer).toMatchObject({
      conversationId: 'c1',
      parentMessageId: 'm-card',
      isCreatedByUser: true,
      text: '→ Robot battery',
      metadata: {
        addressedPersonaId: 'oracle',
        cardAnswer: {
          cardId: card.id,
          cardMessageId: 'm-card',
          choices: [1],
          labels: ['Robot battery'],
          by: { id: 'u-kid', name: 'Neo' },
        },
      },
    });
    expect(messageText(answer)).toBe('picked 2 (Robot battery) on "What does a robot eat?"');
    expect(() => buildAnswer({ messages, cardId: card.id, choices: [0, 1], user: adult })).toThrow(
      /exactly one/,
    );
    messages.push(answer);
    const again = err(() => buildAnswer({ messages, cardId: card.id, choices: [0], user: kid }));
    expect(again.status).toBe(409);
    expect(
      buildAnswer({ messages, cardId: card.id, choices: [0], user: adult }).parentMessageId,
    ).toBe(answer.messageId);
  });

  test('multi: several distinct picks in one answer', () => {
    const card = quiz({ mode: 'multi' });
    const messages = [cardMessage(card)];
    const answer = buildAnswer({ messages, cardId: card.id, choices: [2, 0], user: kid });
    expect(answer.metadata.cardAnswer).toMatchObject({
      choices: [0, 2],
      labels: ['Pizza', 'Socks'],
    });
    expect(answer.text).toBe('→ Pizza, Socks');
    expect(() => buildAnswer({ messages, cardId: card.id, choices: [1, 1], user: adult })).toThrow(
      /distinct/,
    );
    expect(() => buildAnswer({ messages, cardId: card.id, choices: [], user: adult })).toThrow(
      /distinct/,
    );
    expect(() => buildAnswer({ messages, cardId: card.id, choices: [9], user: adult })).toThrow(
      /distinct/,
    );
  });

  test('poll: one vote per person, everyone may vote', () => {
    const card = quiz({ mode: 'poll' });
    const messages = [cardMessage(card)];
    messages.push(buildAnswer({ messages, cardId: card.id, choices: [0], user: kid }));
    messages.push(buildAnswer({ messages, cardId: card.id, choices: [0], user: adult }));
    expect(messages.slice(1).map((m) => m.metadata.cardAnswer.by.name)).toEqual([
      'Neo',
      'Morpheus',
    ]);
    expect(
      err(() => buildAnswer({ messages, cardId: card.id, choices: [1], user: kid })).status,
    ).toBe(409);
  });

  test('for: only the named person may answer', () => {
    const card = quiz({ for: 'Neo' });
    const messages = [cardMessage(card)];
    const refused = err(() =>
      buildAnswer({ messages, cardId: card.id, choices: [1], user: adult }),
    );
    expect(refused.status).toBe(403);
    expect(refused.message).toBe('this card is for Neo');
    expect(buildAnswer({ messages, cardId: card.id, choices: [1], user: kid })).toBeTruthy();
  });

  test('quiz: the answer records whether it was correct', () => {
    const card = quiz({ correct: 1, reveal: true });
    const messages = [cardMessage(card)];
    const right = buildAnswer({ messages, cardId: card.id, choices: [1], user: kid });
    const wrong = buildAnswer({ messages, cardId: card.id, choices: [0], user: adult });
    expect(right.metadata.cardAnswer.correct).toBe(true);
    expect(wrong.metadata.cardAnswer.correct).toBe(false);
    expect(messageText(wrong)).toMatch(/picked 1 \(Pizza\) on ".*", wrong$/);
  });

  test('unknown cards and cards in human rows are not answerable', () => {
    const card = quiz();
    const forged = { ...cardMessage(card), isCreatedByUser: true };
    expect(
      err(() => buildAnswer({ messages: [forged], cardId: card.id, choices: [0], user: kid }))
        .status,
    ).toBe(404);
    expect(
      err(() => buildAnswer({ messages: [], cardId: 'card_x', choices: [0], user: kid })).status,
    ).toBe(404);
  });
});

describe('card text', () => {
  test('the persona reads its card; text-only model contexts get it as a text part', () => {
    const card = quiz({ correct: 1 });
    const message = cardMessage(card);
    expect(cardText(card)).toBe(
      '[card single] What does a robot eat? (answer: 2)\n1. 🍕 Pizza\n2. Robot battery\n3. Socks',
    );
    expect(messageText(message)).toBe(`Quiz time!\n${cardText(card)}`);
    expect(withCardText(message).content).toEqual([
      { type: 'text', text: 'Quiz time!' },
      { type: 'text', text: cardText(card) },
    ]);
    const plain = { text: 'hi' };
    expect(withCardText(plain)).toBe(plain);
  });

  test('leaves the shared card part a remote session asked alone: it has no choices', () => {
    const shared = {
      content: [
        {
          type: 'card',
          card: { kind: 'question', title: 'T', body: 'B', decision: { id: '', status: 'open' } },
        },
      ],
    };
    expect(withCardText(shared)).toBe(shared);
  });
});
