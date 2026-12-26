import crypto from 'node:crypto';
import type { PushPrefs, PushStore, PushSubscriptionRow } from './service';
import { clientKeys, decryptPushBody } from './__tests__/decrypt.helper';
import { cardOpenedNotification, createPushService } from './service';

type Sent = { endpoint: string; headers: Record<string, string>; body: Buffer };

/** A real P-256 key pair in the shape `npx web-push generate-vapid-keys` prints. */
function vapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  /* `getPrivateKey()` drops a leading zero byte about once in 200 keys; a JWK needs all 32. */
  const scalar = ecdh.getPrivateKey();
  const padded = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'),
    privateKey: padded.toString('base64url'),
    subject: 'mailto:ops@example.test',
  };
}

const VAPID = vapidKeys();

const ALL_ON: PushPrefs = { cards: true, mentions: true, sharedChat: true, reminders: true };

function memoryStore(rows: PushSubscriptionRow[] = [], prefs: Partial<PushPrefs> = {}) {
  const byUser = new Map<string, PushSubscriptionRow[]>();
  for (const row of rows) {
    byUser.set(row.user, [...(byUser.get(row.user) ?? []), { ...row }]);
  }
  const prefsByUser = new Map<string, PushPrefs>();
  for (const [userId] of byUser) {
    prefsByUser.set(userId, { ...ALL_ON, ...prefs });
  }
  const store: PushStore = {
    listSubscriptions: async (userId) => (byUser.get(userId) ?? []).map((row) => ({ ...row })),
    upsertSubscription: async (row) => {
      const list = byUser.get(row.user) ?? [];
      byUser.set(row.user, [...list.filter((r) => r.endpoint !== row.endpoint), { ...row }]);
    },
    removeSubscription: async (userId, endpoint) => {
      byUser.set(
        userId,
        (byUser.get(userId) ?? []).filter((r) => r.endpoint !== endpoint),
      );
    },
    markOk: async (userId, endpoint, at) => {
      for (const row of byUser.get(userId) ?? []) {
        if (row.endpoint === endpoint) {
          row.last_ok = at;
        }
      }
    },
    getPrefs: async (userId) => prefsByUser.get(userId) ?? { ...ALL_ON },
    setPrefs: async (userId, next) => {
      prefsByUser.set(userId, next);
    },
  };
  return {
    store,
    rows: (userId: string) => byUser.get(userId) ?? [],
    prefs: (userId: string) => prefsByUser.get(userId),
  };
}

function harness({
  rows = [] as PushSubscriptionRow[],
  prefs = {} as Partial<PushPrefs>,
  status = 201,
  looking = false,
  vapid = VAPID,
}: {
  rows?: PushSubscriptionRow[];
  prefs?: Partial<PushPrefs>;
  status?: number | ((endpoint: string) => number);
  looking?: boolean;
  vapid?: typeof VAPID | null;
} = {}) {
  const memory = memoryStore(rows, prefs);
  const sent: Sent[] = [];
  const service = createPushService({
    store: memory.store,
    vapid,
    allowedAddresses: ['mock:8000'],
    now: () => 1_700_000_000_000,
    isLooking: () => looking,
    send: async (request) => {
      sent.push(request);
      const code = typeof status === 'function' ? status(request.endpoint) : status;
      return code === 0 ? { status: 0, error: 'ECONNREFUSED' } : { status: code };
    },
  });
  return { service, sent, memory };
}

const USER = 'user-1';
const keys = clientKeys();

function subscription(endpoint: string, client = keys): PushSubscriptionRow {
  return {
    user: USER,
    endpoint,
    keys: { p256dh: client.p256dh, auth: client.auth },
    ua: 'test',
    created: new Date(1_700_000_000_000),
    last_ok: null,
  };
}

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/one';
const OTHER = 'https://updates.push.services.mozilla.com/wpush/v2/two';

