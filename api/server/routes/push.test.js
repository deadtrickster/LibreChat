/**
 * Web push: a device subscribes, a notification fans out to it encrypted, the server forgets a
 * subscription its push service says is gone (404/410), per-kind toggles silence one kind, and a
 * reader who is looking at the conversation hears nothing.
 *
 * A letibot card reaches its user through the server's card event bus, once per card, and earns
 * nothing as a saved message.
 *
 * The push service is a real local HTTP server, so the transport, the SSRF allowlist and the
 * aes128gcm body are exercised as they ship; the body is opened with the subscription's own
 * private key.
 */
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createModels } = require('@librechat/data-schemas');
createModels(mongoose);

jest.mock('~/server/middleware/requireJwtAuth', () => (req, res, next) => {
  const id = req.headers['x-test-user'];
  if (!id) {
    return res.status(401).json({ message: 'Unauthorized' });
  }
  req.user = {
    id,
    _id: id,
    name: 'Test',
    username: 'test',
    role: req.headers['x-test-role'] ?? 'ADMIN',
  };
  next();
});

jest.mock('~/server/services/Collab', () => ({
  ...jest.requireActual('~/server/services/Collab'),
  enabled: jest.fn(() => true),
  listMembers: jest.fn(async () => []),
}));

const Collab = require('~/server/services/Collab');
const { emitLetibotCardOpened, letibotEvents, LETIBOT_CARD_OPENED } = require('@librechat/api');
const letibot = require('./letibot');
const push = require('./push');
const { notifySavedMessage } = require('~/server/services/Push');

const ALEX = new mongoose.Types.ObjectId().toString();
const SAM = new mongoose.Types.ObjectId().toString();
const CONVO = '1a2b3c4d-0000-4000-8000-000000000010';

/** A subscription key pair generated as the browser does, so the test can open the body. */
function clientKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey(),
    privateKey: ecdh.getPrivateKey(),
    authSecret: crypto.randomBytes(16),
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: crypto.randomBytes(16).toString('base64url'),
  };
}

function vapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: ecdh.getPrivateKey().toString('base64url'),
  };
}

/** Opens one aes128gcm body the way a browser's push service hands it to the worker. */
function decryptPushBody(body, keys) {
  const salt = body.subarray(0, 16);
  const idLength = body[20];
  const senderPublic = body.subarray(21, 21 + idLength);
  const ciphertext = body.subarray(21 + idLength);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(keys.privateKey);
  const secret = ecdh.computeSecret(senderPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), keys.publicKey, senderPublic]);
  const ikm = crypto.hkdfSync('sha256', secret, Buffer.from(keys.auth, 'base64url'), keyInfo, 32);
  const cek = crypto.hkdfSync(
    'sha256',
    ikm,
    salt,
    Buffer.from('Content-Encoding: aes128gcm\0'),
    16,
  );
  const nonce = crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
  const tag = ciphertext.subarray(ciphertext.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const padded = Buffer.concat([
    decipher.update(ciphertext.subarray(0, ciphertext.length - 16)),
    decipher.final(),
  ]);
  const delimiter = padded.lastIndexOf(0x02);
  return padded.subarray(0, delimiter).toString('utf8');
}

const app = express();
app.use(express.json());
app.use('/api/push', push);
app.use('/api/letibot', letibot);

const NOTIFY_TOKEN = 'shared-notify-secret-not-a-real-one';
const CARD_MARKDOWN = [
  '```letibot-card',
  JSON.stringify({
    version: 1,
    kind: 'question',
    title: 'The session asks a question',
    body: 'which database should the migration target?',
    because: 'the schema depends on it',
    target: '',
    options: [{ number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false }],
    options_note: '',
    reply: true,
    free_text: true,
    settled: false,
    note: '',
  }),
  '```',
].join('\n');

const as = (userId, req) => req.set('x-test-user', userId);

let pushServer;
let pushStatus = 201;
let received = [];
let port;
let mongoServer;
let savedEnv;

async function waitFor(predicate, ms = 3000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out waiting for the push service to be called');
}

beforeAll(async () => {
  pushServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        path: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      res.writeHead(pushStatus);
      res.end();
    });
  });
  await new Promise((resolve) => pushServer.listen(0, '127.0.0.1', resolve));
  port = pushServer.address().port;
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  await new Promise((resolve) => pushServer.close(resolve));
});

