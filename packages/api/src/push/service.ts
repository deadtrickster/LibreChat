import crypto from 'node:crypto';
import type { VapidConfig } from './vapid';
import type { PushKeys } from './encrypt';
import { isAddressInAllowedSet, normalizeAllowedAddressesSet } from '../auth/allowedAddresses';
import { MAX_PUSH_PAYLOAD_BYTES, decodeKey, encryptPushPayload, toBase64Url } from './encrypt';
import { vapidAuthorization } from './vapid';

/**
 * Web push delivery: who a notification reaches, what silences it, and what happens when a push
 * service says a device is gone. The transport, the store, the clock and "is this reader looking
 * at that conversation" are all arguments, so every rule here is checked without a database, a
 * network or a browser.
 */

/** `signal` and `digest` are letibot's: their own schedule decides them, not these switches. */
export type PushKind =
  | 'card'
  | 'mention'
  | 'shared_chat'
  | 'reminder'
  | 'test'
  | 'signal'
  | 'digest';

export interface PushPrefs {
  cards: boolean;
  mentions: boolean;
  sharedChat: boolean;
  reminders: boolean;
}

export interface PushSubscriptionRow {
  user: string;
  endpoint: string;
  keys: PushKeys;
  ua?: string;
  created?: Date;
  last_ok?: Date | null;
}

export interface PushStore {
  listSubscriptions(userId: string): Promise<PushSubscriptionRow[]>;
  upsertSubscription(row: PushSubscriptionRow): Promise<void>;
  removeSubscription(userId: string, endpoint: string): Promise<void>;
  markOk(userId: string, endpoint: string, at: Date): Promise<void>;
  getPrefs(userId: string): Promise<PushPrefs | null>;
  setPrefs(userId: string, prefs: PushPrefs): Promise<void>;
}

export interface PushSendRequest {
  endpoint: string;
  headers: Record<string, string>;
  body: Buffer;
}

/** `status` 0 means the push service could not be reached at all. */
export interface PushSendResult {
  status: number;
  error?: string;
  /** The push service's response body, for the log when it refused. */
  body?: string;
}

/** How much of a refusal's body or error the log keeps. */
const REFUSAL_DETAIL_CHARS = 200;

export type PushTransport = (request: PushSendRequest) => Promise<PushSendResult>;

export interface NotifyInput {
  kind: PushKind;
  title: string;
  body: string;
  url?: string;
  tag?: string;
  /** Set for a notification about a conversation: a reader looking at it is not interrupted. */
  conversationId?: string | null;
  /** How long a push service holds it for an offline device; default one hour. */
  ttlSeconds?: number;
  /** Notification buttons; the worker posts the action with `actionData` and needs no session. */
  actions?: Array<{ action: string; title: string }>;
  actionData?: Record<string, string>;
  /** Stays on screen until acted on. */
  requireInteraction?: boolean;
  /** Ignores "looking at this chat": a reminder rings even when its chat is open. */
  ring?: boolean;
  /** The card a tap opens, by head-api's id; the url carries it too, as `?card=`. */
  card?: string;
  /** Where the card was raised: a session's own, or a seat's board question relayed onto it. */
  target?: PushTarget;
}

export type PushTarget =
  | { kind: 'session'; conversationId: string }
  | { kind: 'board'; conversationId: string; seat: string; seatId?: string };

export interface NotifyResult {
  sent: number;
  removed: number;
  failed: number;
  skipped?: 'disabled' | 'pref' | 'looking' | 'no_subscriptions';
}

export type SubscribeResult =
  | { ok: true }
  | { ok: false; code: 'push_disabled' | 'bad_endpoint' | 'bad_keys' };

export interface PushService {
  isEnabled(): boolean;
  clientConfig(): { enabled: true; vapidPublicKey: string } | null;
  subscribe(input: {
    userId: string;
    endpoint: string;
    keys: PushKeys;
    ua?: string;
  }): Promise<SubscribeResult>;
  unsubscribe(input: { userId: string; endpoint: string }): Promise<{ ok: true }>;
  prefs(userId: string): Promise<PushPrefs>;
  setPrefs(userId: string, patch: Partial<PushPrefs>): Promise<PushPrefs>;
  notifyUser(userId: string, input: NotifyInput): Promise<NotifyResult>;
  test(userId: string): Promise<NotifyResult>;
}

export interface PushServiceOptions {
  store: PushStore;
  vapid: VapidConfig | null;
  /** `host:port` entries allowed to receive plain http, for a push service on a private network. */
  allowedAddresses?: string[] | null;
  send: PushTransport;
  isLooking?: (userId: string, conversationId: string) => boolean;
  now?: () => number;
  logger?: { warn: (...args: unknown[]) => void };
}

