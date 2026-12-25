const { v4: uuidv4 } = require('uuid');
const { logger } = require('@librechat/data-schemas');

const CARD_PART = 'card';
const MODES = ['single', 'multi', 'poll'];
const LIMITS = Object.freeze({
  prompt: 300,
  label: 80,
  icon: 8,
  url: 2048,
  minChoices: 2,
  maxChoices: 6,
  perTurn: 2,
});

const questionCardDefinition = {
  name: 'question_card',
  description:
    'Show a question card: big buttons people answer with one tap. Use it for quizzes, ' +
    'polls, games and choices, especially with children. Each answer comes back as a ' +
    'message from the person, like "Name picked 2 (label)". Do not repeat the choices in ' +
    'your text. mode single: one pick each; multi: several picks, then submit; poll: one ' +
    'vote each and everyone sees the votes. for: who should answer (name or id), default ' +
    'everyone. For a quiz set correct (0-based) and reveal true to show the answer after ' +
    'they pick.',
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', minLength: 1, maxLength: LIMITS.prompt },
      choices: {
        type: 'array',
        minItems: LIMITS.minChoices,
        maxItems: LIMITS.maxChoices,
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', minLength: 1, maxLength: LIMITS.label },
            image: {
              type: 'string',
              maxLength: LIMITS.url,
              description: 'Image URL or a path of an image already in the chat.',
            },
            icon: { type: 'string', maxLength: LIMITS.icon, description: 'One emoji.' },
          },
          required: ['label'],
        },
      },
      mode: { type: 'string', enum: MODES },
      for: { type: 'string', maxLength: 128, description: 'Name or id of who answers.' },
      reveal: { type: 'boolean' },
      correct: { type: 'integer', minimum: 0, maximum: LIMITS.maxChoices - 1 },
    },
    required: ['prompt', 'choices'],
  },
};

class CardError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');

function cleanImage(value) {
  const image = str(value);
  if (!image) {
    return undefined;
  }
  if (image.length > LIMITS.url || !/^(https?:\/\/|\/images\/|\/api\/files\/)/i.test(image)) {
    throw new CardError(400, `image must be an http(s) URL or a chat image path: ${image}`);
  }
  return image;
}

/** Resolves `for` against the people present by id, then case-insensitive name. */
function resolveTarget(ref, people = []) {
  const wanted = str(ref).replace(/^@/, '');
  if (!wanted) {
    return null;
  }
  const humans = people.filter((p) => p.kind !== 'persona');
  const lower = wanted.toLowerCase();
  const hit =
    humans.find((p) => String(p.id) === wanted) ??
    humans.find((p) => (p.name ?? '').toLowerCase() === lower);
  if (!hit) {
    const known = humans.map((p) => p.name).filter(Boolean);
    throw new CardError(
      400,
      `unknown person "${wanted}"` + (known.length ? `; people here: ${known.join(', ')}` : ''),
    );
  }
  return { id: String(hit.id), name: hit.name ?? String(hit.id) };
}

/** Validates the tool arguments into a stored card; throws CardError with a model-readable reason. */
function buildCard(args, { persona, people = [], now = () => new Date() } = {}) {
  const input = args && typeof args === 'object' ? args : {};
  const prompt = str(input.prompt);
  if (!prompt || prompt.length > LIMITS.prompt) {
    throw new CardError(400, `prompt is required, at most ${LIMITS.prompt} characters`);
  }
  const rawChoices = Array.isArray(input.choices) ? input.choices : [];
  if (rawChoices.length < LIMITS.minChoices || rawChoices.length > LIMITS.maxChoices) {
    throw new CardError(
      400,
      `choices must have ${LIMITS.minChoices} to ${LIMITS.maxChoices} items`,
    );
  }
  const choices = rawChoices.map((c, i) => {
    const choice = typeof c === 'string' ? { label: c } : (c ?? {});
    const label = str(choice.label);
    if (!label || label.length > LIMITS.label) {
      throw new CardError(400, `choice ${i} needs a label of at most ${LIMITS.label} characters`);
    }
    const out = { label };
    const image = cleanImage(choice.image);
    if (image) {
      out.image = image;
    }
    const icon = str(choice.icon);
    if (icon) {
      out.icon = [...icon].slice(0, 2).join('');
    }
    return out;
  });
  const mode = input.mode == null ? 'single' : input.mode;
  if (!MODES.includes(mode)) {
    throw new CardError(400, `mode must be one of ${MODES.join(', ')}`);
  }
  let correct = null;
  if (input.correct != null) {
    correct = Number(input.correct);
    if (!Number.isInteger(correct) || correct < 0 || correct >= choices.length) {
      throw new CardError(400, `correct must be a choice index from 0 to ${choices.length - 1}`);
    }
    if (mode === 'poll') {
      throw new CardError(400, 'a poll has no correct answer');
    }
  }
  const reveal = input.reveal === true;
  if (reveal && correct == null) {
    throw new CardError(400, 'reveal needs correct');
  }
  return {
    id: `card_${uuidv4()}`,
    version: 1,
    prompt,
    choices,
    mode,
    for: input.for == null || input.for === '' ? null : resolveTarget(input.for, people),
    reveal,
    correct,
    personaId: persona?.personaId ?? null,
    personaName: persona?.name ?? null,
    createdAt: now().toISOString(),
  };
}

