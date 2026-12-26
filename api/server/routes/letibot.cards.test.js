/**
 * The card dock's server routes: a session's open cards, answering one by `req_id`, the per-user
 * open-card summary and the live event stream. head-api is mocked so the test sees the exact URL,
 * headers and body the fork sends; the user key is stored for real in an in-memory Mongo.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels, logger } = require('@librechat/data-schemas');
createModels(mongoose);
const { letibotEvents, LETIBOT_CARD_OPENED, normaliseLetibotMessage } = require('@librechat/api');

const USER = new mongoose.Types.ObjectId().toString();
const ENDPOINT = 'letibot';
const HEAD = 'http://head.example.test:8792/v1';
const USER_TOKEN = 'lc-user-token-0001';
const SERVER_KEY = 'server-key-must-never-be-sent';
const MODEL = 'e2e-session@staging';
const CONVO = '1a2b3c4d-0000-4000-8000-000000000001';

let mockUser;
let mockAppConfig;

jest.mock('~/server/middleware/requireJwtAuth', () => (req, _res, next) => {
  req.user = mockUser;
  next();
});

jest.mock('~/server/middleware/config/app', () => (req, _res, next) => {
  req.config = mockAppConfig;
  next();
});

const letibot = require('./letibot');
const { updateUserKey, deleteUserKey } = require('~/models');

const app = express();
app.use(express.json());
app.use('/api/letibot', letibot);

const fetchMock = jest.fn();
const realFetch = global.fetch;

function headAnswers(status, body) {
  fetchMock.mockImplementation(() =>
    Promise.resolve({ status, json: () => Promise.resolve(body) }),
  );
}

/**
 * head-api as the answer route meets it: the card list on GET, the answer on POST, and the secret
 * on the secret route — which is a different answer and may be refused differently.
 */
function headRoutes({
  cards = [],
  answered = { status: 200, body: { answered: true } },
  secret = { status: 200, body: { accepted: true } },
} = {}) {
  fetchMock.mockImplementation((url, init = {}) => {
    let reply = { status: 200, body: { cards } };
    if (init.method === 'POST') {
      reply = String(url).endsWith('/cards/secret') ? secret : answered;
    }
    return Promise.resolve({ status: reply.status, json: () => Promise.resolve(reply.body) });
  });
}