describe('createPushService — availability', () => {
  it('hides itself without a VAPID key pair', async () => {
    const { service, sent, memory } = harness({ vapid: null, rows: [subscription(ENDPOINT)] });

    expect(service.isEnabled()).toBe(false);
    expect(service.clientConfig()).toBeNull();
    expect(await service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' })).toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
      skipped: 'disabled',
    });
    expect(sent).toHaveLength(0);

    const subscribed = await service.subscribe({
      userId: USER,
      endpoint: ENDPOINT,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
    });
    expect(subscribed).toEqual({ ok: false, code: 'push_disabled' });
    expect(memory.rows(USER)).toHaveLength(1);
  });

  it('publishes the public key and never the private one', () => {
    const { service } = harness();

    expect(service.isEnabled()).toBe(true);
    expect(service.clientConfig()).toEqual({
      enabled: true,
      vapidPublicKey: VAPID.publicKey,
    });
  });
});

describe('createPushService — subscribe', () => {
  it('stores a device subscription, replacing the same endpoint', async () => {
    const { service, memory } = harness();

    await service.subscribe({
      userId: USER,
      endpoint: ENDPOINT,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      ua: 'Chrome on Android',
    });
    await service.subscribe({
      userId: USER,
      endpoint: ENDPOINT,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      ua: 'Chrome on Android, reloaded',
    });

    expect(memory.rows(USER)).toHaveLength(1);
    expect(memory.rows(USER)[0].ua).toBe('Chrome on Android, reloaded');
    expect(memory.rows(USER)[0].keys).toEqual({ p256dh: keys.p256dh, auth: keys.auth });
  });

  it('refuses an endpoint that is not https unless its host is allowed', async () => {
    const { service, memory } = harness();

    expect(
      await service.subscribe({
        userId: USER,
        endpoint: 'http://fcm.googleapis.com/fcm/send/x',
        keys: { p256dh: keys.p256dh, auth: keys.auth },
      }),
    ).toEqual({ ok: false, code: 'bad_endpoint' });
    expect(
      await service.subscribe({
        userId: USER,
        endpoint: 'https://user:pass@fcm.googleapis.com/x',
        keys: { p256dh: keys.p256dh, auth: keys.auth },
      }),
    ).toEqual({ ok: false, code: 'bad_endpoint' });
    expect(
      await service.subscribe({
        userId: USER,
        endpoint: 'not a url',
        keys: { p256dh: keys.p256dh, auth: keys.auth },
      }),
    ).toEqual({ ok: false, code: 'bad_endpoint' });
    expect(memory.rows(USER)).toHaveLength(0);

    expect(
      await service.subscribe({
        userId: USER,
        endpoint: 'http://mock:8000/push/test',
        keys: { p256dh: keys.p256dh, auth: keys.auth },
      }),
    ).toEqual({ ok: true });
    expect(memory.rows(USER)).toHaveLength(1);
  });

  it('refuses keys a browser could not have sent', async () => {
    const { service, memory } = harness();

    expect(
      await service.subscribe({
        userId: USER,
        endpoint: ENDPOINT,
        keys: { p256dh: 'AAAA', auth: keys.auth },
      }),
    ).toEqual({ ok: false, code: 'bad_keys' });
    expect(
      await service.subscribe({
        userId: USER,
        endpoint: ENDPOINT,
        keys: { p256dh: keys.p256dh, auth: 'AAAA' },
      }),
    ).toEqual({ ok: false, code: 'bad_keys' });
    expect(memory.rows(USER)).toHaveLength(0);
  });

  it('drops one device and leaves the others', async () => {
    const { service, memory } = harness({
      rows: [subscription(ENDPOINT), subscription(OTHER)],
    });

    expect(await service.unsubscribe({ userId: USER, endpoint: ENDPOINT })).toEqual({ ok: true });

    expect(memory.rows(USER).map((row) => row.endpoint)).toEqual([OTHER]);
  });
});