beforeEach(async () => {
  received = [];
  pushStatus = 201;
  await mongoose.connection.dropDatabase();
  savedEnv = { ...process.env };
  const keys = vapidKeys();
  process.env.VAPID_PUBLIC_KEY = keys.publicKey;
  process.env.VAPID_PRIVATE_KEY = keys.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:ops@example.test';
  process.env.WEB_PUSH_ALLOWED_ADDRESSES = `127.0.0.1:${port}`;
  process.env.LETIBOT_NOTIFY_TOKEN = NOTIFY_TOKEN;
  process.env.LETIBOT_NOTIFY_ENDPOINT = 'letibot';
  process.env.LETIBOT_NOTIFY_USERS = `alex:${ALEX}`;
  Collab.enabled.mockReturnValue(true);
  Collab.listMembers.mockResolvedValue([]);
  await mongoose.models.User.create([
    { _id: ALEX, name: 'Alex', username: 'alex', email: 'alex@example.com' },
    { _id: SAM, name: 'Sam', username: 'sam', email: 'sam@example.com' },
  ]);
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) {
      delete process.env[key];
    }
  }
  Object.assign(process.env, savedEnv);
});

const endpoint = (name = 'alex') => `http://127.0.0.1:${port}/push/${name}`;

const subscribe = (userId, keys, name = 'alex') =>
  as(
    userId,
    request(app)
      .post('/api/push/subscribe')
      .send({
        endpoint: endpoint(name),
        keys: { p256dh: keys.p256dh, auth: keys.auth },
        ua: 'test',
      }),
  );

describe('/api/push auth and availability', () => {
  test('401 without a session', async () => {
    const subscribeAnon = await request(app).post('/api/push/subscribe').send({});
    expect(subscribeAnon.status).toBe(401);
    expect((await request(app).post('/api/push/test')).status).toBe(401);
    expect((await request(app).get('/api/push/prefs')).status).toBe(401);
  });

  test('503 when the server holds no VAPID keys', async () => {
    delete process.env.VAPID_PRIVATE_KEY;
    const res = await subscribe(ALEX, clientKeys()).expect(503);
    expect(res.body.code).toBe('push_disabled');
    await as(ALEX, request(app).post('/api/push/test')).expect(503);
  });

  test('the startup config offers web push only while the keys are set, and only the public one', () => {
    const { clientConfig } = require('~/server/services/Push');

    expect(clientConfig()).toEqual({
      enabled: true,
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY,
    });
    expect(JSON.stringify(clientConfig())).not.toContain(process.env.VAPID_PRIVATE_KEY);

    delete process.env.VAPID_PRIVATE_KEY;
    expect(clientConfig()).toBeNull();
  });
});

describe('/api/push subscribe and the stored device', () => {
  test('stores the subscription and a test notification reaches it encrypted', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);

    const stored = await mongoose.models.PushSubscription.find({ user: ALEX }).lean();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      endpoint: endpoint('alex'),
      ua: 'test',
      keys: { p256dh: keys.p256dh, auth: keys.auth },
    });
    expect(stored[0].created).toBeInstanceOf(Date);
    expect(stored[0].last_ok).toBeNull();

    const res = await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(res.body).toEqual({ sent: 1, removed: 0, failed: 0 });

    const got = received[0];
    expect(got.path).toBe('/push/alex');
    expect(got.headers['content-encoding']).toBe('aes128gcm');
    expect(got.headers.authorization).toMatch(/^vapid t=[^,]+, k=/);
    const payload = JSON.parse(decryptPushBody(got.body, keys));
    expect(payload).toMatchObject({ kind: 'test', url: '/' });
    expect(payload.title).toBeTruthy();

    const marked = await mongoose.models.PushSubscription.findOne({ user: ALEX }).lean();
    expect(marked.last_ok).toBeInstanceOf(Date);
  });

  test('refuses an endpoint outside https and the allowlist, and keys that are not a subscription', async () => {
    const keys = clientKeys();
    const bad = await as(
      ALEX,
      request(app)
        .post('/api/push/subscribe')
        .send({
          endpoint: 'http://fcm.googleapis.com/fcm/send/x',
          keys: { p256dh: keys.p256dh, auth: keys.auth },
        }),
    ).expect(400);
    expect(bad.body.code).toBe('bad_endpoint');

    const badKeys = await as(
      ALEX,
      request(app)
        .post('/api/push/subscribe')
        .send({ endpoint: endpoint('alex'), keys: { p256dh: 'AAAA', auth: keys.auth } }),
    ).expect(400);
    expect(badKeys.body.code).toBe('bad_keys');
    expect(await mongoose.models.PushSubscription.countDocuments()).toBe(0);
  });

  test('unsubscribing a device stops its notifications', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);

    await as(
      ALEX,
      request(app)
        .post('/api/push/unsubscribe')
        .send({ endpoint: endpoint('alex') }),
    ).expect(200);

    expect(await mongoose.models.PushSubscription.countDocuments({ user: ALEX })).toBe(0);
    const res = await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(res.body.skipped).toBe('no_subscriptions');
    expect(received).toHaveLength(0);
  });

  test('a 410 from the push service deletes the subscription; 404 does the same', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    pushStatus = 410;

    const res = await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(res.body).toEqual({ sent: 0, removed: 1, failed: 0 });
    expect(await mongoose.models.PushSubscription.countDocuments({ user: ALEX })).toBe(0);

    await subscribe(ALEX, keys).expect(200);
    pushStatus = 404;
    await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(await mongoose.models.PushSubscription.countDocuments({ user: ALEX })).toBe(0);
  });

  test('a 500 keeps the subscription so the next notification tries again', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    pushStatus = 500;

    const res = await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(res.body).toEqual({ sent: 0, removed: 0, failed: 1 });
    expect(await mongoose.models.PushSubscription.countDocuments({ user: ALEX })).toBe(1);
  });
});