/** Every word the logger is handed while the block runs, so a test can prove a value never was. */
async function loggedWhile(run) {
  const lines = [];
  const names = ['debug', 'info', 'warn', 'error', 'verbose', 'silly', 'http', 'fatal', 'trace'];
  const spies = names
    .filter((method) => typeof logger[method] === 'function')
    .map((method) =>
      jest.spyOn(logger, method).mockImplementation((...args) => {
        lines.push(args.map((arg) => (typeof arg === 'string' ? arg : String(arg))).join(' '));
      }),
    );
  try {
    await run();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
  return lines.join('\n');
}

/** Every document of every collection as text: everything this process kept. */
async function databaseDump() {
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  const parts = [];
  for (const name of names) {
    parts.push(JSON.stringify(await mongoose.connection.db.collection(name).find({}).toArray()));
  }
  return parts.join('\n');
}

const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`);
const postCalls = () => fetchMock.mock.calls.filter(([, init]) => init.method === 'POST');

const CARD = {
  req_id: 'req-1',
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database?',
  choices: [
    { index: 0, label: 'postgres' },
    { index: 1, label: 'sqlite' },
  ],
  free_reply: true,
  created_ms: 1734567890000,
};

/** A card that asks for a secret: its answer goes by `/cards/secret` and is kept nowhere. */
const SECRET_CARD = {
  req_id: 'secret-1',
  kind: 'secret',
  title: 'Password requested by box1',
  body: 'sudo systemctl restart example.service (box1)',
  choices: [],
  free_reply: false,
  masked: true,
  created_ms: 1734567890000,
};
/** A stand-in for a real secret: nothing may keep it, log it, or say it back. */
const SENTINEL = 'sentinel-only-value-7f3a9c';
/** The always-allow rung head-api lists on a session's own permission card. */
const RUNG = {
  index: 2,
  label: 'Always allow `out.txt` (written to ~/.config/letibot/permission.json)',
  kind: 'allow_always',
  rule: 'out.txt',
};

const FENCE_CARD = {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database?',
  because: '',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};

/** A card as a completion streams it into a message: the fence, no req_id anywhere. */
const fence = (card = FENCE_CARD) => ['```letibot-card', JSON.stringify(card), '```'].join('\n');
/** The cards a stored message holds, as a read hands them out: an unsettled fence is still one. */
const cardsOf = (message) =>
  (normaliseLetibotMessage(message, { backend: 'letibot' }).content ?? [])
    .filter((part) => part?.type === 'card')
    .map((part) => part.card);

const cardsUrl = (query = '') =>
  `/api/letibot/cards?endpoint=${ENDPOINT}&model=${encodeURIComponent(MODEL)}${query}`;
const answer = (body) =>
  request(app)
    .post('/api/letibot/cards/answer')
    .send({ endpoint: ENDPOINT, model: MODEL, ...body });
const sendSecret = (body) =>
  request(app)
    .post('/api/letibot/cards/secret')
    .send({ endpoint: ENDPOINT, model: MODEL, ...body });

const calledUrl = (call = 0) => fetchMock.mock.calls[call][0];
const calledInit = (call = 0) => fetchMock.mock.calls[call][1];

async function storeKey(value = { apiKey: USER_TOKEN }) {
  await updateUserKey({
    userId: USER,
    name: ENDPOINT,
    value: JSON.stringify(value),
    expiresAt: '',
  });
}

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  fetchMock.mockReset();
  global.fetch = fetchMock;
  mockUser = {
    id: USER,
    username: 'alex_q',
    name: 'Alex',
    email: 'alex@example.com',
    role: 'ADMIN',
  };
  mockAppConfig = {
    endpoints: {
      custom: [
        {
          name: ENDPOINT,
          apiKey: SERVER_KEY,
          baseURL: HEAD,
          models: { default: ['letibot'] },
        },
      ],
    },
  };
  const { User, Conversation } = mongoose.models;
  await User.create({ _id: USER, name: 'Alex', username: 'alex_q', email: 'alex@example.com' });
  await Conversation.create({
    conversationId: CONVO,
    user: USER,
    endpoint: ENDPOINT,
    model: MODEL,
    title: 'artifacts',
  });
});

afterEach(() => {
  global.fetch = realFetch;
});

describe('GET /api/letibot/cards', () => {
  test('lists the session cards with the requesting user key, never the configured one', async () => {
    await storeKey();
    headAnswers(200, { cards: [CARD] });
    const res = await request(app).get(cardsUrl()).expect(200);
    expect(res.body).toEqual({ cards: [CARD] });
    expect(calledUrl()).toBe(`${HEAD}/cards?model=${encodeURIComponent(MODEL)}`);
    expect(calledInit().headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
    expect(calledInit().headers.authorization).not.toContain(SERVER_KEY);
  });

  test('a board card keeps its owner, seat and board row on the way through', async () => {
    await storeKey();
    const board = {
      ...CARD,
      req_id: 'seat-ask:abc',
      title: 'Board question from sam@box1',
      owner: 'board',
      seat: 'sam@box1',
      board_row: 'Ship the card dock',
    };
    headAnswers(200, { cards: [board] });
    const res = await request(app).get(cardsUrl()).expect(200);
    expect(res.body).toEqual({ cards: [board] });
  });

  test('a sudo, secret or text card keeps its kind and its masked flag', async () => {
    await storeKey();
    const { masked: _masked, ...unmasked } = SECRET_CARD;
    const cards = [
      SECRET_CARD,
      { ...SECRET_CARD, req_id: 'sudo-1', kind: 'sudo', masked: false },
      { ...unmasked, req_id: 'text-1', kind: 'text', title: 'Name the branch' },
    ];
    headAnswers(200, { cards });
    const res = await request(app).get(cardsUrl()).expect(200);
    expect(res.body.cards.map((card) => [card.kind, card.masked])).toEqual([
      ['secret', true],
      ['sudo', false],
      ['text', undefined],
    ]);
  });

  test("keeps a choice kind and rule, and a board card's hidden flag", async () => {
    await storeKey();
    const own = { ...CARD, kind: 'permission', choices: [CARD.choices[0], RUNG] };
    const board = { ...CARD, req_id: 'req-b', allow_always_hidden: true };
    headAnswers(200, { cards: [own, board] });
    const res = await request(app).get(cardsUrl()).expect(200);
    expect(res.body).toEqual({ cards: [own, board] });
  });

  test('refuses a user with no stored key and asks head-api nothing', async () => {
    const res = await request(app).get(cardsUrl()).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('refuses an endpoint that is not a letibot endpoint', async () => {
    await storeKey();
    mockAppConfig.endpoints.custom = [
      { name: 'openai', apiKey: SERVER_KEY, baseURL: 'http://x.test/v1', models: {} },
    ];
    const res = await request(app).get(`/api/letibot/cards?endpoint=openai&model=${MODEL}`);
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a head-api failure reads 502 with its message', async () => {
    await storeKey();
    headAnswers(500, { error: { message: 'boom' } });
    const res = await request(app).get(cardsUrl()).expect(502);
    expect(res.body.error).toBe('boom');
  });
});

describe('POST /api/letibot/cards/answer', () => {
  test('answers one card by req_id with the chosen index', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    const res = await answer({ req_id: 'req-1', choice: 1 }).expect(200);
    expect(res.body).toEqual({ answered: true });
    // The list is read first, while the card is still on it; the answer is the one POST.
    expect(calls()).toEqual([
      `GET ${HEAD}/cards?model=${encodeURIComponent(MODEL)}`,
      `POST ${HEAD}/cards/answer`,
    ]);
    const [url, init] = postCalls()[0];
    expect(url).toBe(`${HEAD}/cards/answer`);
    expect(JSON.parse(init.body)).toEqual({ model: MODEL, req_id: 'req-1', choice: 1 });
    expect(init.headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('an always-allow answer carries the pattern it writes, trimmed', async () => {
    await storeKey();
    const own = { ...CARD, kind: 'permission', choices: [CARD.choices[0], RUNG] };
    headRoutes({ cards: [own] });
    await answer({ req_id: 'req-1', choice: 2, pattern: '  out*.txt  ' }).expect(200);
    expect(JSON.parse(postCalls()[0][1].body)).toEqual({
      model: MODEL,
      req_id: 'req-1',
      choice: 2,
      pattern: 'out*.txt',
    });
  });

  test('a blank pattern is left out, so head-api writes the rule it listed', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    await answer({ req_id: 'req-1', choice: 1, pattern: '   ' }).expect(200);
    expect(JSON.parse(postCalls()[0][1].body)).toEqual({
      model: MODEL,
      req_id: 'req-1',
      choice: 1,
    });
  });

  test("head-api's pattern_not_allowed passes through as 400", async () => {
    await storeKey();
    headRoutes({
      cards: [CARD],
      answered: { status: 400, body: { error: 'pattern_not_allowed' } },
    });
    const res = await answer({ req_id: 'req-1', choice: 1, pattern: 'out*.txt' }).expect(400);
    expect(res.body).toEqual({ error: 'pattern_not_allowed' });
    expect(JSON.parse(postCalls()[0][1].body)).toMatchObject({ pattern: 'out*.txt' });
  });

  test('a pattern without a choice is refused before head-api is asked', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    const res = await answer({
      req_id: 'req-1',
      text: 'use sqlite',
      pattern: 'out*.txt',
    }).expect(400);
    expect(res.body).toEqual({ error: 'pattern_not_allowed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('head-api follow:true is passed back to the client, and nothing else is', async () => {
    await storeKey();
    headRoutes({
      cards: [CARD],
      answered: { status: 200, body: { answered: true, follow: true } },
    });
    const res = await answer({ req_id: 'req-1', choice: 1 }).expect(200);
    expect(res.body).toEqual({ answered: true, follow: true });
    // A board answer's follow:false answers exactly as before.
    headRoutes({
      cards: [CARD],
      answered: { status: 200, body: { answered: true, follow: false } },
    });
    const plain = await answer({ req_id: 'req-1', choice: 1 }).expect(200);
    expect(plain.body).toEqual({ answered: true });
  });

  test('a free reply goes as text, and both or neither is refused', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    await answer({ req_id: 'req-2', text: 'use sqlite' }).expect(200);
    expect(JSON.parse(postCalls()[0][1].body)).toEqual({
      model: MODEL,
      req_id: 'req-2',
      text: 'use sqlite',
    });
    fetchMock.mockClear();
    await answer({ req_id: 'req-2', choice: 0, text: 'both' }).expect(400);
    await answer({ req_id: 'req-2' }).expect(400);
    await answer({ choice: 0 }).expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("head-api's 409 stale passes through as 409", async () => {
    await storeKey();
    headAnswers(409, { error: 'stale' });
    const res = await answer({ req_id: 'req-1', choice: 0 }).expect(409);
    expect(res.body).toEqual({ error: 'stale' });
  });

  test('missing key is no_user_key, not a server-key request', async () => {
    const res = await answer({ req_id: 'req-1', choice: 0 }).expect(400);
    expect(res.body.error).toBe('no_user_key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('answering settles the message that holds the card, with the choice, before it answers', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    const { Message } = mongoose.models;
    await Message.create({
      messageId: 'm-streamed',
      conversationId: CONVO,
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      text: `Reading the notes first.\n${fence()}\n`,
      endpoint: ENDPOINT,
      model: MODEL,
      unfinished: false,
      error: false,
    });
    const res = await answer({ req_id: 'req-1', choice: 1, conversation_id: CONVO }).expect(200);
    expect(res.body).toEqual({ answered: true });
    // The conversation is the fork's own business: head-api gets the answer and nothing else.
    expect(JSON.parse(postCalls()[0][1].body)).toEqual({
      model: MODEL,
      req_id: 'req-1',
      choice: 1,
    });
    const stored = await Message.findOne({ conversationId: CONVO }).lean();
    // Settled, the message is saved as the parts a read hands out: no fence is left to rewrite.
    expect(stored.content.map((part) => part.type)).toEqual(['text', 'card']);
    expect(cardsOf(stored)[0].decision).toMatchObject({
      status: 'answered',
      note: 'answered in this chat',
      answer: 'sqlite',
    });
    expect(stored.text).toBe('Reading the notes first.');
    expect(JSON.stringify(stored)).not.toContain('```letibot-');
    expect(stored.metadata).toEqual({
      letibotResolved: true,
      letibotResolvedNote: 'answered in this chat',
    });
  });

  test('a message saved from a completion keeps its text in its parts and none in `text`: settled there', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    const { Message } = mongoose.models;
    await Message.create({
      messageId: 'm-parts',
      conversationId: CONVO,
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      text: '',
      content: [{ type: 'text', text: `Reading the notes first.\n${fence()}\n` }],
      endpoint: ENDPOINT,
      model: MODEL,
      unfinished: false,
      error: false,
    });
    await answer({ req_id: 'req-1', choice: 0, conversation_id: CONVO }).expect(200);
    const stored = await Message.findOne({ messageId: 'm-parts' }).lean();
    expect(stored.text).toBe('');
    expect(cardsOf(stored)[0].decision).toMatchObject({
      status: 'answered',
      note: 'answered in this chat',
      answer: 'postgres',
    });
    expect(stored.content[0]).toEqual({ type: 'text', text: 'Reading the notes first.' });
    expect(stored.metadata).toMatchObject({ letibotResolved: true });
    expect(stored.changed).toBeUndefined();
  });

  test('a message holding the shared card part settles that part, not a text fence', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    const { Message } = mongoose.models;
    await Message.create({
      messageId: 'm-card-part',
      conversationId: CONVO,
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      text: '',
      content: [
        {
          type: 'card',
          card: {
            kind: 'question',
            title: CARD.title,
            body: CARD.body,
            because: '',
            target: '',
            options: [],
            optionsNote: '',
            reply: true,
            freeText: true,
            masked: false,
            decision: { id: '', status: 'open', answer: '' },
          },
        },
      ],
      endpoint: ENDPOINT,
      model: MODEL,
      unfinished: false,
      error: false,
    });
    await answer({ req_id: 'req-1', choice: 1, conversation_id: CONVO }).expect(200);
    const stored = await Message.findOne({ messageId: 'm-card-part' }).lean();
    expect(stored.content[0].card.decision).toEqual({
      id: '',
      status: 'answered',
      answer: 'sqlite',
      note: 'answered in this chat',
    });
    expect(stored.metadata).toMatchObject({ letibotResolved: true });
  });

  test('a free reply is the answer; a message named by req_id settles whatever its text', async () => {
    await storeKey();
    headRoutes({ cards: [] });
    const { Message } = mongoose.models;
    await Message.create({
      messageId: 'm-notified',
      conversationId: CONVO,
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      text: '**The session asks a question**\nwhich database?\n1. postgres\n2. sqlite\n',
      endpoint: ENDPOINT,
      model: MODEL,
      unfinished: false,
      error: false,
      metadata: { letibotDecisionId: 'req-1', letibotReqId: 'req-1' },
    });
    await answer({ req_id: 'req-1', text: 'use sqlite please', conversation_id: CONVO }).expect(
      200,
    );
    const stored = await Message.findOne({ messageId: 'm-notified' }).lean();
    // The fence-less card reads as the card part, named by the id the message carries.
    expect(cardsOf(stored)).toEqual([
      expect.objectContaining({
        body: 'which database?',
        decision: expect.objectContaining({
          id: 'req-1',
          status: 'answered',
          answer: 'use sqlite please',
        }),
      }),
    ]);
    expect(stored.metadata).toMatchObject({
      letibotReqId: 'req-1',
      letibotDecisionId: 'req-1',
      letibotResolved: true,
    });
  });

  test('by text, only the conversation asked about is searched, and only the matching card', async () => {
    await storeKey();
    headRoutes({ cards: [CARD] });
    const { Message } = mongoose.models;
    const port = { ...FENCE_CARD, body: 'Which port?' };
    const base = {
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      endpoint: ENDPOINT,
      model: MODEL,
      unfinished: false,
      error: false,
    };
    await Message.create({
      ...base,
      messageId: 'm-two',
      conversationId: CONVO,
      text: `${fence()}\n${fence(port)}\n`,
    });
    await Message.create({
      ...base,
      messageId: 'm-elsewhere',
      conversationId: '1a2b3c4d-0000-4000-8000-000000000009',
      text: fence(),
    });
    await answer({ req_id: 'req-1', choice: 0, conversation_id: CONVO }).expect(200);
    const two = await Message.findOne({ messageId: 'm-two' }).lean();
    expect(cardsOf(two).map((card) => [card.decision.status, card.decision.answer])).toEqual([
      ['answered', 'postgres'],
      ['open', ''],
    ]);
    const elsewhere = await Message.findOne({ messageId: 'm-elsewhere' }).lean();
    expect(cardsOf(elsewhere)[0].decision.status).toBe('open');
  });

  test('nothing is settled by text without the card or the conversation to look in', async () => {
    await storeKey();
    const { Message } = mongoose.models;
    const base = {
      conversationId: CONVO,
      user: USER,
      isCreatedByUser: false,
      sender: 'Assistant',
      endpoint: ENDPOINT,
      model: MODEL,
      unfinished: false,
      error: false,
    };
    await Message.create({ ...base, messageId: 'm-no-convo', text: fence() });
    await Message.create({ ...base, messageId: 'm-no-card', text: fence() });
    headRoutes({ cards: [CARD] });
    await answer({ req_id: 'req-1', choice: 0 }).expect(200);
    headRoutes({ cards: [] });
    await answer({ req_id: 'req-2', choice: 0, conversation_id: CONVO }).expect(200);
    for (const messageId of ['m-no-convo', 'm-no-card']) {
      const stored = await Message.findOne({ messageId }).lean();
      expect(cardsOf(stored)[0].decision.status).toBe('open');
      expect(stored.metadata?.letibotResolved).toBeUndefined();
    }
  });
});

