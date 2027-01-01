/**
 * The service worker half of web push: a `push` shows a notification from the encrypted payload
 * the server sent, and a click focuses the tab already on that conversation or opens one. The
 * worker file is plain script (workbox `importScripts` loads it), so it is exercised here through
 * its exported installer against a stand-in scope.
 */
/* These two specs are scripts, not modules, so their top-level names share one scope and the offline
 * spec declares the same two. A test file may not export, so each names its own. */
/** Installs the worker's `push` and `notificationclick` listeners on a scope (the worker's `self`). */
type PushInstaller = { installPushHandlers: (scope: unknown) => void };

/* Plain script on purpose — workbox `importScripts` loads it into the worker — so it is not a
   typed module; the test loads it the way a script would. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { installPushHandlers } = require('../../../sw/push.js') as PushInstaller;

type Listeners = Record<string, (event: Record<string, unknown>) => void>;

function fakePushScope({
  clients = [] as Array<{ url: string; focused?: boolean; frameType?: string }>,
} = {}) {
  const listeners: Listeners = {};
  const showNotification = jest.fn(async () => undefined);
  const openWindow = jest.fn(async (url: string) => ({ url }));
  const windowClients = clients.map((client) => ({
    url: client.url,
    focused: client.focused === true,
    frameType: client.frameType ?? 'top-level',
    focus: jest.fn(async () => undefined),
    navigate: jest.fn(async () => undefined),
    postMessage: jest.fn(),
  }));
  const scope = {
    addEventListener: (type: string, fn: (event: Record<string, unknown>) => void) => {
      listeners[type] = fn;
    },
    location: { origin: 'http://localhost:3080' },
    registration: { showNotification, scope: 'http://localhost:3080/' },
    clients: {
      matchAll: jest.fn(async () => windowClients),
      openWindow,
    },
  };
  installPushHandlers(scope);
  return { scope, listeners, showNotification, openWindow, windowClients };
}

function pushEvent(payload: unknown) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const waits: Array<Promise<unknown>> = [];
  return {
    data: { text: () => text, json: () => JSON.parse(text) },
    waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    settled: () => Promise.all(waits),
  };
}

describe('service worker push handler', () => {
  it('shows a notification with the tag, body and conversation url of the payload', async () => {
    const { listeners, showNotification } = fakePushScope();

    const event = pushEvent({
      kind: 'mention',
      title: 'Alex mentioned you',
      body: '@Alex are you there?',
      url: '/c/convo-1',
      tag: 'mention:convo-1',
    });
    listeners.push(event);
    await event.settled();

    expect(showNotification).toHaveBeenCalledWith(
      'Alex mentioned you',
      expect.objectContaining({
        body: '@Alex are you there?',
        tag: 'mention:convo-1',
        data: { url: '/c/convo-1' },
      }),
    );
  });

  it('stays quiet while a focused window is already on that conversation', async () => {
    const { listeners, showNotification } = fakePushScope({
      clients: [{ url: 'http://localhost:3080/c/convo-1', focused: true }],
    });

    const event = pushEvent({
      title: 'New message',
      body: 'hi',
      url: '/c/convo-1',
      tag: 'convo-1',
    });
    listeners.push(event);
    await event.settled();

    expect(showNotification).not.toHaveBeenCalled();
  });

  it('still shows for another conversation while the app is focused somewhere else', async () => {
    const { listeners, showNotification } = fakePushScope({
      clients: [{ url: 'http://localhost:3080/c/convo-2', focused: true }],
    });

    const event = pushEvent({
      title: 'New message',
      body: 'hi',
      url: '/c/convo-1',
      tag: 'convo-1',
    });
    listeners.push(event);
    await event.settled();

    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('shows again when the focused window is on that conversation but not visible', async () => {
    const { listeners, showNotification } = fakePushScope({
      clients: [{ url: 'http://localhost:3080/c/convo-1', focused: false }],
    });

    const event = pushEvent({ title: 'New message', body: 'hi', url: '/c/convo-1' });
    listeners.push(event);
    await event.settled();

    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('shows plain text that is not a JSON payload', async () => {
    const { listeners, showNotification } = fakePushScope();

    const event = pushEvent('just text');
    listeners.push(event);
    await event.settled();

    expect(showNotification).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: 'just text' }),
    );
  });

  it('ignores a push with no payload at all', async () => {
    const { listeners, showNotification } = fakePushScope();

    const event = { data: null, waitUntil: (p: Promise<unknown>) => p };
    listeners.push(event);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(showNotification).not.toHaveBeenCalled();
  });
});

describe('service worker card notification', () => {
  it('keeps the card id and its target with the url', async () => {
    const { listeners, showNotification } = fakePushScope();
    const target = { kind: 'board', conversationId: 'convo-1', seat: 'sam@box1' };

    const event = pushEvent({
      kind: 'card',
      title: 'Question from sam@box1',
      body: 'Ship it?',
      url: '/c/convo-1?card=seat-ask%3Aq-1',
      tag: 'card:seat-ask:q-1',
      card: 'seat-ask:q-1',
      target,
    });
    listeners.push(event);
    await event.settled();

    expect(showNotification).toHaveBeenCalledWith(
      'Question from sam@box1',
      expect.objectContaining({
        data: { url: '/c/convo-1?card=seat-ask%3Aq-1', card: 'seat-ask:q-1', target },
      }),
    );
  });
});

describe('service worker notification click', () => {
  function clickEvent(url: string) {
    const waits: Array<Promise<unknown>> = [];
    return {
      notification: { close: jest.fn(), data: { url } },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
      settled: () => Promise.all(waits),
    };
  }

  it('focuses a tab already on the conversation', async () => {
    const { listeners, openWindow, windowClients } = fakePushScope({
      clients: [{ url: 'http://localhost:3080/c/convo-1' }],
    });

    const event = clickEvent('/c/convo-1');
    listeners.notificationclick(event);
    await event.settled();

    expect(windowClients[0].focus).toHaveBeenCalled();
    expect(windowClients[0].navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    expect(event.notification.close).toHaveBeenCalled();
  });

  it('tells a tab already on the chat which card to open, without reloading it', async () => {
    const { listeners, openWindow, windowClients } = fakePushScope({
      clients: [{ url: 'http://localhost:3080/c/convo-1' }],
    });

    const event = clickEvent('/c/convo-1?card=q-1');
    listeners.notificationclick(event);
    await event.settled();

    expect(windowClients[0].postMessage).toHaveBeenCalledWith({
      type: 'letichat-open',
      url: '/c/convo-1?card=q-1',
    });
    expect(windowClients[0].focus).toHaveBeenCalled();
    expect(windowClients[0].navigate).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('opens the conversation rather than navigating a tab busy with another one', async () => {
    const { listeners, openWindow, windowClients } = fakePushScope({
      clients: [{ url: 'http://localhost:3080/c/convo-2' }],
    });

    const event = clickEvent('/c/convo-1');
    listeners.notificationclick(event);
    await event.settled();

    expect(openWindow).toHaveBeenCalledWith('http://localhost:3080/c/convo-1');
    expect(windowClients[0].navigate).not.toHaveBeenCalled();
  });

  it('opens a window when no tab of the app is open', async () => {
    const { listeners, openWindow } = fakePushScope();

    const event = clickEvent('/c/convo-1');
    listeners.notificationclick(event);
    await event.settled();

    expect(openWindow).toHaveBeenCalledWith('http://localhost:3080/c/convo-1');
  });

  it('opens the app root for a notification without a url', async () => {
    const { listeners, openWindow } = fakePushScope();

    const event = clickEvent(undefined as unknown as string);
    listeners.notificationclick(event);
    await event.settled();

    expect(openWindow).toHaveBeenCalledWith('http://localhost:3080/');
  });
});

describe('service worker reminder buttons', () => {
  it('shows Snooze and Done on a reminder and keeps it on screen', async () => {
    const { listeners, showNotification } = fakePushScope();
    const event = pushEvent({
      kind: 'reminder',
      title: 'Assistant',
      body: 'Tea',
      url: '/c/assistant-1',
      tag: 'rem:r1:0',
      actions: [
        { action: 'snooze', title: 'Snooze 10 min' },
        { action: 'done', title: 'Done' },
      ],
      actionData: { token: 'tok', url: '/api/assistant/reminders/action' },
      requireInteraction: true,
    });
    listeners.push(event);
    await event.settled();
    expect(showNotification).toHaveBeenCalledWith(
      'Assistant',
      expect.objectContaining({
        actions: [
          { action: 'snooze', title: 'Snooze 10 min' },
          { action: 'done', title: 'Done' },
        ],
        requireInteraction: true,
        renotify: true,
        data: {
          url: '/c/assistant-1',
          actionData: { token: 'tok', url: '/api/assistant/reminders/action' },
        },
      }),
    );
  });

  it('posts the button with its token and opens no window', async () => {
    const { scope, listeners, openWindow } = fakePushScope();
    const fetch = jest.fn(async () => ({ ok: true }));
    (scope as unknown as { fetch: typeof fetch }).fetch = fetch;
    const close = jest.fn();
    const waits: Array<Promise<unknown>> = [];
    listeners.notificationclick({
      action: 'done',
      notification: {
        close,
        data: { url: '/c/a', actionData: { token: 'tok', url: '/api/assistant/reminders/action' } },
      },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    await Promise.all(waits);
    expect(close).toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith(
      'http://localhost:3080/api/assistant/reminders/action',
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        body: JSON.stringify({ token: 'tok', action: 'done' }),
      }),
    );
    expect(openWindow).not.toHaveBeenCalled();
  });
});