describe('createPushService — notifyUser fan-out', () => {
  it('sends one encrypted payload to every device of the user', async () => {
    const { service, sent, memory } = harness({
      rows: [subscription(ENDPOINT), subscription(OTHER)],
    });

    const result = await service.notifyUser(USER, {
      kind: 'card',
      title: 'The session asks a question',
      body: 'which database?',
      url: '/c/convo-1',
      tag: 'card:q-1',
    });

    expect(result).toEqual({ sent: 2, removed: 0, failed: 0 });
    expect(sent.map((r) => r.endpoint)).toEqual([ENDPOINT, OTHER]);
    const header = (request: Sent, name: string) =>
      Object.entries(request.headers).find(([key]) => key.toLowerCase() === name)?.[1];
    for (const request of sent) {
      expect(header(request, 'content-encoding')).toBe('aes128gcm');
      expect(header(request, 'content-type')).toBe('application/octet-stream');
      expect(header(request, 'authorization')).toMatch(/^vapid t=[^,]+, k=/);
      expect(header(request, 'ttl')).toBe('3600');
      expect(JSON.parse(decryptPushBody(request.body, keys))).toEqual({
        v: 1,
        kind: 'card',
        title: 'The session asks a question',
        body: 'which database?',
        url: '/c/convo-1',
        tag: 'card:q-1',
      });
    }
    expect(memory.rows(USER)[0].last_ok).toBeInstanceOf(Date);
  });

  it('keeps a payload short enough for one push record', async () => {
    const { service, sent } = harness({ rows: [subscription(ENDPOINT)] });

    await service.notifyUser(USER, {
      kind: 'shared_chat',
      title: 'A very long conversation title '.repeat(40),
      body: 'long message '.repeat(400),
    });

    const payload = JSON.parse(decryptPushBody(sent[0].body, keys));
    expect(Buffer.byteLength(sent[0].body)).toBeLessThan(4096);
    expect(payload.body.length).toBeLessThanOrEqual(600);
  });

  it('drops a subscription the push service says is gone (404 and 410)', async () => {
    const gone = 'https://fcm.googleapis.com/fcm/send/gone';
    const { service, memory } = harness({
      rows: [subscription(ENDPOINT), subscription(gone)],
      status: (endpoint) => (endpoint === gone ? 410 : 201),
    });

    const result = await service.notifyUser(USER, { kind: 'mention', title: 't', body: 'b' });

    expect(result).toEqual({ sent: 1, removed: 1, failed: 0 });
    expect(memory.rows(USER).map((row) => row.endpoint)).toEqual([ENDPOINT]);

    const with404 = harness({
      rows: [subscription(gone)],
      status: 404,
    });
    expect(
      await with404.service.notifyUser(USER, { kind: 'mention', title: 't', body: 'b' }),
    ).toEqual({ sent: 0, removed: 1, failed: 0 });
    expect(with404.memory.rows(USER)).toHaveLength(0);
  });

  it('counts a refused or unreachable push service as failed and keeps the subscription', async () => {
    const { service, memory } = harness({ rows: [subscription(ENDPOINT)], status: 500 });
    expect(await service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' })).toEqual({
      sent: 0,
      removed: 0,
      failed: 1,
    });

    const down = harness({ rows: [subscription(ENDPOINT)], status: 0 });
    expect(await down.service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' })).toEqual({
      sent: 0,
      removed: 0,
      failed: 1,
    });
    expect(memory.rows(USER)).toHaveLength(1);
    expect(down.memory.rows(USER)).toHaveLength(1);
  });

  it('says so when the user has no device subscribed', async () => {
    const { service } = harness();

    expect(await service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' })).toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
      skipped: 'no_subscriptions',
    });
  });

  it('never logs a subscription endpoint or key', async () => {
    const warn = jest.fn();
    const memory = memoryStore([subscription(ENDPOINT)]);
    const service = createPushService({
      store: memory.store,
      vapid: VAPID,
      send: async () => ({ status: 500 }),
      logger: { warn },
    });

    await service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' });

    expect(warn).toHaveBeenCalled();
    const logged = warn.mock.calls
      .flat()
      .map((part) => JSON.stringify(part))
      .join(' ');
    expect(logged).not.toContain('fcm.googleapis.com');
    expect(logged).not.toContain(keys.p256dh);
    expect(logged).not.toContain(keys.auth);
  });

  it('logs the status and the refusal body, capped, with the endpoint taken out', async () => {
    const warn = jest.fn();
    const memory = memoryStore([subscription(ENDPOINT)]);
    const service = createPushService({
      store: memory.store,
      vapid: VAPID,
      send: async () => ({
        status: 403,
        body: `invalid JWT for ${ENDPOINT}\n` + 'x'.repeat(500),
      }),
      logger: { warn },
    });

    await service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' });

    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('status 403 - invalid JWT for <endpoint> xxx');
    expect(line).not.toContain('fcm.googleapis.com');
    expect(line.split(' - ')[1]).toHaveLength(200);
  });
});