describe('POST /api/letibot/cards/secret', () => {
  test('passes the value to head-api with the user key and answers accepted', async () => {
    await storeKey();
    headRoutes({ cards: [SECRET_CARD] });
    const res = await sendSecret({ req_id: 'secret-1', value: SENTINEL }).expect(200);
    expect(res.body).toEqual({ accepted: true });
    expect(calls()).toEqual([`POST ${HEAD}/cards/secret`]);
    const [url, init] = postCalls()[0];
    expect(url).toBe(`${HEAD}/cards/secret`);
    expect(JSON.parse(init.body)).toEqual({ model: MODEL, req_id: 'secret-1', value: SENTINEL });
    expect(init.headers.authorization).toBe(`Bearer ${USER_TOKEN}`);
  });

  test('the value reaches no logger, no collection and no response', async () => {
    await storeKey();
    headRoutes({ cards: [SECRET_CARD] });
    let res;
    const logged = await loggedWhile(async () => {
      res = await sendSecret({ req_id: 'secret-1', value: SENTINEL });
    });
    expect(res.status).toBe(200);
    expect(logged).not.toContain(SENTINEL);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
    expect(await databaseDump()).not.toContain(SENTINEL);
  });

  test('a head-api failure still never says the value back', async () => {
    await storeKey();
    headRoutes({ cards: [SECRET_CARD], secret: { status: 502, body: { error: 'head is down' } } });
    let res;
    const logged = await loggedWhile(async () => {
      res = await sendSecret({ req_id: 'secret-1', value: SENTINEL });
    });
    expect(res.status).toBe(502);
    expect(logged).not.toContain(SENTINEL);
    expect(JSON.stringify(res.body)).not.toContain(SENTINEL);
  });

  test('a refusal sends refuse and no value', async () => {
    await storeKey();
    headRoutes({ cards: [SECRET_CARD], secret: { status: 200, body: { refused: true } } });
    const res = await sendSecret({ req_id: 'secret-1', refuse: true }).expect(200);
    expect(res.body).toEqual({ refused: true });
    expect(JSON.parse(postCalls()[0][1].body)).toEqual({
      model: MODEL,
      req_id: 'secret-1',
      refuse: true,
    });
  });

  test("head-api's 404 stale passes through as 404", async () => {
    await storeKey();
    headRoutes({ cards: [], secret: { status: 404, body: { error: 'stale' } } });
    const res = await sendSecret({ req_id: 'gone', value: SENTINEL }).expect(404);
    expect(res.body).toEqual({ error: 'stale' });
  });

  test('a card that is not a secret or text card is refused as 400, in our own words', async () => {
    await storeKey();
    headRoutes({
      cards: [CARD],
      secret: { status: 400, body: { error: `not a secret card: ${SENTINEL}` } },
    });
    const res = await sendSecret({ req_id: 'req-1', value: SENTINEL }).expect(400);
    expect(res.body).toEqual({ error: 'this card does not take a value' });
  });

  test('a value or a refusal is required, never both, and head-api is asked nothing', async () => {
    await storeKey();
    headRoutes({ cards: [SECRET_CARD] });
    await sendSecret({ req_id: 'secret-1' }).expect(400);
    await sendSecret({ req_id: 'secret-1', value: '' }).expect(400);
    await sendSecret({ req_id: 'secret-1', value: SENTINEL, refuse: true }).expect(400);
    await sendSecret({ req_id: 'secret-1', value: 'x'.repeat(5000) }).expect(400);
    await sendSecret({ value: SENTINEL }).expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a user with no stored key is refused and head-api is asked nothing', async () => {
    headRoutes({ cards: [SECRET_CARD] });
    const res = await sendSecret({ req_id: 'secret-1', value: SENTINEL }).expect(400);
    expect(res.body).toEqual({ error: 'no_user_key' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a secret card answered on /cards/answer is refused use_secret_route', async () => {
    await storeKey();
    headRoutes({ cards: [SECRET_CARD] });
    const res = await answer({ req_id: 'secret-1', text: SENTINEL }).expect(400);
    expect(res.body).toEqual({ error: 'use_secret_route' });
    expect(calls()).toEqual([`GET ${HEAD}/cards?model=${encodeURIComponent(MODEL)}`]);
    expect(await databaseDump()).not.toContain(SENTINEL);
  });
});

describe('GET /api/letibot/cards/open', () => {
  test('counts open cards per letibot conversation of this user only', async () => {
    await storeKey();
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: '1a2b3c4d-0000-4000-8000-000000000002',
      user: USER,
      endpoint: ENDPOINT,
      model: 'other-session@staging',
      title: 'notes',
    });
    await Conversation.create({
      conversationId: '1a2b3c4d-0000-4000-8000-000000000003',
      user: USER,
      endpoint: 'Mock',
      model: 'mock-chat',
      title: 'not letibot',
    });
    fetchMock.mockImplementation((url) => {
      const cards = String(url).includes(encodeURIComponent('other-session@staging'))
        ? []
        : [CARD, { ...CARD, req_id: 'req-2' }];
      return Promise.resolve({ status: 200, json: () => Promise.resolve({ cards }) });
    });
    const res = await request(app).get('/api/letibot/cards/open').expect(200);
    expect(res.body.total).toBe(2);
    expect(res.body.conversations).toEqual([
      {
        conversationId: CONVO,
        title: 'artifacts',
        model: MODEL,
        count: 2,
        req_ids: ['req-1', 'req-2'],
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test('an unreachable model counts as no cards instead of failing the whole summary', async () => {
    await storeKey();
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const res = await request(app).get('/api/letibot/cards/open').expect(200);
    expect(res.body).toEqual({ total: 0, conversations: [] });
  });

  test('a native chat paused on a card counts beside the remote conversations', async () => {
    await storeKey();
    const NATIVE = '1a2b3c4d-0000-4000-8000-000000000010';
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: NATIVE,
      user: USER,
      endpoint: 'agents',
      model: 'gpt-4o',
      title: 'native chat',
    });
    headAnswers(200, { cards: [CARD] });
    const { GenerationJobManager } = require('@librechat/api');
    const active = jest
      .spyOn(GenerationJobManager, 'getActiveJobIdsForUser')
      .mockResolvedValue([NATIVE]);
    const job = jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue({
      streamId: NATIVE,
      conversationId: NATIVE,
      status: 'requires_action',
      pendingAction: {
        actionId: 'ask-9',
        streamId: NATIVE,
        conversationId: NATIVE,
        createdAt: 1,
        payload: {
          type: 'ask_user_question',
          question: { question: 'Which database?' },
        },
      },
    });
    try {
      const res = await request(app).get('/api/letibot/cards/open').expect(200);
      expect(res.body).toEqual({
        total: 2,
        conversations: [
          {
            conversationId: CONVO,
            title: 'artifacts',
            model: MODEL,
            count: 1,
            req_ids: ['req-1'],
          },
          {
            conversationId: NATIVE,
            title: 'native chat',
            model: 'gpt-4o',
            count: 1,
            req_ids: ['ask-9'],
          },
        ],
      });
      expect(active).toHaveBeenCalledWith(USER, undefined);
    } finally {
      active.mockRestore();
      job.mockRestore();
    }
  });

  test('a native pause the dock cannot draw, or a running job, adds nothing', async () => {
    await storeKey();
    headAnswers(200, { cards: [] });
    const { GenerationJobManager } = require('@librechat/api');
    const active = jest
      .spyOn(GenerationJobManager, 'getActiveJobIdsForUser')
      .mockResolvedValue(['run-1', 'undecidable']);
    const job = jest.spyOn(GenerationJobManager, 'getJob').mockImplementation((streamId) =>
      Promise.resolve(
        streamId === 'run-1'
          ? { streamId, status: 'running' }
          : {
              streamId,
              conversationId: streamId,
              status: 'requires_action',
              pendingAction: {
                actionId: 'appr-2',
                streamId,
                conversationId: streamId,
                createdAt: 1,
                payload: {
                  type: 'tool_approval',
                  action_requests: [{ name: 'edit_file', arguments: {}, tool_call_id: 'call-1' }],
                  review_configs: [
                    {
                      action_name: 'edit_file',
                      tool_call_id: 'call-1',
                      allowed_decisions: [],
                    },
                  ],
                },
              },
            },
      ),
    );
    try {
      const res = await request(app).get('/api/letibot/cards/open').expect(200);
      expect(res.body).toEqual({ total: 0, conversations: [] });
    } finally {
      active.mockRestore();
      job.mockRestore();
    }
  });

  test('native cards are counted even when no letibot endpoint is configured', async () => {
    const NATIVE = '1a2b3c4d-0000-4000-8000-000000000011';
    const { Conversation } = mongoose.models;
    await Conversation.create({
      conversationId: NATIVE,
      user: USER,
      endpoint: 'agents',
      model: 'gpt-4o',
      title: 'solo native',
    });
    mockAppConfig = { endpoints: { custom: [] } };
    const { GenerationJobManager } = require('@librechat/api');
    const active = jest
      .spyOn(GenerationJobManager, 'getActiveJobIdsForUser')
      .mockResolvedValue([NATIVE]);
    const job = jest.spyOn(GenerationJobManager, 'getJob').mockResolvedValue({
      streamId: NATIVE,
      conversationId: NATIVE,
      status: 'requires_action',
      pendingAction: {
        actionId: 'appr-3',
        streamId: NATIVE,
        conversationId: NATIVE,
        createdAt: 1,
        payload: {
          type: 'tool_approval',
          action_requests: [{ name: 'write_file', arguments: {}, tool_call_id: 'call-1' }],
          review_configs: [
            {
              action_name: 'write_file',
              tool_call_id: 'call-1',
              allowed_decisions: ['approve', 'reject'],
            },
          ],
        },
      },
    });
    try {
      const res = await request(app).get('/api/letibot/cards/open').expect(200);
      expect(res.body).toEqual({
        total: 1,
        conversations: [
          {
            conversationId: NATIVE,
            title: 'solo native',
            model: 'gpt-4o',
            count: 1,
            req_ids: ['appr-3'],
          },
        ],
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      active.mockRestore();
      job.mockRestore();
    }
  });
});

describe('card events', () => {
  test('a notify card carrying req_id is announced for that user and streamed to them', async () => {
    const seen = [];
    const listener = (event) => seen.push(event);
    letibotEvents.on(LETIBOT_CARD_OPENED, listener);
    process.env.LETIBOT_NOTIFY_TOKEN = 'notify-secret';
    process.env.LETIBOT_NOTIFY_ENDPOINT = ENDPOINT;
    process.env.LETIBOT_NOTIFY_USERS = `alex:${USER}`;
    const { Message } = mongoose.models;
    try {
      const res = await request(app)
        .post('/api/letibot/notify')
        .set('Authorization', 'Bearer notify-secret')
        .send({
          type: 'card',
          label: 'alex',
          session_id: 's-0123456789abcdef',
          model_id: MODEL,
          req_id: 'req-9',
          markdown: '**The session asks a question**\nwhich database?\n1. postgres\n2. sqlite\n',
        });
      expect(res.status).toBe(200);
      expect(seen).toContainEqual({
        userId: USER,
        conversationId: CONVO,
        title: 'artifacts',
        reqId: 'req-9',
      });
      // The card lives in the dock: the push leaves no message in the conversation.
      expect(await Message.countDocuments({ conversationId: CONVO })).toBe(0);
    } finally {
      letibotEvents.off(LETIBOT_CARD_OPENED, listener);
      delete process.env.LETIBOT_NOTIFY_TOKEN;
      delete process.env.LETIBOT_NOTIFY_ENDPOINT;
      delete process.env.LETIBOT_NOTIFY_USERS;
    }
  });
});

afterAll(async () => {
  await deleteUserKey({ userId: USER, name: ENDPOINT }).catch(() => undefined);
});
