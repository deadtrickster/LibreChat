/**
 * The worker's offline fallback: it caches its page at install, and a navigation the network
 * cannot answer gets that page; everything else passes through untouched.
 */
/* These two specs are scripts, not modules, so their top-level names share one scope and the push
 * spec declares the same two. A test file may not export, so each names its own. */
type OfflineInstaller = {
  installOfflineHandlers: (scope: unknown) => void;
  OFFLINE_CACHE: string;
};

/* Plain script on purpose: workbox `importScripts` loads it into the worker. */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const offlineScript = require('../../../sw/offline.js') as OfflineInstaller;
const { installOfflineHandlers, OFFLINE_CACHE } = offlineScript;

type Listener = (event: Record<string, unknown>) => void;

function fakeOfflineScope(network: () => Promise<unknown>) {
  const listeners: Record<string, Listener> = {};
  const page = { offline: true };
  const cache = { add: jest.fn(async () => undefined) };
  const scope = {
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
    registration: { scope: 'http://localhost:3080/' },
    fetch: jest.fn(network),
    caches: {
      open: jest.fn(async () => cache),
      match: jest.fn(async () => page),
    },
  };
  installOfflineHandlers(scope);
  return { scope, listeners, cache, page };
}

function fetchEvent(mode: string) {
  let answer: Promise<unknown> | null = null;
  return {
    request: { mode, url: 'http://localhost:3080/c/new' },
    respondWith: (promise: Promise<unknown>) => {
      answer = promise;
    },
    answer: () => answer,
  };
}

describe('service worker offline fallback', () => {
  it('caches the offline page under its own name at install', async () => {
    const { listeners, scope, cache } = fakeOfflineScope(async () => ({}));
    const waits: Promise<unknown>[] = [];
    listeners.install({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    expect(scope.caches.open).toHaveBeenCalledWith(OFFLINE_CACHE);
    expect((cache.add.mock.calls[0] as unknown[])[0]).toMatchObject({
      url: 'http://localhost:3080/offline.html',
    });
  });

  it('answers a navigation the network cannot reach with the offline page', async () => {
    const { listeners, page, scope } = fakeOfflineScope(() =>
      Promise.reject(new TypeError('offline')),
    );
    const event = fetchEvent('navigate');
    listeners.fetch(event);
    await expect(event.answer()).resolves.toBe(page);
    expect(scope.caches.match).toHaveBeenCalledWith('http://localhost:3080/offline.html', {
      cacheName: OFFLINE_CACHE,
    });
  });

  it('passes a reachable navigation through, and leaves other requests alone', async () => {
    const live = { live: true };
    const { listeners } = fakeOfflineScope(async () => live);
    const nav = fetchEvent('navigate');
    listeners.fetch(nav);
    await expect(nav.answer()).resolves.toBe(live);
    const asset = fetchEvent('cors');
    listeners.fetch(asset);
    expect(asset.answer()).toBeNull();
  });
});