describe('createPushService — per-kind preferences', () => {
  it('honours each toggle on its own', async () => {
    const off = harness({ rows: [subscription(ENDPOINT)], prefs: { cards: false } });

    expect(await off.service.notifyUser(USER, { kind: 'card', title: 't', body: 'b' })).toEqual({
      sent: 0,
      removed: 0,
      failed: 0,
      skipped: 'pref',
    });
    expect(off.sent).toHaveLength(0);
    expect(await off.service.notifyUser(USER, { kind: 'mention', title: 't', body: 'b' })).toEqual({
      sent: 1,
      removed: 0,
      failed: 0,
    });
    expect(
      await off.service.notifyUser(USER, { kind: 'shared_chat', title: 't', body: 'b' }),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });
  });

  it('silences shared-chat messages when that toggle is off', async () => {
    const off = harness({ rows: [subscription(ENDPOINT)], prefs: { sharedChat: false } });

    expect(
      await off.service.notifyUser(USER, { kind: 'shared_chat', title: 't', body: 'b' }),
    ).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'pref' });
    expect(await off.service.notifyUser(USER, { kind: 'mention', title: 't', body: 'b' })).toEqual({
      sent: 1,
      removed: 0,
      failed: 0,
    });
  });

  it('reads and writes the preferences', async () => {
    const { service, memory } = harness({ rows: [subscription(ENDPOINT)] });

    expect(await service.prefs(USER)).toEqual(ALL_ON);
    expect(await service.setPrefs(USER, { mentions: false })).toEqual({
      cards: true,
      mentions: false,
      sharedChat: true,
      reminders: true,
    });
    expect(memory.prefs(USER)).toEqual({
      cards: true,
      mentions: false,
      sharedChat: true,
      reminders: true,
    });
    expect(await service.setPrefs(USER, { cards: 'yes' as unknown as boolean })).toEqual({
      cards: true,
      mentions: false,
      sharedChat: true,
      reminders: true,
    });
  });
});

describe('createPushService — focus suppression', () => {
  it('stays quiet while the user is looking at that conversation', async () => {
    const { service, sent } = harness({ rows: [subscription(ENDPOINT)], looking: true });

    expect(
      await service.notifyUser(USER, {
        kind: 'shared_chat',
        title: 't',
        body: 'b',
        conversationId: 'convo-1',
      }),
    ).toEqual({ sent: 0, removed: 0, failed: 0, skipped: 'looking' });
    expect(sent).toHaveLength(0);

    /* A notification for a different place still goes out. */
    expect(
      await service.notifyUser(USER, { kind: 'card', title: 't', body: 'b', conversationId: null }),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });
  });

  it('sends once the reader has looked away', async () => {
    let looking = true;
    const memory = memoryStore([subscription(ENDPOINT)]);
    const sent: Sent[] = [];
    const service = createPushService({
      store: memory.store,
      vapid: VAPID,
      isLooking: () => looking,
      send: async (request) => {
        sent.push(request);
        return { status: 201 };
      },
    });

    await service.notifyUser(USER, { kind: 'mention', title: 't', body: 'b', conversationId: 'c' });
    looking = false;
    await service.notifyUser(USER, { kind: 'mention', title: 't', body: 'b', conversationId: 'c' });

    expect(sent).toHaveLength(1);
  });

  it('ignores focus for the test button', async () => {
    const { service } = harness({ rows: [subscription(ENDPOINT)], looking: true });

    expect(await service.test(USER)).toEqual({ sent: 1, removed: 0, failed: 0 });
  });

  it('ignores the per-kind toggles for the test button', async () => {
    const { service } = harness({
      rows: [subscription(ENDPOINT)],
      prefs: { cards: false, mentions: false, sharedChat: false },
    });

    expect(await service.test(USER)).toEqual({ sent: 1, removed: 0, failed: 0 });
  });
});