const DEFAULT_PREFS: PushPrefs = { cards: true, mentions: true, sharedChat: true, reminders: true };
const PREF_KEY: Partial<Record<PushKind, keyof PushPrefs>> = {
  card: 'cards',
  mention: 'mentions',
  shared_chat: 'sharedChat',
  reminder: 'reminders',
};
const MAX_ENDPOINT_LENGTH = 2048;
const TITLE_LIMIT = 120;
const BODY_LIMIT = 240;
const TTL_SECONDS = 3600;
/** The longest any push service is asked to hold a message. */
const MAX_TTL_SECONDS = 24 * 3600;
const MAX_ACTIONS = 2;
const CARD_TITLE = 'letibot';
const CARD_BODY = 'The session asks a question';
const BOARD_BODY = 'A board question waits';
const SEAT_FALLBACK = 'a seat';
/** The query a card's url names it by; the client focuses that card on arrival. */
export const CARD_LINK_PARAM = 'card';

function cleanText(value: unknown, limit: number): string {
  /* Control characters (newlines, tabs, C0/C1) become one space each: a lock screen shows one line. */
  const text = String(value ?? '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

/** A letibot card opened in one of the user's conversations, as the server's event bus carries it. */
export interface CardOpenedEvent {
  conversationId: string;
  title?: string | null;
  /** head-api's id for the card; null when the sender named none. */
  reqId?: string | null;
  /** A board question relayed onto the session: the seat that asks it. */
  board?: { seat?: string | null; seatId?: string | null; row?: string | null } | null;
}

/** The chat a card lives in, with the card named so the tap opens on it. */
export function cardLink(conversationId: string, reqId?: string | null): string {
  const base = `/c/${conversationId}`;
  return reqId ? `${base}?${CARD_LINK_PARAM}=${encodeURIComponent(reqId)}` : base;
}

/**
 * What an opened card becomes on a lock screen: one card is one notification, and it opens its chat
 * on that card. A board question names its seat: the session it was relayed onto did not ask it.
 */
export function cardOpenedNotification(event: CardOpenedEvent): NotifyInput {
  const reqId = event.reqId || null;
  const conversationId = event.conversationId;
  const board = event.board ?? null;
  const seat = board ? cleanText(board.seat, TITLE_LIMIT) || SEAT_FALLBACK : '';
  const seatId = board ? cleanText(board.seatId, TITLE_LIMIT) : '';
  return {
    kind: 'card',
    title: board
      ? cleanText(`Question from ${seat}`, TITLE_LIMIT)
      : cleanText(event.title, TITLE_LIMIT) || CARD_TITLE,
    body: board ? cleanText(board.row, BODY_LIMIT) || BOARD_BODY : CARD_BODY,
    url: cardLink(conversationId, reqId),
    /* A card without an id is named by its chat, so its notifications replace each other there. */
    tag: `card:${reqId || conversationId}`,
    conversationId,
    ...(reqId ? { card: reqId } : {}),
    target: board
      ? { kind: 'board', conversationId, seat, ...(seatId ? { seatId } : {}) }
      : { kind: 'session', conversationId },
  };
}

/** A push endpoint is https, or http on a host the deployment explicitly allows. */
function endpointAllowed(endpoint: unknown, allowed: Set<string> | null): string | null {
  if (typeof endpoint !== 'string') {
    return null;
  }
  const trimmed = endpoint.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ENDPOINT_LENGTH) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.username || url.password) {
    return null;
  }
  if (url.protocol === 'https:') {
    return url.href;
  }
  if (url.protocol === 'http:' && isAddressInAllowedSet(url.hostname, allowed, url.port || '80')) {
    return url.href;
  }
  return null;
}

function keysUsable(keys: PushKeys): PushKeys | null {
  const p256dh = decodeKey(keys?.p256dh);
  const auth = decodeKey(keys?.auth);
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 0x04 || !auth || auth.length !== 16) {
    return null;
  }
  try {
    /* An off-curve point is not a subscription key; proving it takes one ECDH. */
    const probe = crypto.createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(p256dh);
  } catch {
    return null;
  }
  return { p256dh: toBase64Url(p256dh), auth: toBase64Url(auth) };
}