function cardPart(card) {
  return { type: CARD_PART, card };
}

function cardsOf(message) {
  return Array.isArray(message?.content)
    ? message.content.filter((p) => p?.type === CARD_PART && p.card?.id).map((p) => p.card)
    : [];
}

/** Plain-text view of a card for models and text-only clients. */
function cardText(card) {
  const lines = card.choices.map((c, i) => `${i + 1}. ${c.icon ? `${c.icon} ` : ''}${c.label}`);
  const head = [`[card ${card.mode}`, card.for ? ` for ${card.for.name}` : '', ']'].join('');
  const quiz = card.correct != null ? ` (answer: ${card.correct + 1})` : '';
  return `${head} ${card.prompt}${quiz}\n${lines.join('\n')}`;
}

/** What the persona reads for a card answer: "picked 2 (Robot battery)". */
function answerText(answer) {
  const picks = answer.choices.map((i, k) => `${i + 1} (${answer.labels?.[k] ?? '?'})`);
  let verdict = '';
  if (typeof answer.correct === 'boolean') {
    verdict = answer.correct ? ', correct' : ', wrong';
  }
  return `picked ${picks.join(' and ')} on "${answer.prompt ?? 'card'}"${verdict}`;
}

/** A persona's card: the shared card part has the same type, a decision and no choices. */
const isPersonaCard = (p) => p?.type === CARD_PART && Array.isArray(p.card?.choices);

/** Replaces persona card parts with text parts, for model contexts that know only text. */
function withCardText(message) {
  if (!Array.isArray(message?.content) || !message.content.some(isPersonaCard)) {
    return message;
  }
  return {
    ...message,
    content: message.content.map((p) =>
      isPersonaCard(p) ? { type: 'text', text: cardText(p.card) } : p,
    ),
  };
}

/** Only cards a persona or assistant posted count; a human row cannot carry one. */
function findCard(messages, cardId) {
  for (const message of messages) {
    if (message?.isCreatedByUser) {
      continue;
    }
    const card = cardsOf(message).find((c) => c.id === cardId);
    if (card) {
      return { card, message };
    }
  }
  return null;
}

function answersTo(messages, cardId) {
  return messages.filter((m) => m?.metadata?.cardAnswer?.cardId === cardId);
}

/**
 * Validates one person's answer against the card and the answers already given, and builds the
 * message that carries it. The floor routes it to the persona that posted the card.
 */