describe('createPushService — reminders', () => {
  const header = (request: Sent, name: string) =>
    Object.entries(request.headers).find(([key]) => key.toLowerCase() === name)?.[1];

  it('carries its own TTL, its buttons and their data', async () => {
    const { service, sent } = harness({ rows: [subscription(ENDPOINT)] });
    await service.notifyUser(USER, {
      kind: 'reminder',
      title: 'Assistant',
      body: 'Tea',
      tag: 'rem:r1:0',
      ttlSeconds: 900,
      actions: [
        { action: 'snooze', title: 'Snooze 10 min' },
        { action: 'done', title: 'Done' },
        { action: 'extra', title: 'Dropped' },
      ],
      actionData: { token: 't', url: '/api/assistant/reminders/action' },
      requireInteraction: true,
    });
    expect(header(sent[0], 'ttl')).toBe('900');
    expect(header(sent[0], 'urgency')).toBe('high');
    expect(JSON.parse(decryptPushBody(sent[0].body, keys))).toEqual({
      v: 1,
      kind: 'reminder',
      title: 'Assistant',
      body: 'Tea',
      tag: 'rem:r1:0',
      actions: [
        { action: 'snooze', title: 'Snooze 10 min' },
        { action: 'done', title: 'Done' },
      ],
      actionData: { token: 't', url: '/api/assistant/reminders/action' },
      requireInteraction: true,
    });
  });

  it('never asks a push service to hold a message past a day', async () => {
    const { service, sent } = harness({ rows: [subscription(ENDPOINT)] });
    await service.notifyUser(USER, { kind: 'reminder', title: 't', body: 'b', ttlSeconds: 9e9 });
    expect(header(sent[0], 'ttl')).toBe(String(24 * 3600));
  });

  it('rings while its chat is open when asked to, and honours its own toggle', async () => {
    const open = harness({ rows: [subscription(ENDPOINT)], looking: true });
    expect(
      await open.service.notifyUser(USER, {
        kind: 'reminder',
        title: 't',
        body: 'b',
        conversationId: 'c',
        ring: true,
      }),
    ).toEqual({ sent: 1, removed: 0, failed: 0 });
    const off = harness({ rows: [subscription(ENDPOINT)], prefs: { reminders: false } });
    expect(await off.service.notifyUser(USER, { kind: 'reminder', title: 't', body: 'b' })).toEqual(
      {
        sent: 0,
        removed: 0,
        failed: 0,
        skipped: 'pref',
      },
    );
  });
});

describe('cardOpenedNotification', () => {
  it('is one card notification, named by the chat and opening it on that card', () => {
    expect(
      cardOpenedNotification({ conversationId: 'c-1', title: 'Family', reqId: 'req-1' }),
    ).toEqual({
      kind: 'card',
      title: 'Family',
      body: 'The session asks a question',
      url: '/c/c-1?card=req-1',
      tag: 'card:req-1',
      conversationId: 'c-1',
      card: 'req-1',
      target: { kind: 'session', conversationId: 'c-1' },
    });
  });

  it('names the card by its chat when the sender gave no id, and the chat when it has no title', () => {
    const unnamed = cardOpenedNotification({ conversationId: 'c-1', title: '', reqId: null });

    expect(unnamed).toMatchObject({ title: 'letibot', tag: 'card:c-1', url: '/c/c-1' });
    expect(unnamed.card).toBeUndefined();
  });

  it('names a board question by its seat, never by the session it was relayed onto', () => {
    const board = cardOpenedNotification({
      conversationId: 'c-1',
      title: 'artifacts',
      reqId: 'seat-ask:box/cc-1:2',
      board: { seat: 'sam@box', seatId: 'box/cc-1', row: 'Which box takes the GPU?' },
    });

    expect(board).toMatchObject({
      title: 'Question from sam@box',
      body: 'Which box takes the GPU?',
      url: '/c/c-1?card=seat-ask%3Abox%2Fcc-1%3A2',
      card: 'seat-ask:box/cc-1:2',
      target: { kind: 'board', conversationId: 'c-1', seat: 'sam@box', seatId: 'box/cc-1' },
    });
    expect(board.title).not.toContain('artifacts');
  });

  it('names an unnamed seat generically and keeps a default body', () => {
    const board = cardOpenedNotification({
      conversationId: 'c-1',
      title: 'artifacts',
      reqId: 'relay-ask:x:1',
      board: { seat: '', seatId: '', row: '' },
    });

    expect(board).toMatchObject({ title: 'Question from a seat', body: 'A board question waits' });
    expect(board.target).toEqual({ kind: 'board', conversationId: 'c-1', seat: 'a seat' });
  });
});