describe('/api/push prefs', () => {
  test('each kind toggles on its own and the default is all on', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    expect((await as(ALEX, request(app).get('/api/push/prefs')).expect(200)).body).toEqual({
      cards: true,
      mentions: true,
      sharedChat: true,
      reminders: true,
    });

    const off = await as(
      ALEX,
      request(app).post('/api/push/prefs').send({ mentions: false }),
    ).expect(200);
    expect(off.body).toEqual({ cards: true, mentions: false, sharedChat: true, reminders: true });

    const res = await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(res.body.sent).toBe(1);
    const card = await as(ALEX, request(app).post('/api/push/test')).expect(200);
    expect(card.body.sent).toBe(1);
  });

  test('a kind turned off sends nothing of that kind', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    await as(ALEX, request(app).post('/api/push/prefs').send({ cards: false })).expect(200);

    const { notifyUser } = require('~/server/services/Push');
    const result = await notifyUser(ALEX, { kind: 'card', title: 'Card', body: 'body' });
    expect(result).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'pref' });
    expect(received).toHaveLength(0);

    const mention = await notifyUser(ALEX, { kind: 'mention', title: 'Mention', body: 'body' });
    expect(mention).toEqual({ sent: 1, removed: 0, failed: 0 });
    expect(received).toHaveLength(1);
  });
});

describe('/api/push presence and focus suppression', () => {
  test('quiet while the app is focused on that conversation, loud again after', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    const { notifyUser } = require('~/server/services/Push');

    await as(
      ALEX,
      request(app).post('/api/push/presence').send({ conversationId: CONVO, focused: true }),
    ).expect(200);
    expect(
      await notifyUser(ALEX, { kind: 'shared_chat', title: 't', body: 'b', conversationId: CONVO }),
    ).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'looking' });
    expect(received).toHaveLength(0);

    /* another conversation is not this one */
    expect(
      await notifyUser(ALEX, {
        kind: 'shared_chat',
        title: 't',
        body: 'b',
        conversationId: 'other-convo',
      }),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });

    await as(
      ALEX,
      request(app).post('/api/push/presence').send({ conversationId: null, focused: false }),
    ).expect(200);
    expect(
      await notifyUser(ALEX, { kind: 'shared_chat', title: 't', body: 'b', conversationId: CONVO }),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });
  });

  test('a blurred tab does not suppress', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    const { notifyUser } = require('~/server/services/Push');

    await as(
      ALEX,
      request(app).post('/api/push/presence').send({ conversationId: CONVO, focused: false }),
    ).expect(200);

    expect(
      await notifyUser(ALEX, { kind: 'mention', title: 't', body: 'b', conversationId: CONVO }),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });
  });
});