function buildAnswer({ messages, cardId, choices, user, now = () => new Date() }) {
  const found = findCard(messages, cardId);
  if (!found) {
    throw new CardError(404, 'card not found');
  }
  const { card, message: cardMessage } = found;
  const userId = String(user.id);
  if (card.for && card.for.id !== userId) {
    throw new CardError(403, `this card is for ${card.for.name}`);
  }
  const picks = Array.isArray(choices) ? choices.map(Number) : [];
  const unique = [...new Set(picks)];
  if (
    unique.length === 0 ||
    unique.length !== picks.length ||
    unique.some((i) => !Number.isInteger(i) || i < 0 || i >= card.choices.length)
  ) {
    throw new CardError(400, 'choices must be distinct choice indexes');
  }
  if (card.mode !== 'multi' && unique.length !== 1) {
    throw new CardError(400, 'pick exactly one choice');
  }
  if (answersTo(messages, cardId).some((m) => m.metadata.cardAnswer.by?.id === userId)) {
    throw new CardError(409, 'already answered');
  }
  unique.sort((a, b) => a - b);
  const labels = unique.map((i) => card.choices[i].label);
  let correct;
  if (card.correct != null) {
    correct = unique.length === 1 && unique[0] === card.correct;
  }
  const name = user.name || user.username || 'User';
  const parent = messages[messages.length - 1];
  return {
    messageId: uuidv4(),
    conversationId: cardMessage.conversationId,
    parentMessageId: parent?.messageId ?? cardMessage.messageId,
    isCreatedByUser: true,
    sender: 'User',
    text: `→ ${labels.join(', ')}`,
    unfinished: false,
    error: false,
    metadata: {
      cardAnswer: {
        cardId,
        cardMessageId: cardMessage.messageId,
        prompt: card.prompt,
        choices: unique,
        labels,
        by: { id: userId, name },
        ...(correct !== undefined && { correct }),
        at: now().toISOString(),
      },
      ...(card.personaId && { addressedPersonaId: card.personaId }),
    },
  };
}

/**
 * The question_card tool for one persona turn. Cards go to `posted`; the floor saves them as
 * parts of the reply message.
 */
function createCardTools({ persona, people = [] }) {
  const posted = [];
  const run = async (args) => {
    if (posted.length >= LIMITS.perTurn) {
      return JSON.stringify({ error: `at most ${LIMITS.perTurn} cards per reply` });
    }
    try {
      const card = buildCard(args, { persona, people });
      posted.push(card);
      return JSON.stringify({
        posted: card.id,
        note: 'The card shows under your reply. Answers arrive as messages; wait for them.',
      });
    } catch (error) {
      if (error instanceof CardError) {
        return JSON.stringify({ error: error.message });
      }
      logger.warn('[Personas] question_card failed', error?.message);
      return JSON.stringify({ error: 'card failed' });
    }
  };
  const { tool } = require('@librechat/agents/langchain/tools');
  const tools = [
    tool(run, {
      name: questionCardDefinition.name,
      description: questionCardDefinition.description,
      schema: questionCardDefinition.parameters,
    }),
  ];
  return { tools, run, take: () => posted.splice(0) };
}

/** Humans who are members of the conversation, by the social graph; empty when it is off. */
async function conversationPeople(conversationId) {
  let members = [];
  try {
    members = (await require('~/server/services/Social').listMembers(conversationId)) ?? [];
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') {
      logger.warn('[Personas] card people lookup failed', error?.message);
    }
    return [];
  }
  return members
    .filter((m) => m.userId && (m.role === 'owner' || m.role === 'member'))
    .map((m) => ({ id: String(m.userId), kind: 'user', name: m.name || m.username || null }));
}

/** Attaches question_card to persona turns, with everyone present as a possible `for`. */
function createCardBridge({ listPeople = conversationPeople } = {}) {
  return {
    async toolsFor({ persona, conversationId, groupMessages = [], personas = [] }) {
      const { participantsOf } = require('./memory');
      const people = new Map();
      for (const p of participantsOf(groupMessages, personas)) {
        people.set(`${p.kind}:${p.id}`, p);
      }
      for (const p of await listPeople(conversationId).catch(() => [])) {
        const key = `${p.kind}:${p.id}`;
        people.set(key, { ...p, name: people.get(key)?.name ?? p.name });
      }
      return createCardTools({ persona, people: [...people.values()] });
    },
  };
}

module.exports = {
  CARD_PART,
  createCardBridge,
  conversationPeople,
  MODES,
  LIMITS,
  CardError,
  questionCardDefinition,
  buildCard,
  buildAnswer,
  cardPart,
  cardsOf,
  cardText,
  answerText,
  answersTo,
  findCard,
  withCardText,
  resolveTarget,
  createCardTools,
};