export function createPushService(options: PushServiceOptions): PushService {
  const { store, vapid, send } = options;
  const allowed = normalizeAllowedAddressesSet(options.allowedAddresses);
  const now = options.now ?? (() => Date.now());
  const log = options.logger ?? console;

  const isEnabled = () => vapid != null;

  async function deliver(
    userId: string,
    subscription: PushSubscriptionRow,
    body: Buffer,
    urgency: string,
    ttl: number,
  ): Promise<'sent' | 'removed' | 'failed'> {
    const at = now();
    let authorization: string;
    try {
      authorization = vapidAuthorization({
        endpoint: subscription.endpoint,
        config: vapid!,
        now: at,
      });
    } catch (error) {
      log.warn('[push] could not sign a notification', (error as Error)?.message);
      return 'failed';
    }
    let result: PushSendResult;
    try {
      result = await send({
        endpoint: subscription.endpoint,
        headers: {
          Authorization: authorization,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(ttl),
          Urgency: urgency,
        },
        body,
      });
    } catch (error) {
      result = { status: 0, error: (error as Error)?.message };
    }
    if (result.status >= 200 && result.status < 300) {
      await store.markOk(userId, subscription.endpoint, new Date(at));
      return 'sent';
    }
    if (result.status === 404 || result.status === 410) {
      await store.removeSubscription(userId, subscription.endpoint);
      return 'removed';
    }
    /* Status and the service's own words, never the endpoint: it is a capability URL. The logger
       drops a metadata object, so both go in the message. */
    const detail = (result.body || result.error || '')
      .split(subscription.endpoint)
      .join('<endpoint>')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, REFUSAL_DETAIL_CHARS);
    log.warn(
      `[push] a push service refused a notification: status ${result.status || 'unreachable'}` +
        (detail ? ` - ${detail}` : ''),
    );
    return 'failed';
  }

  return {
    isEnabled,

    clientConfig: () =>
      vapid ? { enabled: true as const, vapidPublicKey: vapid.publicKey } : null,

    async subscribe({ userId, endpoint, keys, ua }) {
      if (!vapid) {
        return { ok: false, code: 'push_disabled' };
      }
      const allowedEndpoint = endpointAllowed(endpoint, allowed);
      if (!allowedEndpoint) {
        return { ok: false, code: 'bad_endpoint' };
      }
      const clean = keysUsable(keys);
      if (!clean) {
        return { ok: false, code: 'bad_keys' };
      }
      await store.upsertSubscription({
        user: userId,
        endpoint: allowedEndpoint,
        keys: clean,
        ...(typeof ua === 'string' && ua.trim() !== '' && { ua: ua.trim().slice(0, 200) }),
        created: new Date(now()),
        last_ok: null,
      });
      return { ok: true };
    },

    async unsubscribe({ userId, endpoint }) {
      await store.removeSubscription(userId, String(endpoint ?? '').trim());
      return { ok: true };
    },

    async prefs(userId) {
      const stored = await store.getPrefs(userId);
      return { ...DEFAULT_PREFS, ...(stored ?? {}) };
    },

    async setPrefs(userId, patch) {
      const current = await store.getPrefs(userId);
      const next: PushPrefs = { ...DEFAULT_PREFS, ...(current ?? {}) };
      for (const key of Object.keys(PREF_KEY) as PushKind[]) {
        const pref = PREF_KEY[key];
        if (pref != null && typeof patch?.[pref] === 'boolean') {
          next[pref] = patch[pref] as boolean;
        }
      }
      await store.setPrefs(userId, next);
      return next;
    },

    async notifyUser(userId, input) {
      const empty = { sent: 0, removed: 0, failed: 0 };
      if (!vapid) {
        return { ...empty, skipped: 'disabled' };
      }
      if (input.kind !== 'test') {
        const prefs = await this.prefs(userId);
        const pref = PREF_KEY[input.kind];
        if (pref != null && prefs[pref] === false) {
          return { ...empty, skipped: 'pref' };
        }
        if (
          !input.ring &&
          input.conversationId &&
          options.isLooking?.(userId, input.conversationId)
        ) {
          return { ...empty, skipped: 'looking' };
        }
      }
      const subscriptions = await store.listSubscriptions(userId);
      if (subscriptions.length === 0) {
        return { ...empty, skipped: 'no_subscriptions' };
      }

      const payload = Buffer.from(
        JSON.stringify({
          v: 1,
          kind: input.kind,
          title: cleanText(input.title, TITLE_LIMIT),
          body: cleanText(input.body, BODY_LIMIT),
          ...(input.url && { url: input.url }),
          ...(input.tag && { tag: input.tag }),
          ...(Array.isArray(input.actions) &&
            input.actions.length > 0 && {
              actions: input.actions.slice(0, MAX_ACTIONS).map((a) => ({
                action: cleanText(a.action, 32),
                title: cleanText(a.title, 40),
              })),
            }),
          ...(input.actionData && { actionData: input.actionData }),
          ...(input.requireInteraction && { requireInteraction: true }),
          ...(input.card && { card: input.card }),
          ...(input.target && { target: input.target }),
        }),
        'utf8',
      );
      if (payload.length > MAX_PUSH_PAYLOAD_BYTES) {
        log.warn('[push] payload too large to fit one record', { bytes: payload.length });
        return { ...empty, failed: subscriptions.length };
      }

      const urgency = input.kind === 'shared_chat' || input.kind === 'digest' ? 'normal' : 'high';
      const ttl = Math.max(
        0,
        Math.min(MAX_TTL_SECONDS, Math.round(input.ttlSeconds ?? TTL_SECONDS)),
      );
      const results = await Promise.all(
        subscriptions.map(async (subscription) => {
          let body: Buffer;
          try {
            body = encryptPushPayload(payload, subscription.keys);
          } catch (error) {
            log.warn('[push] could not encrypt for a subscription', (error as Error)?.message);
            return 'failed' as const;
          }
          return deliver(userId, subscription, body, urgency, ttl);
        }),
      );
      return {
        sent: results.filter((r) => r === 'sent').length,
        removed: results.filter((r) => r === 'removed').length,
        failed: results.filter((r) => r === 'failed').length,
      };
    },

    async test(userId) {
      return this.notifyUser(userId, {
        kind: 'test',
        title: `${process.env.APP_TITLE || 'letichat'} notifications are on`,
        body: 'This device will show cards, mentions and shared-chat messages.',
        url: '/',
        tag: 'librechat-test',
      });
    },
  };
}