describe('a saved message in a shared conversation', () => {
  const keys = clientKeys();

  beforeEach(async () => {
    await mongoose.models.Conversation.create({
      conversationId: CONVO,
      user: ALEX,
      title: 'Family',
      endpoint: 'Mock',
      model: 'mock-chat',
      collabOwner: ALEX,
    });
    Collab.listMembers.mockResolvedValue([
      { userId: ALEX, name: 'Alex', username: 'alex', role: 'owner' },
      { userId: SAM, name: 'Sam', username: 'sam', role: 'member' },
    ]);
  });

  test('Sam gets a mention, Alex (the author) gets nothing', async () => {
    await subscribe(SAM, keys, 'sam').expect(200);
    await subscribe(ALEX, keys, 'alex').expect(200);

    await notifySavedMessage({
      conversationId: CONVO,
      messageId: 'm-1',
      isCreatedByUser: true,
      sender: 'User',
      user: ALEX,
      text: '@Sam can you look at this?',
    });

    await waitFor(() => received.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received.map((r) => r.path)).toEqual(['/push/sam']);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({
      kind: 'mention',
      url: `/c/${CONVO}`,
      tag: `mention:${CONVO}`,
      title: 'Alex mentioned you',
    });
    expect(payload.body).toContain('can you look at this');
  });

  test('an unmentioned message reaches the other member as a shared-chat message tagged by conversation', async () => {
    await subscribe(SAM, keys, 'sam').expect(200);

    await notifySavedMessage({
      conversationId: CONVO,
      messageId: 'm-2',
      isCreatedByUser: true,
      sender: 'User',
      user: ALEX,
      text: 'dinner at eight',
    });

    await waitFor(() => received.length > 0);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({
      kind: 'shared_chat',
      tag: CONVO,
      url: `/c/${CONVO}`,
      title: 'Family',
    });
    expect(payload.body).toContain('Alex: dinner at eight');
  });

  test('a reply that names a member notifies them as a mention', async () => {
    await subscribe(SAM, keys, 'sam').expect(200);

    await notifySavedMessage({
      conversationId: CONVO,
      messageId: 'm-3',
      isCreatedByUser: false,
      sender: 'Assistant',
      user: ALEX,
      text: 'Mock reply: @Sam here is the answer',
    });

    await waitFor(() => received.length > 0);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({ kind: 'mention', tag: `mention:${CONVO}` });
  });

  test('a private conversation, a system line and a letibot card send nothing here', async () => {
    await subscribe(SAM, keys, 'sam').expect(200);
    await mongoose.models.Conversation.create({
      conversationId: 'private-1',
      user: SAM,
      title: 'Mine',
      endpoint: 'Mock',
      model: 'mock-chat',
    });

    await notifySavedMessage({
      conversationId: 'private-1',
      messageId: 'm-4',
      isCreatedByUser: false,
      sender: 'Assistant',
      user: SAM,
      text: 'Mock reply: hello',
    });
    await notifySavedMessage({
      conversationId: CONVO,
      messageId: 'm-5',
      sender: 'System',
      isCreatedByUser: true,
      user: ALEX,
      text: 'Alex set AI replies to: only when mentioned',
      metadata: { collabSystem: { kind: 'replies', text: 'x' } },
    });
    await notifySavedMessage({
      conversationId: CONVO,
      messageId: 'm-6',
      isCreatedByUser: false,
      sender: 'Assistant',
      user: ALEX,
      text: '```letibot-card\n{}\n```',
      metadata: { letibotDecisionId: 'q-1' },
    });
    await notifySavedMessage({
      conversationId: CONVO,
      messageId: 'm-7',
      isCreatedByUser: false,
      sender: 'Assistant',
      user: ALEX,
      text: '```letibot-card\n{}\n```',
      metadata: { letibotReqId: 'q-2' },
    });

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received).toHaveLength(0);
  });
});

/* The push half listens on the card event bus. `~/models` subscribes it with the save hook when
 * the letibot route loads it, so this file needs no install of its own. */
