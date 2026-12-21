/** Web push: what the browser registers, and which kinds of notification a user wants. */

/** A browser's push subscription, as `PushSubscription.toJSON()` shapes it. */
export type TPushSubscriptionBody = {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  ua?: string;
};

export type TPushPrefs = {
  cards: boolean;
  mentions: boolean;
  sharedChat: boolean;
};

export type TPushOk = { ok: true };

/** What one notification attempt did across the user's devices. */
export type TPushResult = {
  sent: number;
  removed: number;
  failed: number;
  skipped?: 'disabled' | 'pref' | 'looking' | 'no_subscriptions';
};

export type TPushPresence = {
  conversationId: string | null;
  focused: boolean;
};