describe('a letibot card opened with no tab attached', () => {
  const CARD = {
    type: 'card',
    label: 'alex',
    session_id: 's-0123456789abcdef',
    model_id: 'My Session@box',
    title: 'My Session',
    req_id: 'q-s-1',
    markdown: CARD_MARKDOWN,
  };
  const notify = (body) =>
    request(app)
      .post('/api/letibot/notify')
      .set('Authorization', `Bearer ${NOTIFY_TOKEN}`)
      .send(body);

  test('reaches the user once, named by the chat, and opens it', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);

    const res = await notify(CARD);
    expect(res.status).toBe(200);

    await waitFor(() => received.length > 0);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({
      kind: 'card',
      title: 'My Session',
      body: 'The session asks a question',
      tag: 'card:q-s-1',
      url: `/c/${res.body.conversationId}?card=q-s-1`,
      card: 'q-s-1',
      target: { kind: 'session', conversationId: res.body.conversationId },
    });

    /* A repeated card is one card and one notification. */
    expect((await notify(CARD)).body.duplicate).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received).toHaveLength(1);
  });

  test('a board question names the seat that asks it, not the session it was relayed onto', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    const board = {
      ...CARD,
      req_id: 'seat-ask:box1/cc-aaaa:7',
      owner: 'board',
      seat: 'sam@box1',
      seat_id: 'box1/cc-aaaa',
      board_row: 'Which box takes the GPU?',
    };

    const res = await notify(board);
    expect(res.status).toBe(200);

    await waitFor(() => received.length > 0);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    const conversationId = res.body.conversationId;
    expect(payload).toMatchObject({
      kind: 'card',
      title: 'Question from sam@box1',
      body: 'Which box takes the GPU?',
      tag: 'card:seat-ask:box1/cc-aaaa:7',
      url: `/c/${conversationId}?card=${encodeURIComponent('seat-ask:box1/cc-aaaa:7')}`,
      card: 'seat-ask:box1/cc-aaaa:7',
      target: { kind: 'board', conversationId, seat: 'sam@box1', seatId: 'box1/cc-aaaa' },
    });
    expect(payload.title).not.toContain('My Session');
  });

  test('an older sender naming only a decision_id is notified under that id', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    const older = { ...CARD, decision_id: 'q-old-1' };
    delete older.req_id;

    expect((await notify(older)).status).toBe(200);

    await waitFor(() => received.length > 0);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({ kind: 'card', tag: 'card:q-old-1' });
  });

  test('one card-opened event is one notification, whoever else is listening', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys).expect(200);
    /* Another subscriber on the bus, as the browser's event stream is. */
    const heard = [];
    const listener = (event) => heard.push(event);
    letibotEvents.on(LETIBOT_CARD_OPENED, listener);
    emitLetibotCardOpened({ userId: ALEX, conversationId: CONVO, title: 'Family', reqId: 'q-s-2' });
    letibotEvents.off(LETIBOT_CARD_OPENED, listener);

    await waitFor(() => received.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(heard).toHaveLength(1);
    expect(received).toHaveLength(1);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({
      kind: 'card',
      title: 'Family',
      tag: 'card:q-s-2',
      url: `/c/${CONVO}?card=q-s-2`,
    });
  });

  test('is not also a shared-chat message for the other members of that chat', async () => {
    const keys = clientKeys();
    await subscribe(ALEX, keys, 'alex').expect(200);
    await subscribe(SAM, keys, 'sam').expect(200);
    /* The card lands in a shared letibot chat Sam is a member of. */
    await mongoose.models.Conversation.create({
      conversationId: CONVO,
      user: ALEX,
      title: 'My Session',
      endpoint: 'letibot',
      model: 'My Session@box',
      letibotSessionId: CARD.session_id,
      collabOwner: ALEX,
    });
    Collab.listMembers.mockResolvedValue([
      { userId: ALEX, name: 'Alex', username: 'alex', role: 'owner' },
      { userId: SAM, name: 'Sam', username: 'sam', role: 'member' },
    ]);

    const res = await notify(CARD);
    expect(res.status).toBe(200);
    expect(res.body.conversationId).toBe(CONVO);

    await waitFor(() => received.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received.map((r) => r.path)).toEqual(['/push/alex']);
    const payload = JSON.parse(decryptPushBody(received[0].body, keys));
    expect(payload).toMatchObject({
      kind: 'card',
      tag: 'card:q-s-1',
      url: `/c/${CONVO}?card=q-s-1`,
    });
  });
});

test('a child role cannot switch the letibot cards kind on', async () => {
  const kid = (r) =>
    r.set('x-test-user', new mongoose.Types.ObjectId().toString()).set('x-test-role', 'KID');
  await kid(request(app).post('/api/push/prefs').send({ cards: true })).expect(403);
});
